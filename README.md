# Tomato Live backend

The backend currently provides the foundation, customer authentication, evaluation actors, order management, and a signed payment webhook. Dispatch, tracking, and support routes remain planned in `ARCHITECTURE.md`.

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
Set `TEST_DATABASE_URL` to a separate migrated database before running Jest. The test setup rejects the development database path; it never resets development data. For local Compose, create `tomato_live_test` and run `DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy`.

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Configuration is validated at startup. `DATABASE_URL`, `REDIS_URL`, and a `JWT_SECRET` of at least 32 characters are required. `JWT_EXPIRES_IN_SECONDS` defaults to 3600. `EVAL_MODE` defaults to false and must be true on the evaluator deployment to expose `POST /api/eval/actors`. Keep secrets in `.env` or deployment secret storage, never in Git. Public registration creates only customers; evaluation actors have no password and use issued JWTs.

`PAYMENT_WEBHOOK_SECRET` is required; set it to `whsec_aiopen_r2_test` in the evaluator deployment environment. `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` defaults to 300. To sign and send a mock successful payment to a running API, use:

```sh
npm run payment:simulate -- --order-id ORDER_UUID --amount 500 --base-url http://localhost:3000
```

Pass `--event-id evt_123` to replay the same event ID. The amount is in integer minor units and must equal the order total. The simulator prints the HTTP status and response. The webhook uses `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`; it needs no bearer token. Only `payment.succeeded` is supported. A valid duplicate is acknowledged without repeating payment processing. The webhook leaves the order PLACED for restaurant acceptance.

## Structure

- `src/app.ts`: Express wiring, health route, Swagger UI, common errors.
- `src/server.ts`: API startup and graceful shutdown.
- `src/worker.ts`: independent BullMQ worker startup and graceful shutdown.
- `src/config/`: Zod environment validation.
- `src/infrastructure/`: Prisma, ioredis, BullMQ, and Pino adapters.
- `src/modules/`: health, auth, evaluation actors, and orders are implemented.
- `src/modules/orders/`: order routes, state machine, transactions, idempotency, and integration tests.
- `src/shared/`: shared HTTP errors.
- `src/docs/`: OpenAPI document, expanded alongside actual routes.
- `prisma/`: schema and migrations.

The API process does not dispatch jobs. Later order state changes will record an outbox intent in PostgreSQL and the worker will perform dispatch asynchronously.
