export type FsErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "CONFLICT"
  | "EXISTS"
  | "INVALID"
  | "LOCKED"
  | "SCHEMA_INVALID"
  | "UNSUPPORTED"
  | "TOO_LARGE";

/**
 * Errors are written for AI agents: the message says what went wrong and what to do next.
 * `details` carries structured data (e.g. the current content on CONFLICT).
 */
export class FsError extends Error {
  constructor(
    public code: FsErrorCode,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "FsError";
  }
}

export function isFsError(err: unknown): err is FsError {
  return err instanceof FsError;
}

export const httpStatusFor: Record<FsErrorCode, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  EXISTS: 409,
  INVALID: 400,
  LOCKED: 423,
  SCHEMA_INVALID: 422,
  UNSUPPORTED: 415,
  TOO_LARGE: 413,
};
