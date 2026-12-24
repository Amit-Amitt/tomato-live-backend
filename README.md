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

# Rider locations (Phase 7)

`POST /api/riders/:id/location` accepts a rider's own Bearer JWT and JSON `{ "lat": 22.3039, "lng": 70.8022 }`. It returns `{ "riderId": "<uuid>", "timestamp": "<ISO-8601>" }`. Riders should ping every five seconds. Valid latitude is ±85.05112878 because Redis GEO uses Mercator; longitude is ±180. Missing or expired heartbeats make riders offline after `RIDER_OFFLINE_SECONDS` (default 60). Rider GPS history is not written to PostgreSQL.

Redis uses `tomato:riders:geo` (GEOSET), `tomato:rider:{id}:heartbeat` (TTL string containing Redis server milliseconds), `tomato:riders:last-seen` (sorted set), and `tomato:rider:{id}:location` (Pub/Sub channel). A Lua update writes the location, heartbeat, and index atomically before publishing. Pub/Sub can lose events while a subscriber is disconnected; consumers must fetch a fresh authorized snapshot. No location subscription endpoint exists yet. A 30-second bounded cleanup sweep removes old GEO members only when their heartbeat is absent. Search always checks heartbeat independently of cleanup.

The internal `findNearbyRiders(lat,lng,radiusKm,limit)` method uses Redis GEOSEARCH ordered by distance, then bulk filters heartbeats and PostgreSQL rider availability and `capacity - reservedCapacity - assignedCapacity`. The result is advisory; dispatch must recheck under PostgreSQL locks. `DISPATCH_RADIUS_KM` defaults to 5.

To simulate 100 riders for 60 seconds against a running API with `EVAL_MODE=true`:

```sh
npm run rider:simulate -- --riders 100 --duration-seconds 60 --base-url http://localhost:3000
```

To use existing actors, save a JSON array of `{ "id": "<rider UUID>", "token": "<JWT>" }` and pass `--existing /path/to/actors.json`. The simulator never logs tokens. `--lat` and `--lng` set the center; `--concurrency` (default 20) limits requests. `--pause-indices 0,1 --pause-after-seconds 15 --pause-seconds 65` tests offline/reconnect behavior. SIGINT ends the run and prints successes, failures, mean latency, and p95 latency.
