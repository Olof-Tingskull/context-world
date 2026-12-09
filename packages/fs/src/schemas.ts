import { fileVersions, type Tx } from "@cw/db";
import { and, eq } from "drizzle-orm";
import { getObject } from "@cw/storage";
import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020Import from "ajv/dist/2020.js";
import { FsError } from "./errors";
import { findLive, type NodeRow } from "./repo";
import { extensionOf } from "./kinds";
import { normalizePath } from "./paths";

// ajv ships CJS; normalize the default export across loaders.
const Ajv2020 = ((Ajv2020Import as unknown as { default?: unknown }).default ?? Ajv2020Import) as typeof Ajv2020Import;

export const META_SCHEMA_PATH = "/system/schemas/schema.json";

/** Built-in schemas: id -> path in the tree. Only these can have controllers. */
export const SYSTEM_SCHEMAS: Record<string, string> = {
  "sys:schema@1": META_SCHEMA_PATH,
  "sys:sqlite@1": "/system/schemas/sqlite.json",
  "sys:app@1": "/system/schemas/app.json",
};

export function systemSchemaIdForPath(path: string): string | undefined {
  const lower = path.toLowerCase();
  return Object.entries(SYSTEM_SCHEMAS).find(([, p]) => p.toLowerCase() === lower)?.[0];
}

/**
 * Decides which schema a file declares.
 * - .sqlite files: sys:sqlite@1
 * - .json files with a top-level "$schema":
 *   "sys:<name>@<n>" -> a built-in schema; "/path" or "fs:/path" -> a user schema file;
 *   a json-schema.org URL -> the file is itself a schema (validated by the meta-schema).
 */
export function declaredSchemaRef(name: string, content: string | null): { ref: string; parsed?: unknown } | null {
  const ext = extensionOf(name);
  if (ext === "sqlite") return { ref: "sys:sqlite@1" };
  if (ext !== "json" || content === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const decl = (parsed as Record<string, unknown>).$schema;
  if (typeof decl !== "string") return null;
  if (/^https?:\/\/json-schema\.org\//.test(decl)) return { ref: "sys:schema@1", parsed };
  return { ref: decl, parsed };
}

export function schemaPathForRef(ref: string): string {
  if (ref.startsWith("sys:")) {
    const p = SYSTEM_SCHEMAS[ref];
    if (!p) throw new FsError("SCHEMA_INVALID", `Unknown system schema "${ref}". Known: ${Object.keys(SYSTEM_SCHEMAS).join(", ")}.`);
    return p;
  }
  if (ref.startsWith("/") || ref.startsWith("fs:/")) return normalizePath(ref);
  throw new FsError(
    "SCHEMA_INVALID",
    `"$schema": "${ref}" is not understood. Use "sys:<name>@<version>" for built-in schemas, an absolute tree path like "/you/schemas/recipe.json" for your own schema, or a json-schema.org URL if this file is itself a JSON Schema.`,
  );
}

const ajv = new Ajv2020({ allErrors: true, strict: false, validateSchema: false });
const compiled = new Map<string, ValidateFunction>();

function stripIds(schema: unknown): object {
  if (!schema || typeof schema !== "object") throw new FsError("SCHEMA_INVALID", "Schema file does not contain a JSON object.");
  const { $schema: _s, $id: _i, ...rest } = schema as Record<string, unknown>;
  return rest;
}

export function formatAjvErrors(errors: ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((e) => {
    const where = e.instancePath || "(root)";
    const extra =
      e.keyword === "additionalProperties"
        ? ` ("${(e.params as { additionalProperty: string }).additionalProperty}")`
        : e.keyword === "enum"
          ? ` (allowed: ${JSON.stringify((e.params as { allowedValues: unknown[] }).allowedValues)})`
          : "";
    return `${where}: ${e.message ?? "is invalid"}${extra}`;
  });
}

async function schemaText(node: NodeRow, tx: Tx): Promise<string> {
  const rows = await tx
    .select({ text: fileVersions.text, textComplete: fileVersions.textComplete, originalKey: fileVersions.originalKey })
    .from(fileVersions)
    .where(and(eq(fileVersions.nodeId, node.id), eq(fileVersions.version, node.currentVersion)))
    .limit(1);
  const row = rows[0];
  if (!row) throw new FsError("SCHEMA_INVALID", `Schema ${node.path} has no content.`);
  if (row.text !== null && row.textComplete) return row.text;
  return (await getObject(row.originalKey)).toString("utf8");
}

export interface SchemaCheck {
  schemaNode: NodeRow | null;
  /** True when the file being written is the meta-schema itself. */
  selfReference: boolean;
}

/**
 * Validates `parsed` against the schema `ref`. Throws SCHEMA_INVALID with an agent-readable list of problems.
 * Returns the schema node to store in nodes.schema_id.
 */
export async function validateWithSchema(
  tx: Tx,
  ref: string,
  targetPath: string,
  parsed: unknown | undefined,
): Promise<SchemaCheck> {
  const schemaPath = schemaPathForRef(ref);
  const selfReference = schemaPath.toLowerCase() === targetPath.toLowerCase();
  const schemaNode = selfReference ? null : ((await findLive(tx, schemaPath)) ?? null);
  if (!selfReference && !schemaNode) {
    throw new FsError("SCHEMA_INVALID", `"$schema" points to ${schemaPath}, which does not exist. Create the schema file first.`);
  }
  if (ref === "sys:sqlite@1") return { schemaNode, selfReference };

  if (ref === "sys:schema@1" || selfReference) {
    // The file is itself a JSON Schema: check it against the JSON Schema meta-schema.
    const body = stripIds(parsed);
    const ok = ajv.validateSchema(body);
    if (!ok) {
      throw new FsError("SCHEMA_INVALID", `${targetPath} is not a valid JSON Schema:\n- ${formatAjvErrors(ajv.errors).join("\n- ")}`, {
        errors: formatAjvErrors(ajv.errors),
      });
    }
    try {
      ajv.compile(body);
    } catch (err) {
      throw new FsError("SCHEMA_INVALID", `${targetPath} does not compile as a JSON Schema: ${(err as Error).message}`);
    }
    return { schemaNode, selfReference };
  }

  // A user or system schema: the schema node must itself be a schema file.
  const node = schemaNode!;
  const metaNode = await findLive(tx, META_SCHEMA_PATH);
  if (!ref.startsWith("sys:") && (!metaNode || node.schemaId !== metaNode.id)) {
    throw new FsError(
      "SCHEMA_INVALID",
      `${node.path} is not a schema file. A schema file is a .json file whose "$schema" is a json-schema.org URL, e.g. "https://json-schema.org/draft/2020-12/schema".`,
    );
  }
  const cacheKey = `${node.id}@${node.currentVersion}`;
  let validate = compiled.get(cacheKey);
  if (!validate) {
    const text = await schemaText(node, tx);
    validate = ajv.compile(stripIds(JSON.parse(text)));
    compiled.set(cacheKey, validate);
  }
  if (parsed === undefined) throw new FsError("SCHEMA_INVALID", `${targetPath} must be valid JSON because it declares a schema.`);
  if (!validate(parsed)) {
    const errors = formatAjvErrors(validate.errors);
    throw new FsError(
      "SCHEMA_INVALID",
      `${targetPath} does not match its schema ${node.path} (${ref}):\n- ${errors.join("\n- ")}\nFix these fields and write again.`,
      { schema: node.path, errors },
    );
  }
  return { schemaNode: node, selfReference };
}
