import { env } from "@cw/config";
import { migrate } from "./migrate";

await migrate(env.DATABASE_URL);
console.log("migrations applied");
