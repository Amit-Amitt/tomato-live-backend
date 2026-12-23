# Tomato Live backend

Phase 1 provides the backend foundation: an Express API, a separate BullMQ worker, PostgreSQL through Prisma, Redis through ioredis, structured logging, OpenAPI documentation, and a dependency-aware health endpoint. Business routes are planned in `ARCHITECTURE.md` and are not implemented yet.

## Requirements

- Node.js 24 (local development version: 24.15.0)
- npm 11
- Docker with Compose for local PostgreSQL and Redis

## Run locally

```sh
npm ci
cp .env.example .env
docker compose up -d
npx prisma migrate deploy
npm run dev
```

In another terminal, run `npm run worker`. Visit `http://localhost:3000/health` and `http://localhost:3000/docs`. `/health` returns HTTP 200 only when PostgreSQL and Redis both respond; otherwise it returns HTTP 503 with dependency names and statuses. The worker handles only `system.ping` jobs in this phase.

For a production-style local run:

```sh
npm run build
npm start
npm run start:worker
```

## Checks

Start PostgreSQL and Redis with `docker compose up -d` before running the full test suite; database constraint tests use a real PostgreSQL connection and roll back their fixtures.

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Configuration is validated at startup. `DATABASE_URL` and `REDIS_URL` are required. `PORT`, `NODE_ENV`, and `LOG_LEVEL` have defaults. `ENABLE_EVAL_ACTORS` defaults to false; the evaluation route will be added in a later phase. Keep secrets in `.env` or deployment secret storage, never in Git.

## Structure

- `src/app.ts`: Express wiring, health route, Swagger UI, common errors.
- `src/server.ts`: API startup and graceful shutdown.
- `src/worker.ts`: independent BullMQ worker startup and graceful shutdown.
- `src/config/`: Zod environment validation.
- `src/infrastructure/`: Prisma, ioredis, BullMQ, and Pino adapters.
- `src/modules/`: feature modules; only health is implemented so far.
- `src/shared/`: shared HTTP errors.
- `src/docs/`: OpenAPI document, expanded alongside actual routes.
- `prisma/`: schema and migrations.

The API process does not dispatch jobs. Later order state changes will record an outbox intent in PostgreSQL and the worker will perform dispatch asynchronously.
