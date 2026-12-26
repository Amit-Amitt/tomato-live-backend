## Live Deployment

| Resource | URL |
|---|---|
| Backend API | https://tomato-live-backend-production-5c00a1e1.up.railway.app |
| Swagger Documentation | https://tomato-live-backend-production-5c00a1e1.up.railway.app/docs |
| Health Check | https://tomato-live-backend-production-5c00a1e1.up.railway.app/health |

## Evaluation

The backend is deployed on Railway with
PostgreSQL, Redis and a separate BullMQ worker.

Evaluation mode is enabled.

The repository includes API documentation,
integration tests, concurrency tests,
simulation scripts and benchmark reports.

The frontend source code is included in the
repository but is not deployed. All mandatory
backend APIs are independently accessible.

# Tomato Live backend

The backend provides authentication, evaluation actors, orders, signed payments, rider locations, asynchronous dispatch, live order tracking, and AI-assisted support.

The optional [demonstration frontend](frontend/README.md) lives in `/frontend` and can be deployed separately to Vercel.

## Requirements

- Node.js 24 (local development version: 24.15.0)
- npm 11
- Docker with Compose for local PostgreSQL and Redis

For Railway, run the API and dispatch worker as separate services from this repository. See [the deployment guide](docs/DEPLOYMENT.md) for exact build/start commands, migration order, private variables, healthchecks, and SSE verification.

## Run locally

```sh
npm ci
cp .env.example .env
docker compose up -d
npx prisma migrate deploy
npm run dev
```

In another terminal, run `npm run worker`. Visit `http://localhost:3000/health` and `http://localhost:3000/docs`. `/health` returns HTTP 200 only when PostgreSQL and Redis both respond; otherwise it returns HTTP 503 with dependency names and statuses.

For a production-style local run:

```sh
npm run build
npm start
npm run start:worker
```

## Checks

Start PostgreSQL and Redis with `docker compose up -d` before running the full test suite; integration tests use real PostgreSQL and Redis.
Set `TEST_DATABASE_URL` to a separate migrated local database with `test` in its name before running Jest. The test setup rejects the development database path, nonlocal services, production mode, and a Redis database equal to development; it never resets development data. `TEST_REDIS_URL` defaults to `redis://localhost:6379/1`, while local development uses Redis database 0. For local Compose, create `tomato_live_test` and run `DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy`.

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:unit
npm run test:integration
npm run test:e2e
npm run test:concurrency
npm run test:contracts
```

Configuration is validated at startup. `DATABASE_URL`, `REDIS_URL`, and a `JWT_SECRET` of at least 32 characters are required. `JWT_EXPIRES_IN_SECONDS` defaults to 3600. `EVAL_MODE` defaults to false and must be true on the evaluator deployment to expose `POST /api/eval/actors`. Keep secrets in `.env` or deployment secret storage, never in Git. Public registration creates only customers; evaluation actors have no password and use issued JWTs.

Redis rate limiting is enabled by default. `RATE_LIMIT_ENABLED=false` disables it; the default 60-second window permits 30 login/register requests per IP, 600 general requests per verified actor, and 20 AI support requests per actor. `RATE_LIMIT_WINDOW_SECONDS`, `RATE_LIMIT_AUTH_REQUESTS`, `RATE_LIMIT_ACTOR_REQUESTS`, and `RATE_LIMIT_AI_REQUESTS` tune these limits. Exceeding a limit returns the standard `RATE_LIMITED` error with HTTP 429 and `Retry-After`. If Redis fails, auth and AI requests return 503; general API requests continue. Evaluation actor generation, signed webhooks, rider GPS updates, rider offer polling, and SSE tracking are exempt. Set `TRUST_PROXY_HOPS` only to the number of trusted reverse-proxy hops that exclusively front the API; it defaults to 0 so client-supplied forwarding headers cannot change the IP bucket.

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
- `src/modules/`: health, auth, evaluation actors, orders, payments, riders, dispatch, and tracking are implemented.
- `src/modules/orders/`: order routes, state machine, transactions, idempotency, and integration tests.
- `src/shared/`: shared HTTP errors.
- `src/docs/`: OpenAPI document, expanded alongside actual routes.
- `prisma/`: schema and migrations.

The API process records a READY outbox intent in PostgreSQL. The worker performs dispatch asynchronously.

# Rider locations (Phase 7)

`POST /api/riders/:id/location` accepts a rider's own Bearer JWT and JSON `{ "lat": 22.3039, "lng": 70.8022 }`. It returns `{ "riderId": "<uuid>", "timestamp": "<ISO-8601>" }`. Riders should ping every five seconds. Valid latitude is ±85.05112878 because Redis GEO uses Mercator; longitude is ±180. Missing or expired heartbeats make riders offline after `RIDER_OFFLINE_SECONDS` (default 60). Rider GPS history is not written to PostgreSQL.

Redis uses `tomato:riders:geo` (GEOSET), `tomato:rider:{id}:heartbeat` (TTL string containing Redis server milliseconds), `tomato:riders:last-seen` (sorted set), and `tomato:rider:{id}:location` (Pub/Sub channel). A Lua update writes the location, heartbeat, and index atomically before publishing. Pub/Sub can lose events while a subscriber is disconnected; consumers must fetch a fresh authorized snapshot. Location events reach clients only through authorized order tracking streams. A 30-second bounded cleanup sweep removes old GEO members only when their heartbeat is absent. Search always checks heartbeat independently of cleanup.

The internal `findNearbyRiders(lat,lng,radiusKm,limit)` method uses Redis GEOSEARCH ordered by distance, then bulk filters heartbeats and PostgreSQL rider availability and `capacity - reservedCapacity - assignedCapacity`. The result is advisory; dispatch must recheck under PostgreSQL locks. `DISPATCH_RADIUS_KM` defaults to 5.

To simulate 100 riders for 60 seconds against a running API with `EVAL_MODE=true`:

```sh
npm run rider:simulate -- --riders 100 --duration-seconds 60 --base-url http://localhost:3000
```

To use existing actors, save a JSON array of `{ "id": "<rider UUID>", "token": "<JWT>" }` and pass `--existing /path/to/actors.json`. The simulator never logs tokens. `--lat` and `--lng` set the center; `--concurrency` (default 20) limits requests. `--pause-indices 0,1 --pause-after-seconds 15 --pause-seconds 65` tests offline/reconnect behavior. SIGINT ends the run and prints successes, failures, mean latency, and p95 latency.

## Asynchronous dispatch (Phase 8)

Run the API with `npm run dev` and the independent dispatch process with `npm run worker`. For compiled processes, run `npm run build`, `npm start`, and `npm run start:worker` in separate terminals. Apply additive migrations with `npm run db:deploy` before starting. Set `EVAL_MODE=true` on an evaluator deployment. The default offer timeout is 30 seconds. `DISPATCH_WORKER_CONCURRENCY`, `DISPATCH_RETRY_DELAY_MS`, `OUTBOX_POLL_INTERVAL_MS`, and `DISPATCH_RECOVERY_INTERVAL_MS` tune the worker; defaults are in `.env.example`.

`GET /api/riders/:id/offers` requires that rider's Bearer JWT and returns exactly `{ "offers": [{ "offer_id": "<uuid>", "order_id": "<uuid>" }] }`, or an empty array. `POST /api/riders/:id/offers/:offerId/accept` takes no body and returns `{ "assignment_id", "order_id", "rider_id" }`; identical retries return the same assignment. Offers are valid only while PENDING, before their database `expiresAt`, and while the order is READY. Acceptance does not mark the order PICKED_UP.

READY writes an outbox intent in the same PostgreSQL transaction. The worker publishes that intent to the `tomato-dispatch` BullMQ queue and tries nearby eligible riders. PostgreSQL locks, uniqueness constraints, and trigger maintained counters protect reservations and assignments. A 30-second offer expiry schedules the next untried rider. If no rider qualifies, a bounded delayed retry and periodic recovery revisit the READY order. The outbox uses at-least-once delivery; duplicate jobs reread PostgreSQL state. Order and assignment events are published to ephemeral Redis Pub/Sub, while PostgreSQL retains durable status history.

## Live order tracking (Phase 9)

`GET /api/orders/:id/track` opens an SSE stream for the customer owner, owning restaurant, assigned rider, or admin. Send the JWT in the `Authorization: Bearer` header. The first `order.snapshot` contains order/payment status, restaurant and delivery coordinates, assigned rider ID, fresh rider position or `null`, online state, last seen time, and an estimated ETA in seconds. It also includes `estimated_arrival_at`, `eta_calculated_at`, and relevant order timestamps. Offline GPS is never shown as current. Delivered orders have zero ETA; cancelled orders have unavailable ETA. Terminal streams send a final snapshot and close.

The stream may send `order.status.updated`, `rider.assigned`, `rider.location.updated`, `rider.online.updated`, `eta.updated`, `order.delivered`, and `order.cancelled`. Each event has an `event:` line, JSON `data:` line, and a blank line. Heartbeats are SSE comments every `SSE_HEARTBEAT_INTERVAL_MS` (default 15000). The server disables proxy buffering where supported, closes streams at JWT expiry, and bounds slow-client buffering. The API and worker run independently; the worker publishes order/assignment events after commit through the outbox, while rider location updates publish after Redis storage succeeds.

## AI support and operations delay classification

Send `POST /api/support/ask` with a Bearer JWT and JSON `{ "order_id": "<order UUID>", "question": "Where is my order?" }`. An example response is `{ "order_id": "<same UUID>", "status": "READY", "answer": "Order <UUID> is READY. Payment is SUCCEEDED. A rider has not been assigned yet. A delivery ETA is unavailable.", "mode": "fallback", "fallback_reason": "AI_UNAVAILABLE", "delay": null, "eta": { "available": false, "eta_seconds": null, "estimated_arrival_at": null, "stage": "READY", "calculated_at": "<ISO time>", "location_fresh": false, "assumptions": "..." }, "location": { "availability": "UNASSIGNED", "rider_id": null, "online": null, "location": null, "last_seen": null, "location_fresh": false, "order_id": "<same UUID>" } }`. Actual timestamps and values come from the current order. A "why is it late?" question also returns a `delay` object.

The customer owner, owning restaurant, assigned rider, and admin can ask. The admin and owning restaurant can call `GET /api/support/orders/:orderId/delay` for an independent operational classification. The four model tools are `get_order_status`, `get_rider_location`, `get_order_eta`, and `classify_delay_reason`; all accept only `{order_id}` and are bound to the authorized order. The OpenAI SDK selects tools and receives structured results. The server constructs the final factual answer from current backend data, so model text cannot substitute a status, location, or ETA. Missing key, invalid key, timeout, rate limit, invalid tool call, or loop limit returns a deterministic answer with `mode: "fallback"` and a reason. The model has no order or payment write tools.

Set `OPENAI_API_KEY` in a private environment to enable live model calls. `OPENAI_MODEL` defaults to `gpt-4o-mini`; `AI_REQUEST_TIMEOUT_MS=15000`, `AI_MAX_TOOL_ITERATIONS=5`, and `AI_MAX_OUTPUT_TOKENS=500` bound requests. The official SDK version is pinned in `package-lock.json`. The optional real provider smoke test runs only with `LIVE_AI_SMOKE_TEST=true` and a valid key. Delay thresholds default to 600 seconds for payment and acceptance, 1800 for preparation and delivery, 180 for assignment, and 600 for pickup; use the `DELAY_*_SECONDS` variables in `.env.example` to tune them. Results include `reason_code`, `evidence`, `elapsed_seconds`, `threshold_seconds`, and `inferred`. Stage age indicates an operational delay, not a confirmed traffic or kitchen problem. ETA uses average speed and geometry, without live traffic or road routing; missing fresh location yields no ETA.

Each API process has one dedicated Redis subscriber connection shared across its SSE clients. It subscribes to `tomato:order:{orderId}:events` and, once assigned, `tomato:rider:{riderId}:location`; subscriptions are removed when no client needs them. Redis Pub/Sub is ephemeral. A reconnecting client receives a current authoritative snapshot, not historical replay or durable event IDs. Periodic snapshot refresh (default 15000 ms) and subscriber reconnect refresh recover current state after missed messages. ETA uses Haversine distance (Earth radius 6371 km), a road multiplier (default 1.3), average speed (default 20 km/h), and a 120-second pickup buffer before pickup. It is an estimate, not live traffic or road routing.

```sh
curl -N -H "Authorization: Bearer $TRACKING_JWT" \
  http://localhost:3000/api/orders/ORDER_UUID/track
```

For a terminal client, use `npm run tracking:watch -- --order-id ORDER_UUID --base-url http://localhost:3000` with `TRACKING_JWT` supplied through the environment. The script prints events, coordinates, and ETA without printing the token, and exits on SIGINT. In browser code, use `fetch(url, { headers: { Authorization: 'Bearer ' + token } })` and read `response.body` as an SSE stream. Native `EventSource` cannot set this header; tokens are not accepted in the query string.

## Phase 11 contract tests and load simulation

`docs/REQUIREMENT_MATRIX.md` maps each mandatory requirement and exact evaluator endpoint to source and executed tests. The complete evaluator lifecycle test uses public HTTP routes, a real BullMQ worker, PostgreSQL, Redis, SSE and ETA, plus a mocked AI provider. `src/test/invariants.ts` checks a consistent PostgreSQL snapshot after simulation. The simulator writes lifecycle changes only through HTTP; its Prisma connection is read-only for audit and latency measurements.

The simulator has `SMOKE` (10 orders/5 riders), `STANDARD` (200/100), `EVALUATOR` (300/100 within a fixed 120-second window), `EXPIRATION` (a rider ignores a real 30-second offer), `OFFLINE` (selected riders stop GPS updates for more than the real 60-second heartbeat), and `RECOVERY` (a managed worker is stopped and restarted). It accepts `--orders`, `--riders`, `--restaurants`, `--customers`, `--concurrency`, `--duration-seconds` except EVALUATOR, `--gps-interval-ms`, `--preparation-ms`, `--seed`, `--base-url`, and `--report-dir`. Defaults use 5-second GPS pings and rider capacity 2. The seed controls simulator choices and movement; `/api/eval/actors` randomizes its own initial coordinates.

For each profile, create and migrate a **new local test database** and use a separate nonzero Redis database. Start the compiled API and worker with that database URL, Redis URL, `EVAL_MODE=true`, and `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test`. In the simulator terminal, keep the ordinary `DATABASE_URL` and `REDIS_URL` pointing to development and set separate simulation targets:

```sh
SIMULATION_DATABASE_URL='postgresql://tomato:tomato_dev@localhost:5432/tomato_live_phase11_standard?schema=public' \
SIMULATION_REDIS_URL='redis://localhost:6379/3' \
PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test \
npm run simulate -- --profile STANDARD --base-url http://127.0.0.1:3001
```

Use `--profile RECOVERY --manage-worker` only when there is no separately running worker for that profile. The simulator rejects a development database, a nonlocal database, and Redis database 0. It emits per-profile JSON and Markdown in `reports/`; `reports/simulation-summary.md` records the actual Phase 11 results. Reports include counts, unfinished orders, HTTP status distribution, request latency p50/p95/p99, offer creation and confirmed assignment latency, retries, GPS success, queue backlog, and invariant violations. A nonpassing audit or incomplete workload exits nonzero. The local results are single-host measurements; they do not establish deployed or multi-host performance. The optional live AI smoke test remains opt-in.
