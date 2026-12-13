import { serve } from "@hono/node-server";
import app, { localBackend } from "./app.ts";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

const hostname = localBackend ? "127.0.0.1" : "0.0.0.0";
const server = serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`Migration API listening on http://${hostname}:${port}`);
});

function shutdown() {
  server.close(async () => {
    await localBackend?.close();
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
