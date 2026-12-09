/** The client library every app origin serves at /sys.js. Load it with <script src="/sys.js"></script>. */
export const SYS_JS = `// context-world app client. Docs: /system/docs/building-apps.md
(function () {
  var mePromise = null;
  function errorFrom(status, data) {
    var e = new Error((data && data.error && data.error.message) || ("HTTP " + status));
    e.code = (data && data.error && data.error.code) || "HTTP_" + status;
    e.status = status;
    return e;
  }
  var sys = {
    /** Calls an exported function in server/index.ts: await sys.call("addEntry", { text: "hi" }) */
    call: function (fn, args) {
      return fetch("/__call/" + encodeURIComponent(fn), {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json", "x-cw-sys": "1" },
        body: JSON.stringify(args === undefined ? {} : args),
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (data) {
          if (!r.ok || !data || data.error) throw errorFrom(r.status, data);
          return data.result;
        });
      });
    },
    /** The logged-in user ({ handle, name }) or null for visitors through a public link. */
    me: function () {
      if (!mePromise) mePromise = fetch("/__me", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (d) { return d.user; });
      return mePromise;
    },
    /** Information about this app: { name, description, icon, owner, version }. */
    app: function () {
      return fetch("/__me", { credentials: "same-origin" }).then(function (r) { return r.json(); }).then(function (d) { return d.app; });
    },
    /** Sends the visitor through login (and consent) and back to this page. */
    login: function (returnTo) {
      location.href = "/__login?return=" + encodeURIComponent(returnTo || location.pathname + location.search + location.hash);
    },
    logout: function () { location.href = "/__logout"; },
  };
  window.sys = sys;
})();
`;
