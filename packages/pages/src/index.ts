export { PAGE_CDNS, pageCsp, pageHeaders } from "./csp";
export { resolveFsRef, rewriteHtml, type RewriteContext, UNREACHABLE } from "./rewrite";
export { encodeTreePath, handlePagesRequest, pageSessionUrl } from "./serve";
export { READER_TOKEN_TTL_MS, type ReaderToken, signReaderToken, verifyReaderToken } from "./token";
import { pagesOrigin } from "@cw/config";
import { normalizePath, rootHandleOf } from "@cw/fs";
import { encodeTreePath } from "./serve";
import { signReaderToken } from "./token";

/** A fresh reader URL for a page: on the origin of the root it lives in, valid for the reader for 12 hours. */
export function readerPageUrl(readerId: string, path: string): string {
  const p = normalizePath(path);
  const handle = rootHandleOf(p);
  if (!handle) throw new Error("A page path starts with a root, e.g. /alice/site/index.html.");
  return `${pagesOrigin(handle)}/__u/${signReaderToken(readerId, handle)}${encodeTreePath(p)}`;
}
