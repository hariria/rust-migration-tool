import assert from "node:assert/strict";
import { test } from "node:test";
import sample from "../../discovery/engine/sample_app.discovery.json" with { type: "json" };

test("Vercel keeps auth and liveness but never queues into a temporary file", async () => {
  process.env.VERCEL = "1";
  process.env.VERCEL_ENV = "preview";
  process.env.MIGRATE_API_KEY = "test-key";
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const { default: app, jobs } = await import("../src/app.ts");
  assert.equal(jobs, undefined);

  const health = await app.fetch(new Request("https://api.example.com/health"));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const response = await app.request("/migrate", { method: "POST" });
  assert.equal(response.status, 401);
  const authenticated = await app.request("/migrate", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-key" },
    body: JSON.stringify({ repoUrl: "https://github.com/example/project" }),
  });
  assert.equal(authenticated.status, 503);

  const report = {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-key" },
    body: JSON.stringify(sample),
  };
  assert.equal((await app.request("/planning", report)).status, 503);
  assert.equal((await app.request("/planning?dryRun=true", report)).status, 200);
});
