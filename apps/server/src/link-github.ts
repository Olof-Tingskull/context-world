// Lets a GitHub account log in as an existing user:
//   pnpm link:github <handle> <github account id>       find the id with: gh api user --jq .id
import { linkGithubAccount } from "@cw/auth";
import { closeDb } from "@cw/db";

const [handle = "", githubId = ""] = process.argv.slice(2);
if (!handle || !githubId) {
  console.error("Usage: pnpm link:github <handle> <github account id>");
  process.exit(1);
}
try {
  const user = await linkGithubAccount(handle, githubId);
  console.log(`GitHub account ${githubId} now logs in as @${user.handle}.`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
await closeDb();
