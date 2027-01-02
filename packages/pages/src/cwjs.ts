import { env } from "@cw/config";

/**
 * /cw.js on every pages origin: what a user's dashboard uses to work with their files. The page asks the web app that
 * frames it (apps/web/components/Dashboard.tsx), which acts as the logged-in user. It also says which file it is, for the chat beside it. Pages opened any other way get NO_DASHBOARD.
 */
export const cwJs = (): string => `// context-world client for dashboard.html
(() => {
  const HOST = ${JSON.stringify(new URL(env.PUBLIC_URL).origin)};
  const waiting = new Map();
  let next = 1;
  const fail = (code, message) => Object.assign(new Error(message), { code });
  addEventListener("message", (e) => {
    if (e.source !== parent || e.origin !== HOST || !e.data) return;
    // The chat beside the page changed something: the same signal as coming back to the page, which it already handles.
    if (e.data.cw === "changed") return void document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    if (e.data.cw === "where") return tellWhere();
    if (e.data.cw !== "result") return;
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    clearTimeout(w.timer);
    if (e.data.error) w.reject(fail(e.data.error.code, e.data.error.message));
    else w.resolve(e.data.result);
  });
  const call = (op, args) => new Promise((resolve, reject) => {
    if (parent === window) return reject(fail("NO_DASHBOARD", "This works only when the page is opened as the dashboard: " + HOST + "/dashboard"));
    const id = next++;
    const timer = setTimeout(() => { waiting.delete(id); reject(fail("TIMEOUT", "No answer from context-world.")); }, 30000);
    waiting.set(id, { resolve, reject, timer });
    parent.postMessage({ cw: "call", id, op, args }, HOST);
  });
  const at = decodeURIComponent(location.pathname).match(/^\\/__u\\/[^/]+(\\/.+)$/);
  const tellWhere = () => { if (at && parent !== window) parent.postMessage({ cw: "page", path: at[1] }, HOST); };
  tellWhere();
  window.cw = {
    query: (path, sql, params) => call("query", { path, sql, params }),
    execute: (path, sql, params) => call("execute", { path, sql, params }),
    position: () => call("position", {}),
    open: (path) => call("open", { path }),
  };
})();
`;
