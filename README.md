# Rust migration tool

The [Hono API](apps/api/src/api.ts) accepts a repository URL and inserts a job into SQLite. Discovery is a separate service that claims jobs directly from the database as capacity becomes available. The API never clones or modifies a repository. New requests go to the `jobs` table. Existing Vercel Board tasks stay on the Board.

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

Use Node.js 24 or newer and pnpm 9.15.2. From the workspace root, run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

By default the API listens on `127.0.0.1:3000` and uses `apps/api/migration-jobs.sqlite`. It creates the schema on first use. Run this in another terminal to queue a job and inspect the file.

```sh
curl -i http://127.0.0.1:3000/migrate \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-1' \
  -d '{"repoUrl":"https://github.com/vercel/examples"}'

sqlite3 apps/api/migration-jobs.sqlite 'SELECT id, repo_url, status, attempts FROM jobs'
```

## HTTP API

`POST /migrate` returns `202 Accepted` after the database acknowledges the write. A new job looks like this.

```json
{
  "jobId": "b37ac277-f3d3-4854-9dc8-a4cb4c722b05",
  "repoUrl": "https://github.com/vercel/examples",
  "status": "queued"
}
```

- Send an HTTPS repository URL with an owner and repository name. Nested groups and a `.git` suffix are supported. Omit credentials, query strings, and fragments. The URL can be up to 256 characters and the JSON body up to 4 KiB.
- Reuse the optional `Idempotency-Key` header for retries, including after a timeout or `503`. A matching retry returns the original ID and current status, even after completion. Reusing the key with another URL returns `409`. Omitting the key creates a new job on every submission. Keys accept 1–128 letters, digits, dots, underscores, colons, or hyphens.
- Send `Authorization: Bearer <MIGRATE_API_KEY>` when authentication is enabled. Keep this key on the calling server. The `X-Request-Id` response header matches the JSON request log.
- `GET /health` is public and checks HTTP liveness only. A missing or unavailable remote queue causes valid, authenticated migration requests to return `503`.

## Discovery

Both processes must use the same database. For local development use an absolute path to the same file on the same machine. For production give Discovery its own read/write token for the same Turso database. Keep these credentials out of migration requests.

TypeScript services in this workspace can depend on `@rust-migration/jobs` via `workspace:*`. Open one queue per process and claim once per available slot.

```ts
import { openJobQueue } from "@rust-migration/jobs";

const queue = await openJobQueue({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});
// For a local file, use { url: "file:///absolute/path/to/migration-jobs.sqlite" }.

const job = await queue.claim("discovery-1");
if (job) {
  // Hand job.jobId and job.repoUrl to the migration executor.
  // While running, periodically call await queue.renew(job).
  // On success call await queue.complete(job).
  // On terminal failure call await queue.fail(job, "Short diagnostic").
}
```

- `claim(workerId, seconds = 300)` atomically selects the oldest queued job or expired claim and marks it `running`. If it returns `null`, back off before polling again. The database stores timestamps as Unix seconds.
- Renew before the five-minute lease expires, for example once per minute. `renew`, `complete`, and `fail` return `false` if the job is no longer yours. Stop working on that attempt if this happens. Call `queue.close()` on shutdown.
- If a worker disappears, the next claim after expiry increments `attempts`. Delivery is at least once, so use the stable job ID to deduplicate external side effects. Both `completed` and `failed` are terminal. Use a new key for an intentional rerun.
- For Discovery implementations in another language, use the [schema and SQL](packages/jobs/src/index.ts). Keep selection and claim in one `UPDATE ... RETURNING`. Match the job ID, worker ID, attempt number, running status and unexpired lease on every renewal or completion.

## Configuration and deployment

For local overrides copy [apps/api/.env.example](apps/api/.env.example) to `apps/api/.env`. The standalone server binds to all interfaces when an API key is set. Use HTTPS when exposing it to clients.

| Variable             | Purpose                                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| `SQLITE_PATH`        | Local file path relative to the API directory or an absolute path. Defaults to `migration-jobs.sqlite`. |
| `TURSO_DATABASE_URL` | Shared database URL, such as `libsql://example.turso.io`. Required on Vercel.                           |
| `TURSO_AUTH_TOKEN`   | Server-side database credential. Set together with the URL.                                             |
| `MIGRATE_API_KEY`    | Required for Turso, Vercel, and `NODE_ENV=production`. Optional for local development.                  |
| `CORS_ORIGINS`       | Comma-separated browser origins. Defaults to `http://localhost:5173,http://localhost:3000`.             |
| `PORT`               | Standalone HTTP port. Defaults to `3000`.                                                               |

The `rust-migration-tool-api` project uses the [Hono preset](https://vercel.com/docs/frameworks/backend/hono), Node.js 24 and `apps/api` as its root. Include files outside that directory. The build compiles the jobs package and the API, then Vercel loads `dist/app.js`. The standalone server in `src/index.ts` is for running Node directly.

Connect [Turso Cloud](https://vercel.com/marketplace/tursocloud/database) to Production and verify both Turso variables before deploying. Configure separate sensitive `MIGRATE_API_KEY` values for Production and Preview. Leave Preview disconnected or give it a separate test database so preview requests never reach production Discovery workers. Vercel deployments never fall back to a local file.

For automatic deployments connect `hariria/rust-migration-tool` in the project's Git settings and select `main` as the production branch. Vercel then deploys pushes to `main` to production and creates previews for pushes to other branches. Check [production health](https://rust-migration-tool-api.vercel.app/health) after deployment.

## Workspace commands

| Command          | Operation                                             |
| ---------------- | ----------------------------------------------------- |
| `pnpm check`     | Check formatting, imports, and lint rules with Biome. |
| `pnpm format`    | Apply Biome formatting.                               |
| `pnpm typecheck` | Check both packages and tests with TypeScript 7.0.    |
| `pnpm test`      | Run the HTTP and SQLite queue tests.                  |
| `pnpm build`     | Compile both packages through Turborepo.              |
| `pnpm start`     | Run the compiled API.                                 |
