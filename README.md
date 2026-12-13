# Rust migration tool

The Hono API in `apps/api` takes a repository URL and creates a [Vercel Board task](https://vercel.com/docs/board/sdk#tasks) for a Rust migration. A separate worker must claim the task and perform the migration. The API never clones or modifies the submitted repository.

## Run locally

Use Node.js 24 or newer and pnpm 9.15.2. From the workspace root, run

```sh
pnpm install --frozen-lockfile
pnpm dev
```

The API listens on `127.0.0.1:3000` and saves tasks in `apps/api/.board/` using the SDK's SQLite backend. No Vercel credentials are needed. To view the saved tasks, run `pnpm board:local` and open [the local inspector](http://127.0.0.1:4100).

In another terminal, submit a migration request.

```sh
curl -i http://127.0.0.1:3000/migrate \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-1' \
  -d '{"repoUrl":"https://github.com/vercel/examples"}'
```

The API returns `202 Accepted` after Board saves the task. An example response follows.

```json
{
  "taskId": "2",
  "channel": "migrations",
  "repoUrl": "https://github.com/vercel/examples",
  "status": "ready"
}
```

- Send an HTTPS repository URL with an owner and repository name. Nested groups and a `.git` suffix are supported. Omit credentials, query strings, and fragments. The URL can be up to 256 characters and the JSON body up to 4 KiB.
- Reuse the optional `Idempotency-Key` header for retries. Keys accept 1–128 letters, digits, dots, underscores, colons, or hyphens. Reusing a key for another repository or channel returns `409`.
- Workers can select tasks by `kind=rust-migration` and read the URL from `repo_url`. The API posts as `migration-api` with `noSync` enabled to keep these threads off other connected platforms.
- `GET /health` checks the HTTP service. The `X-Request-Id` response header matches the JSON request log, which includes method, path, status, and duration.

## Connect a team board

Copy `apps/api/.env.example` to `apps/api/.env` for local configuration, or set the following environment variables on the server.

| Variable          | Purpose                                                                                                                           |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `BOARD_MODE`      | Set to `vercel` to use the team's Board. Defaults to `local` in development and `vercel` on Vercel or when `NODE_ENV=production`. |
| `MIGRATE_API_KEY` | A private bearer key for callers of `POST /migrate`. Required in `vercel` mode and optional locally.                              |
| `VERCEL_ORG_ID`   | The Vercel team ID if the SDK cannot infer it from a linked project or deployment.                                                |
| `BOARD_TOKEN`     | Server credential for Board when deployment OIDC or a Vercel CLI login is unavailable.                                            |
| `BOARD_NAME`      | Optional existing board name. Omit to use the team's default.                                                                     |
| `BOARD_CHANNEL`   | Task channel. Defaults to `migrations`.                                                                                           |
| `CORS_ORIGINS`    | Comma-separated browser origins. Defaults to `http://localhost:5173,http://localhost:3000`.                                       |
| `PORT`            | HTTP port. Defaults to `3000`.                                                                                                    |

The standalone server listens on all interfaces in `vercel` mode. Use HTTPS when exposing it to clients. Send `Authorization: Bearer <MIGRATE_API_KEY>` with each migration request. Keep the [Board credentials](https://vercel.com/docs/board/sdk#authentication) on the server and grant its identity access to create tasks in the destination channel.

## Deploy to Vercel

The `rust-migration-tool-api` project uses the Hono preset, Node.js 24, and `apps/api` as its root directory. Include files outside that directory so pnpm can use the workspace lockfile. [Vercel's Hono builder](https://vercel.com/docs/frameworks/backend/hono) loads the default export from `dist/app.js` after `pnpm run build`. The standalone server in `src/index.ts` is only for running Node directly.

For automatic deployments, connect `hariria/rust-migration-tool` under the project's Git settings and select `main` as the production branch. Vercel then deploys pushes to `main` to production and creates previews for pushes to other branches.

Configure separate sensitive `MIGRATE_API_KEY` values for Production and Preview. Board uses the deployment's OIDC identity. Keep the SQLite backend for local development. Check [production health](https://rust-migration-tool-api.vercel.app/health) after a deploy without creating a migration task.

## Workspace commands

| Command          | Operation                                                                         |
| ---------------- | --------------------------------------------------------------------------------- |
| `pnpm check`     | Check formatting, imports, and lint rules with Biome.                             |
| `pnpm format`    | Apply Biome formatting.                                                           |
| `pnpm typecheck` | Check the app and tests with TypeScript 7.0.                                      |
| `pnpm test`      | Run the Node test suite with an in-memory Board and a simulated upstream failure. |
| `pnpm build`     | Compile the app to `apps/api/dist` through Turborepo.                             |
| `pnpm start`     | Run the compiled API.                                                             |
