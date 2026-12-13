import { type Board, BoardError } from "@vercel/board";
import type { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { parseRepository } from "./repository.ts";

const conflictingKey = { error: "Idempotency-Key already used for another migration" };

export type AppOptions = {
  board: Board;
  channel?: string;
  origins?: string[];
  apiKey?: string;
};

export function configureApi(
  app: Hono,
  {
    board,
    channel = "migrations",
    origins = ["http://localhost:5173", "http://localhost:3000"],
    apiKey,
  }: AppOptions,
) {
  const migrations = board.as("migration-api");

  app.use(requestId());
  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    console.log(
      JSON.stringify({
        requestId: c.var.requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Math.round(performance.now() - start),
      }),
    );
  });
  app.use(secureHeaders());
  app.use(
    cors({
      origin: origins,
      allowMethods: ["GET", "POST", "OPTIONS"],
      allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Request-Id"],
      exposeHeaders: ["X-Request-Id"],
      maxAge: 600,
    }),
  );

  app.get("/health", (c) => c.json({ status: "ok" }));

  if (apiKey) {
    const unauthorized = { message: { error: "Invalid or missing API key" } };
    app.use(
      "/migrate",
      bearerAuth({
        token: apiKey,
        noAuthenticationHeader: unauthorized,
        invalidAuthenticationHeader: unauthorized,
        invalidToken: unauthorized,
      }),
    );
  }

  app.post(
    "/migrate",
    bodyLimit({
      maxSize: 4096,
      onError: (c) => c.json({ error: "Request body exceeds 4 KiB" }, 413),
    }),
    async (c) => {
      if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) {
        return c.json({ error: "Expected application/json" }, 415);
      }
      const repoUrl = parseRepository(await c.req.json<unknown>().catch(() => null));
      if (!repoUrl) {
        return c.json({ error: "Provide a valid HTTPS repository URL in repoUrl" }, 400);
      }
      const key = c.req.header("Idempotency-Key");
      if (key !== undefined && !/^[\w.:-]{1,128}$/.test(key)) {
        return c.json({ error: "Invalid Idempotency-Key" }, 400);
      }

      const { task } = await migrations.tasks.create(channel, {
        text: `Migrate ${repoUrl} to Rust`,
        labels: { kind: "rust-migration", repo_url: repoUrl },
        noSync: true,
        id: key ? `migrate:${key}` : undefined,
      });
      // Board can return the original task when a caller reuses a key with a new payload.
      if (task.labels.repo_url !== repoUrl || task.channel !== channel) {
        return c.json(conflictingKey, 409);
      }
      return c.json({ taskId: task.id, channel, repoUrl, status: task.task?.state }, 202);
    },
  );

  app.notFound((c) => c.json({ error: "Route not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    const code = error instanceof BoardError ? error.code : error.name;
    console.error(JSON.stringify({ requestId: c.var.requestId, error: code }));
    if (error instanceof BoardError) {
      if (error.code === "duplicate_id") {
        return c.json(conflictingKey, 409);
      }
      return c.json({ error: "Could not create the migration task on Vercel Board" }, 502);
    }
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
