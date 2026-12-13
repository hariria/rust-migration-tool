import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { pathToFileURL } from "node:url";
import { openJobQueue } from "@rust-migration/jobs";
import type { DiscoveryDocument } from "../src/contract.ts";
import { runOnce } from "../src/worker.ts";

const repoUrl = "https://github.com/example/project";

const document = {
  schemaVersion: "0.1",
  summary: { routes: 0, utils: 0 },
} as unknown as DiscoveryDocument;

const discoverOk = async () => ({
  document,
  documentPath: "/tmp/discovery.json",
  detailsPath: "/tmp/discovery.details.json",
  outDir: "/tmp",
});

const sendOk = async () => ({ sent: true });

async function tempQueue(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "discovery-jobs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const queue = await openJobQueue({
    url: pathToFileURL(join(dir, "jobs.sqlite")).href,
  });
  t.after(() => queue.close());
  return queue;
}

test("a claimed job runs discovery, sends the document and completes", async (t) => {
  const queue = await tempQueue(t);
  const key = "run-1";
  const job = await queue.enqueue(repoUrl, key);
  assert.ok(job);

  let seenOptions: unknown;
  const result = await runOnce({
    queue,
    discover: async (_repoUrl: string, options?: unknown) => {
      seenOptions = options;
      return discoverOk();
    },
    send: sendOk,
  });
  assert.ok(result);
  assert.equal(result.jobId, job.jobId);
  assert.deepEqual(seenOptions, { jobId: job.jobId });
  assert.equal(result.repoUrl, repoUrl);
  assert.equal(result.status, "completed");
  assert.equal(result.documentPath, "/tmp/discovery.json");

  const again = await queue.enqueue(repoUrl, key);
  assert.equal(again?.status, "completed");
});

test("a failing discovery marks the job failed with a bounded error", async (t) => {
  const queue = await tempQueue(t);
  const key = "run-2";
  const long = "x".repeat(500);
  await queue.enqueue(repoUrl, key);

  const result = await runOnce({
    queue,
    discover: async () => {
      throw new Error(long);
    },
    send: sendOk,
  });
  assert.ok(result);
  assert.equal(result.status, "failed");
  assert.equal(result.error?.length, 200);

  const again = await queue.enqueue(repoUrl, key);
  assert.equal(again?.status, "failed");
});

test("an empty queue returns null", async (t) => {
  const queue = await tempQueue(t);
  const result = await runOnce({
    queue,
    discover: discoverOk,
    send: sendOk,
  });
  assert.equal(result, null);
});
