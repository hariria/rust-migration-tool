import { serve } from "@hono/node-server";
import { board } from "@vercel/board";
import { createApp } from "./app.ts";

const env = process.env;
const port = Number(env.PORT ?? 3000);
const production = env.NODE_ENV === "production" || Boolean(env.VERCEL);
const mode = env.BOARD_MODE ?? (production ? "vercel" : "local");
const apiKey = env.MIGRATE_API_KEY?.trim();

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}
if (mode !== "local" && mode !== "vercel") {
  throw new Error("BOARD_MODE must be local or vercel");
}
if (mode === "vercel" && !apiKey) {
  throw new Error("Set MIGRATE_API_KEY before accepting requests for Vercel Board");
}

const backend =
  mode === "local" ? (await import("@vercel/board/backend-local")).local() : undefined;
const app = createApp({
  board: backend ? board({ backend }) : board({ name: env.BOARD_NAME, ensure: false }),
  channel: env.BOARD_CHANNEL,
  origins: env.CORS_ORIGINS?.split(",").map((origin) => origin.trim()),
  apiKey,
});

const hostname = backend ? "127.0.0.1" : "0.0.0.0";
const server = serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`Migration API listening on http://${hostname}:${port} (Board mode: ${mode})`);
});

function shutdown() {
  server.close(async () => {
    await backend?.close();
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
