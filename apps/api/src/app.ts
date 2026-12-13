import { pathToFileURL } from "node:url";
import { openJobQueue } from "@rust-migration/jobs";
import { Hono } from "hono";
import { configureApi } from "./api.ts";

const env = process.env;
const apiKey = env.MIGRATE_API_KEY?.trim();
const url = env.TURSO_DATABASE_URL?.trim();
const authToken = env.TURSO_AUTH_TOKEN?.trim();
const remote = Boolean(env.VERCEL || url || authToken);

if ((remote || env.NODE_ENV === "production") && !apiKey) {
  throw new Error("Set MIGRATE_API_KEY before accepting migration requests");
}

async function connect() {
  if (!remote) {
    return openJobQueue({ url: pathToFileURL(env.SQLITE_PATH || "migration-jobs.sqlite").href });
  }
  // An unconfigured preview must never accept work into a temporary file.
  if (!url || !authToken || !/^(libsql|https):\/\//.test(url)) {
    console.error("Configure TURSO_DATABASE_URL and TURSO_AUTH_TOKEN to enable migrations");
    return;
  }
  return openJobQueue({ url, authToken });
}

export const jobs = await connect();

export default configureApi(new Hono(), {
  jobs,
  origins: env.CORS_ORIGINS?.split(",").map((origin) => origin.trim()),
  apiKey,
});
