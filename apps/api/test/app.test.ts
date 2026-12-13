import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { board } from "@vercel/board";
import { local } from "@vercel/board/backend-local";
import { Hono } from "hono";
import { type AppOptions, configureApi } from "../src/api.ts";

const repoUrl = "https://github.com/example/project";

function setup(t: TestContext, options: Omit<AppOptions, "board"> = {}) {
  const backend = local({ memory: true });
  t.after(() => backend.close());
  const client = board({ backend });
  const app = configureApi(new Hono(), { board: client, ...options });
  const post = (url = repoUrl, headers: Record<string, string> = {}) =>
    app.request("/migrate", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ repoUrl: url }),
    });
  return { app, client, post };
}

test("a migration creates a ready Board task that a worker can claim", async (t) => {
  const { client, post } = setup(t);
  const response = await post(`${repoUrl}/`);
  assert.equal(response.status, 202);
  const { tasks } = await client.tasks.list({ channel: "migrations" });
  assert.equal(tasks.length, 1);
  const task = tasks[0]?.message;
  assert.ok(task);
  assert.deepEqual(await response.json(), {
    taskId: task.id,
    channel: "migrations",
    repoUrl,
    status: "ready",
  });
  assert.equal(task.labels.kind, "rust-migration");
  assert.equal(task.labels.repo_url, repoUrl);
  assert.equal(task.noSync, true);
  assert.ok(task.text.includes(repoUrl));
  const claim = await client.as("migration-api").tasks.claim(task.id);
  assert.equal(claim.task.id, task.id);
});

test("nested GitLab paths and .git clone URLs work with a custom channel", async (t) => {
  const { post, client } = setup(t, { channel: "team/rust" });
  const url = "https://gitlab.com/example/group/project.git";
  assert.equal((await post(url)).status, 202);
  const { tasks } = await client.tasks.list({ channel: "team/rust" });
  assert.equal(tasks[0]?.message.labels.repo_url, url);
});

test("a retry returns the original task and rejects a conflicting URL", async (t) => {
  const { post, client } = setup(t);
  const headers = { "Idempotency-Key": "import-123" };
  const first = await post(repoUrl, headers);
  const retry = await post(repoUrl, headers);
  assert.equal(first.status, 202);
  assert.deepEqual(await retry.json(), await first.json());
  assert.equal((await post(`${repoUrl}-other`, headers)).status, 409);
  assert.equal((await post(repoUrl, { "Idempotency-Key": "two words" })).status, 400);
  assert.equal((await client.tasks.list()).tasks.length, 1);
});

test("malformed requests cannot create tasks", async (t) => {
  const { app, post, client } = setup(t);
  for (const url of [
    "not a URL",
    "file:///local/project",
    "https://github.com/example",
    `${repoUrl}/tree/main`,
    "https://user:password@github.com/example/project",
    "https://example.com/org/../repo",
    `${repoUrl}?token=value`,
    `${repoUrl}#readme`,
    `${repoUrl}\nextra`,
    repoUrl + "a".repeat(256),
  ]) {
    assert.equal((await post(url)).status, 400, url);
  }
  for (const body of ["{", "{}", "null", '{"repoUrl":42}']) {
    const response = await app.request("/migrate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(response.status, 400);
  }
  assert.equal((await post(repoUrl, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(4097))).status, 413);
  assert.equal((await client.tasks.list()).tasks.length, 0);
});

test("CORS preflight precedes authentication and only allows configured origins", async (t) => {
  const origin = "https://app.example.com";
  const { app } = setup(t, { origins: [origin], apiKey: "test-key" });
  const preflight = (origin: string) =>
    app.request("/migrate", {
      method: "OPTIONS",
      headers: { Origin: origin, "Access-Control-Request-Method": "POST" },
    });
  const allowed = await preflight(origin);
  assert.equal(allowed.status, 204);
  assert.equal(allowed.headers.get("Access-Control-Allow-Origin"), origin);
  assert.match(allowed.headers.get("Access-Control-Allow-Headers") ?? "", /Authorization/);
  const denied = await preflight("https://other.example.com");
  assert.equal(denied.headers.has("Access-Control-Allow-Origin"), false);
});

test("a configured API key protects migrations and leaves the health check public", async (t) => {
  const { app, post, client } = setup(t, { apiKey: "test-key" });
  const health = await app.request("/health");
  assert.deepEqual(await health.json(), { status: "ok" });
  assert.ok(health.headers.get("X-Request-Id"));
  assert.equal(health.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal((await post()).status, 401);
  assert.equal((await post(repoUrl, { Authorization: "Bearer wrong" })).status, 401);
  assert.equal((await post(repoUrl, { Authorization: "Bearer test-key" })).status, 202);
  assert.equal((await client.tasks.list()).tasks.length, 1);
});

test("request logs omit the bearer token, query string, and repository URL", async (t) => {
  const { app } = setup(t, { apiKey: "test-key" });
  const log = t.mock.method(console, "log", () => {});
  const response = await app.request("/migrate?source=private", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer test-key" },
    body: JSON.stringify({ repoUrl }),
  });
  assert.equal(response.status, 202);
  const line = log.mock.calls[0]?.arguments[0];
  assert.equal(typeof line, "string");
  assert.doesNotMatch(line, /test-key|private|github/);
  assert.equal(JSON.parse(line).requestId, response.headers.get("X-Request-Id"));
});

test("Board errors return a generic 502 and a request ID", async () => {
  const client = board({
    team: "team_test",
    fetch: async () =>
      Response.json({ error: { code: "forbidden", message: "private details" } }, { status: 403 }),
  });
  const app = configureApi(new Hono(), { board: client });
  const response = await app.request("/migrate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Request-Id": "test-request" },
    body: JSON.stringify({ repoUrl }),
  });
  assert.equal(response.status, 502);
  assert.equal(response.headers.get("X-Request-Id"), "test-request");
  assert.deepEqual(await response.json(), {
    error: "Could not create the migration task on Vercel Board",
  });
});
