import { Hono } from "hono";

// App origins: http://<name>--<owner>.<APPS_DOMAIN>. Filled in by milestone 6.
export const appsApp = new Hono();
appsApp.all("*", (c) => c.text("Apps are not served yet.", 501));
