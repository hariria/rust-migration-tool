import { board } from "@vercel/board";
import { Hono } from "hono";
import { configureApi } from "./api.ts";

const env = process.env;
const mode = env.BOARD_MODE ?? (env.VERCEL || env.NODE_ENV === "production" ? "vercel" : "local");
const apiKey = env.MIGRATE_API_KEY?.trim();

if (mode !== "local" && mode !== "vercel") {
  throw new Error("BOARD_MODE must be local or vercel");
}
if (env.VERCEL && mode === "local") {
  throw new Error("Vercel deployments require the hosted Board backend");
}
if (mode === "vercel" && !apiKey) {
  throw new Error("Set MIGRATE_API_KEY before accepting requests for Vercel Board");
}

export const localBackend =
  mode === "local" ? (await import("@vercel/board/backend-local")).local() : undefined;

// Vercel runs this Hono app directly. Only the standalone entry point opens a port.
export default configureApi(new Hono(), {
  board: localBackend
    ? board({ backend: localBackend })
    : board({ name: env.BOARD_NAME, ensure: false }),
  channel: env.BOARD_CHANNEL,
  origins: env.CORS_ORIGINS?.split(",").map((origin) => origin.trim()),
  apiKey,
});
