import { Hono } from "hono";

// Pages origin: http://<handle>.<PAGES_DOMAIN>. Filled in by milestone 5.
export const pagesApp = new Hono();
pagesApp.all("*", (c) => c.text("Pages are not served yet.", 501));
