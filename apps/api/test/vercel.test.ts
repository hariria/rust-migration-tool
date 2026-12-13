import assert from "node:assert/strict";
import { test } from "node:test";

test("the Vercel entry point serves HTTP requests without a local Board or listener", async () => {
  process.env.VERCEL = "1";
  process.env.MIGRATE_API_KEY = "test-key";
  delete process.env.BOARD_MODE;

  const { default: app, localBackend } = await import("../src/app.ts");
  assert.equal(localBackend, undefined);

  const health = await app.fetch(new Request("https://api.example.com/health"));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const response = await app.fetch(
    new Request("https://api.example.com/migrate", { method: "POST" }),
  );
  assert.equal(response.status, 401);
});
