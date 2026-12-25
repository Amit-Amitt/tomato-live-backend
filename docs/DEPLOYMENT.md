# Railway deployment preparation

This repository builds one image and runs two persistent services: the Express API and the BullMQ worker. The steps below use Railway service settings; no Railway config file is needed. Do not deploy until the changes have been reviewed and authorized.

## Create the services

1. In one Railway project and environment, add PostgreSQL and Redis. Keep their private networking enabled. Create two **empty** services named `api` and `worker`, then connect each to the same GitHub repository and branch with the repository root as its root directory. Disable GitHub autodeploy on both services before the first release. Railway does not order separate GitHub-push deployments, so use the manual release order below.
2. Use Railpack for both services. Set Build Command to `npm run build`. The repository's `package.json` selects Node 24 and npm 11. Keep `RAILPACK_PRUNE_DEPS=false` so the `prisma` CLI is present for the API pre-deploy command. Do not set `NPM_CONFIG_PRODUCTION=true` during the build.
3. Set the `api` Start Command to `npm start`, Pre-Deploy Command to `npm run db:deploy`, and HTTP Healthcheck Path to `/health`. Set a reasonable pre-deploy timeout, for example 300 seconds. Generate a public HTTP domain for the API only.
4. Set the `worker` Start Command to `npm run start:worker`. Leave its Pre-Deploy Command empty: migrations must run only from the API service. Keep the worker as a persistent service with one replica, no cron schedule, no public domain, and no HTTP healthcheck. Check its deploy log for `Dispatch worker ready` and use a restart-on-failure policy.

Railway's [pre-deploy command](https://docs.railway.com/deployments/pre-deploy-command) runs after build and before the new API starts; a failure blocks that API deployment. Prisma's `migrate deploy` applies pending committed migrations and records them in PostgreSQL. Do not use `migrate dev`, `db push`, or a second migration command on the worker.

## Variables

For the optional Vercel demonstration frontend, set `CORS_ORIGINS` on the API to the exact approved Vercel origin (comma-separated for additional approved origins). Leave it empty if no cross-origin browser frontend is used. The frontend stores only its public API origin in `VITE_API_BASE_URL`; see [frontend setup](../frontend/README.md).

Set these in Railway's Variables UI. Use reference variables for the same private database endpoints on both services; replace service names below if Railway named them differently. Never paste credentials into repository files or build commands.

| Variable | `api` | `worker` | Value |
| --- | --- | --- | --- |
| `DATABASE_URL` | required | required | `${{Postgres.DATABASE_URL}}` (same PostgreSQL database) |
| `REDIS_URL` | required | required | `${{Redis.REDIS_URL}}` (same Redis instance/database) |
| `NODE_ENV` | `production` | `production` | Runtime mode |
| `JWT_SECRET` | required | required by current environment validation | Same randomly generated value, at least 32 characters; store as a Railway shared variable |
| `PAYMENT_WEBHOOK_SECRET` | required | required by current environment validation | For evaluation, set the exact secret supplied in `PROBLEM_STATEMENT.md` in Railway, not in source code; share the same value |
| `EVAL_MODE` | `true` for evaluator | `true` for evaluator | Enables `/api/eval/actors`; use `false` outside evaluation |
| `OPENAI_API_KEY` | required for live AI | optional | Add a valid provider key privately in Railway; support uses a deterministic fallback if absent or unavailable |
| `TRUST_PROXY_HOPS` | `1` if Railway is the only ingress proxy | unnecessary | Use the actual number of trusted ingress hops; never trust arbitrary client forwarding headers |
| `RAILPACK_PRUNE_DEPS` | `false` | optional | Retains Prisma CLI for API pre-deploy migration |

Railway supplies `PORT` to the API. The server listens on `0.0.0.0:$PORT`; do not set a fixed public port. The worker does not listen on a port. The remaining validated variables and safe defaults are in [`.env.example`](../.env.example): JWT lifetime; payment timestamp tolerance; rider offline time, radius, and offer timeout; dispatch concurrency/poll/recovery intervals; ETA and SSE intervals; OpenAI model/timeout/tool limits; delay thresholds; and rate-limit settings. Set `SSE_HEARTBEAT_INTERVAL_MS` below the shortest idle timeout of any added proxy (default 15000 ms). Do not copy local example database URLs or passwords into Railway.

## Release order

1. Verify `npm run build` against the release commit and inspect its migrations. With autodeploy disabled, deploy the latest commit to `api` first. Wait for `npm run db:deploy` to succeed and `/health` to pass before starting or updating `worker`.
2. Deploy the **same commit** to `worker`; confirm `Dispatch worker ready` and that the process stays running. For later releases, deploy `api` first, then `worker`. Keep schema migrations backward compatible with the worker version already running during the API rollout. Avoid deploying an old API or worker against an incompatible schema.
3. Check `https://<api-domain>/health` returns 200 and `https://<api-domain>/docs` serves OpenAPI. In evaluator mode, verify `/api/eval/actors` is reachable and run the evaluator lifecycle with signed webhooks. Check a protected order's `/api/orders/:id/track` stream through the public domain with `curl -N -H "Authorization: Bearer <JWT>"`; it should send an immediate snapshot and heartbeat comments. Test a real AI request with a valid `OPENAI_API_KEY` if provider support is required.

The tracking endpoint already sends `text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, flushes headers, and emits heartbeat comments. If another proxy or CDN is added in front of Railway, disable response buffering and set its read/idle timeout above the heartbeat interval. SSE clients reconnect for a fresh snapshot; Redis Pub/Sub does not replay past events.

Railway references: [same-repository services](https://docs.railway.com/deployments/monorepo), [Node version resolution](https://railpack.com/languages/node), [autodeploy control](https://docs.railway.com/deployments/github-autodeploys), [healthchecks](https://docs.railway.com/deployments/healthchecks), and [reference variables](https://docs.railway.com/variables).
