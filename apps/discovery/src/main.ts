import { isAbsolute, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openJobQueue } from "@rust-migration/jobs";
import { runOnce } from "./worker.ts";

const env = process.env;
const apiDir = fileURLToPath(new URL("../../api", import.meta.url));
const workerId = env.DISCOVERY_WORKER_ID ?? "discovery-1";

function queueConfig(): { url: string; authToken?: string } {
  const url = env.TURSO_DATABASE_URL?.trim();
  if (url) {
    return { url, authToken: env.TURSO_AUTH_TOKEN?.trim() };
  }
  const sqlitePath = env.SQLITE_PATH ?? "migration-jobs.sqlite";
  const file = isAbsolute(sqlitePath) ? sqlitePath : resolve(apiDir, sqlitePath);
  return { url: pathToFileURL(file).href };
}

const queue = await openJobQueue(queueConfig());
const sleep = (ms: number) => new Promise((wake) => setTimeout(wake, ms));

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await queue.close();
  process.exit(0);
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

if (env.DISCOVERY_ONCE === "1") {
  const result = await runOnce({ queue, workerId });
  if (result) console.log(JSON.stringify(result));
  await queue.close();
} else {
  while (!stopping) {
    const result = await runOnce({ queue, workerId });
    if (result === null) {
      await sleep(2000);
    } else {
      console.log(JSON.stringify(result));
    }
  }
  await queue.close();
}
