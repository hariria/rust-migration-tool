# Rust migration tool

The [Hono API](apps/api/src/api.ts) queues repository URLs in SQLite and turns Discovery reports into a dependency-ordered plan for porting Python to Rust. [Discovery](apps/discovery/src/worker.ts) runs separately. It clones the repository at a specific commit, analyzes its Python syntax without running project code, and posts the report to Planning. Planning publishes tasks with prerequisites to Vercel Board. Writing the Rust code remains a separate step.

## Planned migration workflow

Each repository starts as a parent task. Discovery and planning can split it into related component tasks that move independently through the workflow:

![Migration workflow showing agents, verification retries, human review, Board, and metrics](docs/migration-workflow.jpg)

- **Discover:** Identify components, dependencies, existing tests, and migration candidates.
- **Plan:** Break the work into tasks, identify dependencies, and choose critical behaviors to test.
- **Migrate:** Implement each component in Rust.
- **Test:** Write and run tests, including comparisons with the original Python behavior.
- **Verification:** Review test results and evidence. If verification fails, return to planning when the approach or tests need revision, or to migration when the Rust implementation needs fixes. Repeat testing and verification after changes.

The planned orchestrator will prioritize tasks based on dependencies: complete prerequisites before the tasks that depend on them, with human overrides. Board will track tasks and their relationships; Factory agents will perform the work. This describes the intended end-to-end workflow; see the sections below for the current implementation.

## Wagtail routing demo

Run in Git Bash with Node 24+, Python 3, Rust/Cargo, and a [Factory API key](https://docs.factory.com/sdk/typescript):

```bash
cd demo
npm install
export FACTORY_API_KEY="your-key"
export BOARD_SCOPE="your-vercel-team-id" # optional; uses Vercel CLI login
npm start
npm run report
```

The demo models Wagtail's default page routing; it does not run Wagtail itself. It runs generated Rust on the local machine, and the standalone demo is not yet connected to the API job worker, Vercel Sandbox, or a durable workflow. It posts an optional Board task and updates, but does not yet schedule Board dependencies or resume paused runs. See [the demo guide](demo/README.md) for configuration and artifact paths.

## Run locally

Use Node.js 24 or newer, pnpm 9.15.2, Git and Python 3. From the workspace root, start the API.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

In another terminal, start Discovery. It picks up one job at a time. Set `DISCOVERY_ONCE=1` to poll once and exit.

```sh
pnpm --filter @rust-migration/discovery start
```

The default setup uses `apps/api/migration-jobs.sqlite` and the Board SDK's local backend in `apps/api/.board/`. No Vercel credentials are needed. To try planning without a clone or a worker, post the [sample Discovery report](apps/discovery/engine/sample_app.discovery.json).

```sh
curl -sS 'http://127.0.0.1:3000/planning?dryRun=true' \
  -H 'Content-Type: application/json' \
  --data-binary @apps/discovery/engine/sample_app.discovery.json
```

Remove `?dryRun=true` to create tasks on the configured Board. For example, the sample plan ports `pricing.py::round_money` before `line_total`. Once `line_total` and `utils.py::slug` are ready, work can start on `views.py::order_detail`. The corresponding route waits for its handler.

## HTTP API

Send `Content-Type: application/json` with POST requests. When authentication is enabled, send `Authorization: Bearer <MIGRATE_API_KEY>` on both POST routes and on plan lookups. Keep the key on the calling server.

### Queue a repository

`POST /planning` accepts a single `repoUrl` field. `POST /migrate` uses the same queue and idempotency keys for compatibility.

```sh
curl -i http://127.0.0.1:3000/planning \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-1' \
  -d '{"repoUrl":"https://github.com/hariria/rust-migration-tool"}'
```

The API returns `202 Accepted` after SQLite acknowledges the write. The `Location` header points to `/planning/<jobId>`.

```json
{
  "jobId": "b37ac277-f3d3-4854-9dc8-a4cb4c722b05",
  "repoUrl": "https://github.com/hariria/rust-migration-tool",
  "status": "queued"
}
```

- Use an HTTPS repository URL with an owner and repository name. Nested groups and a `.git` suffix are supported. Omit credentials, query strings and fragments. The URL can be up to 256 characters. The `/migrate` request limit is 4 KiB.
- Reuse `Idempotency-Key` for retries. A matching retry returns the original job ID and current status. Another URL under the same key returns `409`. Keys accept 1–128 letters, digits, dots, underscores, colons or hyphens. Omit the key for a new job on every submission.
- `GET /planning/:jobId` returns the job and its `plan`. The plan is null until Discovery records the result. States are `queued`, `running`, `completed` and `failed`. An unknown ID returns `404`. Completion means the plan was published. Board tasks track the actual migration.
- While the worker is running, `GET http://127.0.0.1:4200/jobs/:jobId/discovery` serves the raw report from its local output directory. That read-only server is separate from the authenticated API.
- `GET /health` checks HTTP liveness. The `X-Request-Id` header matches the JSON request log.

### Connect an MCP client

Use Streamable HTTP at `https://rust-migration-tool-api.vercel.app/migrate` or `http://127.0.0.1:3000/migrate` locally. Configure the client's bearer token from `MIGRATE_API_KEY` when authentication is enabled. Browser clients must have an origin in `CORS_ORIGINS`. Keep the API key out of tool arguments.

The same endpoint accepts plain JSON and MCP JSON-RPC. Each MCP request is stateless and has the same 4 KiB limit. No separate MCP process is required.

| Tool                   | Example arguments                                                                           | Result                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `migrate`              | `{"repoUrl":"https://github.com/hariria/rust-migration-tool","idempotencyKey":"example-1"}` | Queues work for Discovery and returns `jobId`, `repoUrl` and `status`. Discovery sends its findings to Planning for publication on Vercel Board. |
| `get_migration_status` | `{"jobId":"b37ac277-f3d3-4854-9dc8-a4cb4c722b05"}`                                          | Reads the job and its saved `plan`. Use the ID returned by `migrate`.                                                                            |

The optional `idempotencyKey` argument works across MCP and HTTP retries. If a client also sends an `Idempotency-Key` header, the two keys must match. Successful calls include both structured data and its JSON text. Tool errors set `isError` to `true`.

### Plan a Discovery report

`POST /planning` also accepts the entire [Discovery 0.1 JSON document](apps/discovery/schema.json) as the request body, up to 4 MiB. A valid report goes directly to Planning. This input skips the queue. `?dryRun=true` previews the DAG and returns `board: null`. Dry runs require a report.

A successful response contains `planId`, `source`, `tasks`, `warnings` and `board`. The Board result includes the channel and a `taskIds` map from local task ID to Board message ID.

- Start with the Cargo workspace and Python reference fixtures. Port functions and classes in dependency order. Methods travel with their class. Mutually dependent units form a single task. Test files and historical database migrations are excluded from the port list.
- Tasks in the same zero-based `stage` can run in parallel. The `dependsOn` IDs determine when each task is ready. Shared utilities take priority within a stage. Route wiring waits for its resolved handlers. The last task checks end-to-end parity.
- The analyzer includes detected call edges, relevant test names and Python behaviors to check. Static analysis can miss dynamic calls. Review warnings for skipped files, unresolved routes and older reports missing edges. Older reports use a utility-first fallback.
- Planning uses [Board task dependencies](https://vercel.com/docs/board/sdk#tasks) and `noSync`. Wide joins use intermediate checks. A stable plan ID makes retries safe across batches, including when only part of a plan reached the Board. The timestamp and optional profiling output do not affect the ID.
- An invalid report or an empty Python implementation returns `422`. An unavailable queue or disabled publisher returns `503`. If Board publication fails, the API returns `502`. Retry the same report to resume. A queued job that fails is terminal. Submit a new job to retry inspection.

## Configuration and deployment

Copy [the API example](apps/api/.env.example) to `apps/api/.env` and [the Discovery example](apps/discovery/.env.example) to `apps/discovery/.env` for overrides.

| Variable                      | Used by   | Purpose                                                                                                                                          |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SQLITE_PATH`                 | Both      | Local file path relative to `apps/api` or an absolute path. Both processes must use the same file.                                               |
| `TURSO_DATABASE_URL`          | Both      | Shared Turso database URL for the hosted queue. Vercel never falls back to a temporary file.                                                     |
| `TURSO_AUTH_TOKEN`            | Both      | Server-side credential for that database. Give Discovery its own read/write token.                                                               |
| `MIGRATE_API_KEY`             | API       | Required with Turso, hosted Board, Vercel or production mode.                                                                                    |
| `PLANNING_URL`                | Discovery | Worker callback. Defaults to `http://127.0.0.1:3000/planning` locally. Use `https://rust-migration-tool-api.vercel.app/planning` for production. |
| `PLANNING_API_KEY`            | Discovery | The callback's bearer key. Set to the API's `MIGRATE_API_KEY`. The hosted worker requires both Planning variables.                               |
| `BOARD_MODE`                  | API       | Defaults to `local` in development and `vercel` in production or with Turso.                                                                     |
| `BOARD_NAME`, `BOARD_CHANNEL` | API       | The team's default Board and `migrations` channel unless overridden. Hosted publishing uses the deployment's Vercel identity.                    |
| `CORS_ORIGINS`                | API       | Comma-separated browser origins. Defaults to `http://localhost:5173,http://localhost:3000`.                                                      |
| `PORT`                        | API       | Standalone HTTP port. Defaults to `3000`. The server listens on loopback locally and on all interfaces when a key is set.                        |

Discovery needs a separate running process with Git and Python. It renews its five-minute lease every minute and checks ownership before submitting a report. On success, it saves the plan and completes the job in one SQLite transaction. Expired claims become eligible again. Run the worker on a machine suitable for inspecting untrusted repositories.

The `rust-migration-tool-api` Vercel project uses the [Hono preset](https://vercel.com/docs/frameworks/backend/hono), Node.js 24 and `apps/api` as its root. Include files outside that directory for workspace dependencies. The build outputs `dist/app.js`. Connect [Turso Cloud](https://vercel.com/marketplace/tursocloud/database) to Production, configure distinct API keys for Production and Preview, and leave Preview disconnected from production data. Previews can plan dry runs and cannot publish to the hosted Board.

### Board inspector preview

The inspector is disabled by default and cannot be enabled on production deployments. To try it on a protected Vercel preview, set these environment variables for **Preview only**, then redeploy that preview:

| Variable | Value |
| --- | --- |
| `BOARD_INSPECTOR_ENABLED` | `true` |
| `BOARD_INSPECTOR_PASSWORD` | A unique random password of at least 20 characters, stored as sensitive |
| `BOARD_NAME` | Optional existing Board name; omit for the project's team default |

Open `/board` on the preview URL and sign in with username `board` and the preview password. Protect the preview with Vercel Deployment Protection as well. The inspector reads and writes using the deployment's identity, not the visitor's Vercel identity. Grant that preview identity only the Board permissions it needs. Its default Board belongs to the Vercel project's team, so verify the team and Board before sharing the link. Planning in previews still cannot publish to the hosted Board.

For automatic deployments connect `hariria/rust-migration-tool` in the project's Git settings and select `main` as the production branch. Check [production health](https://rust-migration-tool-api.vercel.app/health) after deployment.

## Workspace commands

| Command          | Operation                                                  |
| ---------------- | ---------------------------------------------------------- |
| `pnpm check`     | Check formatting, imports and lint rules with Biome.       |
| `pnpm format`    | Apply Biome formatting.                                    |
| `pnpm typecheck` | Check all packages and tests with TypeScript 7.0.          |
| `pnpm test`      | Run the HTTP, Discovery, planning, Board and SQLite tests. |
| `pnpm build`     | Compile the workspace through Turborepo.                   |
| `pnpm start`     | Run the compiled API.                                      |
