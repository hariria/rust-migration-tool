import type { JobQueue } from "@rust-migration/jobs";
import type { Context, Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import type { PublishPlan } from "./board.ts";
import { InvalidReport, planMigration } from "./planner.ts";
import { parseRepository } from "./repository.ts";

const unavailable = { error: "Migration queue unavailable" };

export type AppOptions = {
  jobs: Pick<JobQueue, "enqueue" | "get"> | undefined;
  publish?: PublishPlan;
  origins?: string[];
  apiKey?: string;
};

function logError(c: Context, error: unknown) {
  console.error(
    JSON.stringify({
      requestId: c.var.requestId,
      error: error instanceof Error ? error.name : "Internal error",
    }),
  );
}

export function configureApi(
  app: Hono,
  {
    jobs,
    publish,
    origins = ["http://localhost:5173", "http://localhost:3000"],
    apiKey,
  }: AppOptions,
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
      exposeHeaders: ["X-Request-Id", "Location"],
      maxAge: 600,
    }),
  );

  app.get("/health", (c) => c.json({ status: "ok" }));

  if (apiKey) {
    const unauthorized = { message: { error: "Invalid or missing API key" } };
    const auth = bearerAuth({
      token: apiKey,
      noAuthenticationHeader: unauthorized,
      invalidAuthenticationHeader: unauthorized,
      invalidToken: unauthorized,
    });
    app.use("/migrate", auth);
    app.use("/planning", auth);
    app.use("/planning/:jobId", auth);
  }

  async function enqueue(c: Context, body: unknown) {
    const repoUrl = parseRepository(body);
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
      c.header("Location", `/planning/${job.jobId}`);
      return c.json(job, 202);
    } catch (error) {
      logError(c, error);
      return c.json(unavailable, 503);
    }
  }

  function postJson(
    path: string,
    maxSize: number,
    handler: (c: Context, body: object) => Promise<Response>,
  ) {
    app.post(
      path,
      bodyLimit({
        maxSize,
        onError: (c) => c.json({ error: `Request body exceeds ${maxSize / 1024} KiB` }, 413),
      }),
      async (c) => {
        if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") ?? "")) {
          return c.json({ error: "Expected application/json" }, 415);
        }
        const body = await c.req.json<unknown>().catch(() => null);
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return c.json({ error: "Expected a JSON object" }, 400);
        }
        return handler(c, body);
      },
    );
  }

  postJson("/migrate", 4096, enqueue);
  postJson("/planning", 4 * 1024 * 1024, async (c, body) => {
    const dryRun = c.req.query("dryRun");
    if (dryRun !== undefined && dryRun !== "true" && dryRun !== "false") {
      return c.json({ error: "dryRun must be true or false" }, 400);
    }
    if ("repoUrl" in body) {
      if (Object.keys(body).length !== 1 || dryRun === "true") {
        return c.json(
          {
            error: "Submit only repoUrl to queue inspection. Dry runs require a Discovery report.",
          },
          400,
        );
      }
      return enqueue(c, body);
    }

    const plan = planMigration(body);
    if (dryRun === "true") return c.json({ ...plan, board: null });
    if (!publish) return c.json({ error: "Board publishing is unavailable" }, 503);
    try {
      const board = await publish(plan);
      return c.json({ ...plan, board });
    } catch (error) {
      logError(c, error);
      return c.json(
        { error: "Board publication failed. Retry the same report.", planId: plan.planId },
        502,
      );
    }
  });

  app.get("/planning/:jobId", async (c) => {
    if (!jobs) return c.json(unavailable, 503);
    c.header("Cache-Control", "no-store");
    try {
      const job = await jobs.get(c.req.param("jobId"));
      return job ? c.json(job) : c.json({ error: "Job not found" }, 404);
    } catch (error) {
      logError(c, error);
      return c.json(unavailable, 503);
    }
  });

  app.notFound((c) => c.json({ error: "Route not found" }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof InvalidReport) return c.json({ error: error.message }, 422);
    logError(c, error);
    return c.json({ error: "Internal server error" }, 500);
  });

  return app;
}
