import { defineConfig } from "vitest/config";

const TEST_DB = "postgres://cw:cw@127.0.0.1:5442/cw_test";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts", "apps/web/lib/**/*.test.ts", "templates/*/test/**/*.test.ts"],
    globalSetup: ["./test/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: TEST_DB,
      S3_BUCKET: "context-world-test",
      DATA_DIR: ".data/test",
      AUTH_DEV_LOGIN: "1",
      RUNNER_URL: "http://127.0.0.1:4299",
      INTERNAL_PORT: "4298",
      SQLITE_SNAPSHOT_MS: "50",
      // Tests never call OpenAI unless a test opts in explicitly.
      OPENAI_API_KEY: "",
      AI_CLAUDE_HANDLE: "",
    },
  },
});
