import type { JobQueue } from "@rust-migration/jobs";
import type { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { parseRepository } from "./repository.ts";

const unavailable = { error: "Migration queue unavailable" };

export type AppOptions = {
  jobs: Pick<JobQueue, "enqueue"> | undefined;
  origins?: string[];
  apiKey?: string;
};

export function configureApi(
  app: Hono,
  { jobs, origins = ["http://localhost:5173", "http://localhost:3000"], apiKey }: AppOptions,
) {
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

      if (!jobs) return c.json(unavailable, 503);
      try {
        const job = await jobs.enqueue(repoUrl, key);
        if (!job) {
          return c.json({ error: "Idempotency-Key already used for another migration" }, 409);
        }
        return c.json(job, 202);
      } catch (error) {
        console.error(
          JSON.stringify({
            requestId: c.var.requestId,
            error: error instanceof Error ? error.name : "Database error",
          }),
        );
        return c.json(unavailable, 503);
      }
    },
  );

  app.notFound((c) => c.json({ error: "Route not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error(JSON.stringify({ requestId: c.var.requestId, error: error.name }));
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
