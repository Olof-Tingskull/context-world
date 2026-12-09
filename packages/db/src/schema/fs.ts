// Owned by @cw/fs. Only that package reads or writes these tables directly.
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth";

export type NodeKind = "folder" | "file";
export type FileKind = "text" | "pdf" | "image" | "sqlite";
export type Access = "read" | "use" | "write";
export type Via = "web" | "mcp" | "system" | "app";

export const nodes = pgTable(
  "nodes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    parentId: uuid("parent_id").references((): AnyPgColumn => nodes.id),
    kind: text("kind").$type<NodeKind>().notNull(),
    name: text("name").notNull(),
    /** Absolute, normalized path, e.g. /olof/notes/a.md. Unique (case-insensitive) among live nodes. */
    path: text("path").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id),
    purpose: text("purpose").notNull().default(""),
    fileKind: text("file_kind").$type<FileKind>(),
    mimeType: text("mime_type"),
    schemaId: uuid("schema_id").references((): AnyPgColumn => nodes.id),
    locked: boolean("locked").notNull().default(false),
    currentVersion: integer("current_version").notNull().default(0),
    /** Keyed by owner: { app: {...}, extract: {...} }. */
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("nodes_path_live_uq")
      .on(sql`lower(${t.path})`)
      .where(sql`${t.deletedAt} is null`),
    index("nodes_path_prefix_idx").on(sql`lower(${t.path}) text_pattern_ops`),
    index("nodes_parent_idx").on(t.parentId),
    index("nodes_schema_idx").on(t.schemaId),
  ],
);

export const fileVersions = pgTable(
  "file_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    originalKey: text("original_key").notNull(),
    /** Extracted or authored text, capped (see TEXT_CAP in @cw/fs). */
    text: text("text"),
    textComplete: boolean("text_complete").notNull().default(true),
    renditionKey: text("rendition_key"),
    purpose: text("purpose").notNull().default(""),
    contentHash: text("content_hash").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    createdBy: text("created_by").references(() => users.id),
    via: text("via").$type<Via>().notNull(),
    /** True only for the version equal to nodes.current_version. Lets search indexes stay partial. */
    isCurrent: boolean("is_current").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("file_versions_node_version_uq").on(t.nodeId, t.version),
    index("file_versions_fts_idx")
      .using("gin", sql`(to_tsvector('cw_sv', coalesce(${t.text}, '')) || to_tsvector('cw_en', coalesce(${t.text}, '')))`)
      .where(sql`${t.isCurrent}`),
    index("file_versions_trgm_idx").using("gin", sql`${t.text} gin_trgm_ops`).where(sql`${t.isCurrent}`),
    index("file_versions_hash_idx").on(t.contentHash),
  ],
);

export const aclEntries = pgTable(
  "acl_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    principalType: text("principal_type").$type<"user" | "everyone">().notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    access: text("access").$type<Access>().notNull(),
    createdBy: text("created_by").references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("acl_entries_principal_uq").on(t.nodeId, t.principalType, t.userId).nullsNotDistinct(),
    index("acl_entries_user_idx").on(t.userId),
  ],
);

export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    token: text("token").notNull().unique(),
    nodeId: uuid("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    access: text("access").$type<"read" | "use">().notNull(),
    createdBy: text("created_by").references(() => users.id),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("share_links_node_idx").on(t.nodeId)],
);
