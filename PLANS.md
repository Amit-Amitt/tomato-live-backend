# Tomato Live implementation plan

## Progress: demonstration frontend 2026-12-26

- Added an optional Vite/React frontend in `/frontend` with customer, restaurant, rider, operations, support, and evaluator demo views. The dashboard scopes counts to authorized order IDs known in this browser tab; global counts and exact offer expiration remain explicitly unavailable because the API does not expose them. Demo payment stays with the existing signed server-side webhook workflow.
- Added exact-origin `CORS_ORIGINS` validation at the Express boundary for browser access from an approved Vercel frontend. JWT roles, resource authorization, evaluator contracts, and payment verification are unchanged. Frontend tokens remain in memory; tracking uses authenticated fetch SSE and cleans up streams and GPS timers.
- Frontend typecheck and production build passed under Node 24. Backend build, typecheck, lint, and full Jest passed: 16 suites and 145 tests, with one opt-in live AI test skipped. A local API/Vite smoke check returned 200 for a frontend deep link, proxied `/health`, and proxied `/docs`; the eval route returned validation 400 for an invalid request, approved CORS preflight returned 204, and an unapproved origin returned 403. Browser UI interaction, real payment completion from the demo lab, and a live Vercel/Railway deployment remain untested.

## Progress: Phase 14 Railway deployment preparation 2026-12-25

- Added `docs/DEPLOYMENT.md` with two services from the same repository, shared private PostgreSQL/Redis references, Node 24/npm 11, build/start commands, one API pre-deploy `prisma migrate deploy`, disabled autodeploy and manual API-before-worker release order, variables, health/docs/SSE checks, and evaluator-only environment settings. No deployment was performed.
- Declared Node/npm engines, made the API bind `0.0.0.0:$PORT` explicitly, and enabled IPv4/IPv6 DNS lookup for ioredis on Railway private networking. No API contract or schema changed.
- `npm run build` and `npm run typecheck` passed. `npm run db:deploy` against the isolated local test database found seven applied migrations and no pending migrations. A production-mode smoke run used `npm start` and `npm run start:worker`: `/health` and `/docs` returned 200, eval actors returned 200 with `EVAL_MODE=true`, an authenticated SSE snapshot crossed a local reverse proxy with `text/event-stream` and `X-Accel-Buffering: no`, the worker remained running after API shutdown, and both processes logged SIGTERM shutdown. Railway-side behavior and real AI provider access remain unverified.

## Progress: Phase 13 final security and requirement audit 2026-12-25

- Reviewed the exact evaluator contracts, role/ownership checks, raw-body webhook HMAC and event replay handling, dispatch transactions/capacity constraints, validation/error envelope, AI tool authorization/provider wiring, evaluation configuration, rate limiting, and API/worker startup and shutdown against `PROBLEM_STATEMENT.md`, the requirement matrix, and simulation reports.
- Confirmed and fixed one high-priority rate-limit bypass: Express accepts mixed-case and trailing-slash route variants, while the limiter previously used exact path matching. The limiter now normalizes those paths; a regression test covers auth and AI buckets. No other production code was changed.
- `npm test -- --silent`: 15 suites and 144 tests passed; one opt-in live AI smoke test skipped. `npm run build`, `npm run typecheck`, and `npm run lint` passed. The first test attempt lacked local database/socket access; after starting local Compose services, the suite passed with socket access. A compiled production-mode API and worker started against isolated test services; `/health` returned 200, the enabled eval route returned validation 400 for an invalid body, and both processes exited 0 on SIGTERM.
- Scanned tracked files and 222 historical source blobs for common private-key, token, and credential patterns. No unintended secret was found; documented local example credentials and the evaluator webhook test secret remain public test values. `npm audit --omit=dev` reported four high and zero critical advisories in the Prisma CLI/config dependency chain (`deepmerge-ts` and `effect`). The suggested fix is a major Prisma upgrade, deferred for separate compatibility testing; no forced audit fix was used. Live provider operation, deployment settings, and deployed performance remain unverified.

## Progress: Phase 11 integration, concurrency and load verification 2026-12-25

- Added `docs/REQUIREMENT_MATRIX.md`, a real PostgreSQL/Redis/BullMQ evaluator lifecycle and contract test, reusable repeatable-read invariant audit, concurrent duplicate delivery test, isolated Redis test database, and named npm test scripts. A lifecycle test found and fixed a Phase 10 bug where a single valid `get_order_status` model tool call was incorrectly marked fallback.
- Added `scripts/simulate.ts` with SMOKE, STANDARD, EVALUATOR, EXPIRATION, OFFLINE, and RECOVERY profiles, bounded public HTTP workloads, moving riders, signed webhooks, worker-driven dispatch, read-only database timing/audit, and machine/human-readable reports. Each executed profile used a separate migrated local database and Redis database. The simulator never creates assignments or changes order state in PostgreSQL.
- Actual runs: SMOKE delivered 10/10 in 1.39 s; STANDARD delivered 200/200 in 12.00 s; EVALUATOR delivered 300/300 in 12.01 s inside its 120-second window; RECOVERY delivered 10/10 in 6.41 s after a managed worker restart; EXPIRATION delivered 10/10 in 31.73 s with two real expired offers; OFFLINE delivered 10/10 in 72.18 s after a real 60-second heartbeat lapse. Every passing report recorded zero failed requests, zero double assignments, and zero capacity violations. Exact p50/p95/p99 and other metrics are in `reports/simulation-summary.md` and per-profile JSON.
- A first STANDARD run shared stale rider fixtures with SMOKE and exposed an audit bug, which was fixed by checking actual rider existence and global counters. The clean isolated rerun passed. The first EXPIRATION scenario ignored three riders and left 2/10 unfinished at 80 seconds; the corrected scenario ignores the first rider actually offered an order, then passed without changing the production 30-second timeout. Measured offer polling was reduced from twice to once per rider per second in the simulator.
- `npm run test:unit` passed 3 suites and 20 tests; `npm run test:integration` passed 8 suites and 104 tests; `npm run test:e2e` passed 2 tests; `npm run test:concurrency` passed 3 suites and 62 tests; `npm run test:contracts` passed 3 suites and 11 tests. Final `npm run build`, `npm run typecheck`, and `npm run lint` passed. Final `npm test` passed 14 suites and 136 tests with one opt-in live AI smoke test skipped. The module-local 100-rider/300-READY-order stress test assigned all 300 in 5,612 ms in that final full run. A read-only re-audit of all six reported simulation databases with the strengthened history and payment checker found zero violations. Live AI, deployed performance, public GitHub visibility/creation date, and multi-host load remain unverified; they are not claimed as passed.

## Progress: Phase 10 AI support 2026-12-25

- Added authenticated `POST /api/support/ask` with `{order_id,question}` and a server-grounded response. Customer owners, owning restaurants, assigned riders, and admins follow existing order read permissions. Every model-selected tool is allowlisted, Zod-validated, and bound to the authorized order. The official OpenAI SDK runs bounded Chat Completions tool calling with configurable model, timeout, token limit, and iteration limit. The final answer uses fresh backend facts; provider and tool failures report explicit deterministic fallback.
- Added `get_order_status`, `get_rider_location`, `get_order_eta`, and `classify_delay_reason`. Added the admin/owning-restaurant `GET /api/support/orders/:orderId/delay` operational view. Classification is on demand, based on stage timestamps, payment, offers, assignment, and heartbeat with configurable thresholds and evidence. No schema migration was needed.
- Added OpenAPI, environment documentation, architecture sequence diagram, and real PostgreSQL/Redis integration tests with a mocked AI provider. On 2026-12-25, `npm run build`, `npm run typecheck`, and `npm run lint` passed. `npm test` passed 13 suites and 133 tests; the opt-in live AI smoke suite was skipped because it was not enabled. The 100-rider/300-order stress case assigned all 300 orders in 6,338 ms. No live provider request was made or claimed.

## Progress: Phase 9 real-time order tracking 2026-12-25

- Added authenticated `GET /api/orders/:id/track` with immediate authoritative snapshot, status/assignment/location/online/ETA events, terminal close, heartbeat comments, bounded backpressure, JWT expiry close, and graceful shutdown. A shared dedicated Redis subscriber reference-counts order and assigned-rider channels; reconnect and periodic refresh repair current state after missed Pub/Sub events. The snapshot/subscription gap is closed by a second authoritative read. No SSE event IDs or historical replay are promised because Redis Pub/Sub is ephemeral.
- Added Haversine and deterministic configurable ETA (speed 20 km/h, road multiplier 1.3, pickup buffer 120 seconds by default), with null ETA for missing or offline GPS and cancelled orders, zero ETA for delivered orders. Added the tracking demo script, OpenAPI route/schema, README usage, and architecture sequence diagram. No database schema migration was needed.
- Real PostgreSQL/Redis HTTP integration tests cover authorization, stream formatting and headers, snapshots, heartbeat, assignment, rider GPS, ETA, offline transition, status/delivery, multiple clients and order isolation, missed-event refresh, Redis reconnect, actual worker-to-API outbox publication, backpressure, and connection cleanup. Unit tests cover Haversine and ETA edge cases. On 2026-12-25, `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 12 suites and 123 tests. The existing 100-rider/300-order dispatch stress run passed in 7,889 ms during the final full suite.

## Progress: Phase 8 asynchronous dispatch 2026-12-24

- Added `tomato-dispatch` BullMQ jobs, a PostgreSQL `FOR UPDATE SKIP LOCKED` outbox publisher, worker-side nearest rider reservation, 30-second offers, rider offer listing/acceptance endpoints, delayed expiration, bounded retry rounds, and periodic recovery. READY still performs no dispatch work in its HTTP request. Capacity is maintained by the existing database triggers and checked under the order → rider → offer lock order.
- Added `Order.dispatchRound`, `Order.dispatchNextAttemptAt`, `DispatchOffer.round`, and recovery indexes through additive migrations `20261224140000_dispatch_retry_round` and `20261224150000_dispatch_recovery_cursor_indexes`, applied to the isolated test and local development databases without reset. Added status and assignment outbox events for future tracking, documented the exact offer-list evaluator shape, and kept the evaluation actor contract unchanged.
- Real PostgreSQL/Redis/BullMQ integration tests cover outbox publication, role and ownership enforcement, expiration, duplicate acceptance, cancellation and expiry races, retry after rider availability, missing-job and restart recovery, rollback after a failed offer insert, and capacity invariants. The final 100-rider/300-READY-order stress run completed in 7,811 ms: 200 initial offers were accepted, 100 deliveries released capacity, and all 300 orders received one assignment. No duplicate assignments, duplicate pending offers, negative counters, counter mismatches, or capacity breaches were observed in a consistent PostgreSQL snapshot. On 2026-12-24, `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 10 suites and 108 tests. `npm run worker` started with concurrency 10 against the isolated test database; the compiled worker also started and handled SIGINT with exit code 0.

## Progress: Phase 7 Redis GEO rider locations completed 2026-12-24

- Added the rider route/controller/service/repository/schema/types/location service, `POST /api/riders/:id/location`, strict JWT rider ownership, Redis GEO and Lua-atomic heartbeat/index/Pub/Sub updates, bulk PostgreSQL candidate filtering, and bounded race-safe stale cleanup. Location writes do not touch PostgreSQL. The service uses configurable `RIDER_OFFLINE_SECONDS=60` and `DISPATCH_RADIUS_KM=5` defaults.
- Evaluation actor creation now reuses the location service in bounded batches while retaining its exact response and requested capacity. Added OpenAPI, environment documentation, and a 100-rider-capable location simulator. Dispatch, offers, SSE, and support remain future phases.
- Rider integration tests used real isolated PostgreSQL and Redis. On 2026-12-24, `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 9 suites and 90 tests. A 10-second run of `npm run rider:simulate -- --riders 100 --duration-seconds 10 --base-url http://localhost:3001` against the isolated test database completed 200 successful pings, 0 failed pings, 31.6 ms average latency, and 83.1 ms p95 latency. The simulator created 100 fixture riders in the isolated test database; no development or production database was reset.

## Progress: signed payment webhook completed 2026-12-24

- Added a signature-authenticated, raw-body `POST /api/payments/webhook` module with a 64 KiB limit, bounded timestamps, HMAC-SHA256 and timing-safe comparison, strict event validation, amount check, and consistent error responses. The webhook marks the pending payment SUCCEEDED without changing PLACED order status.
- Added `Payment.succeededAt` through migration `20261224090000_payment_timestamp`, applied additively to development and isolated test databases. PostgreSQL order/payment locks, unique event IDs, and the successful-payment index protect replay and concurrency. Cancelled unpaid orders retain an unprocessed event for reconciliation.
- Added `scripts/sign-payment-webhook.ts` and `npm run payment:simulate`. Signature and PostgreSQL integration suites cover raw whitespace, replay, amount mismatches, 20 simultaneous duplicate events, rollback/retry, order gate, and payment/cancellation races. On 2026-12-24, `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 8 suites and 80 tests against the isolated test database and local Redis.

## Progress: order management and idempotency completed 2026-12-23

- Added a modular order route/controller/service/repository/schema/state-machine implementation for POST `/api/orders`, GET `/api/orders/:id`, and POST `/api/orders/:id/status`. Creation calculates minor-unit totals and commits items, pending payment, initial history, and the scoped idempotency record atomically. Status changes use order-row locking, payment gating, ownership rules, history, and a READY outbox intent.
- Added migration `20261223110000_order_dispatch_outbox_unique` for one logical `dispatch_requested` event per order. Applied all migrations to a new `tomato_live_test` database; development data was not reset. Tests select that database through `TEST_DATABASE_URL` and reject a matching development database path.
- The order suite passed 24 PostgreSQL integration tests, including 20 simultaneous identical create requests producing exactly one order/idempotency record, concurrent conflicting transitions, and forced transaction/outbox failures that roll back cleanly. On 2026-12-23, final `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 6 suites and 49 tests against the isolated PostgreSQL test database and local Redis. The additive outbox migration was also applied to the development database without a reset.

## Progress: authentication and evaluation actors completed 2026-12-23

- Added bcrypt password hashes through migration `20261223090000_auth_password`, customer registration and login, HS256 JWT generation/verification, typed request context, current-user verification, role and ownership middleware, and consistent auth errors. Public registration is customer-only.
- Added `EVAL_MODE`-gated `POST /api/eval/actors`, bulk PostgreSQL actor/profile creation, Redis GEO and heartbeat initialization, exact actor response shapes, and rollback/cleanup for partial failures. Rider and restaurant tokens carry profile IDs as actor IDs; customer actor IDs equal user IDs.
- Added Swagger Bearer security and authentication/evaluation paths. Phase 4 in the user's requested naming corresponds to the auth/actors portion of the broader Phase 1 plan here; orders, payments, and dispatch remain pending.
- Local PostgreSQL and Redis integration tests passed, including 100 riders and 300 customers. On 2026-12-23, `npm run build` passed, `npm run typecheck` passed, `npm run lint` passed, and `npm test` passed 5 suites/25 tests after the auth implementation. The auth migration applied successfully to local PostgreSQL.

## Scope and priority

The mandatory goal is a deployable API and separate asynchronous worker satisfying M1–M7. G1 and G2 follow once mandatory behavior is verified. Batching, surge assignment, and rate limiting are separate bonus work. The repository initially contained only planning documents and `PROBLEM_STATEMENT.md`.

## Progress: database schema and Prisma models completed 2026-12-23

- Added the 12 requested domain models and four enums in `prisma/schema.prisma`, retaining the foundation `ServiceMetadata` table. UUID primary keys, relations, minor-unit BIGINT money, coordinates, timestamps, status history, and outbox fields are in place.
- Created and applied migration `20261223074123_domain_schema` without a database reset. Custom SQL adds range/value checks, partial unique indexes, and capacity/offer/assignment triggers. `prisma migrate status` reports the database schema up to date. The PostgreSQL catalog confirms 14 tables including the Prisma migrations table, the four key indexes, and the capacity triggers.
- Generated Prisma Client. Database integration tests run against local PostgreSQL and roll back their fixtures; they cover reservation-to-assignment accounting, capacity rejection, one pending offer, one assignment, webhook/idempotency uniqueness, late acceptance, payment uniqueness, item/coordinate checks, history, and outbox storage. Final `npm run build`, `npm run typecheck`, and `npm run lint` passed; `npm test` passed 3 suites and 17 tests.
- The Phase 1 foundation was verified before the schema changes: build and typecheck passed, 7 tests passed, and Docker PostgreSQL/Redis were healthy. No business API endpoints, authentication, payment processing, or dispatch logic were added in this phase.
- Future service code must use the documented order → rider → offer/assignment lock order and move a pending offer to ACCEPTED before inserting its assignment in the same transaction. Database constraints protect final invariants, while authorization and state transitions remain application responsibilities.

## Progress: backend foundation completed 2026-12-23

The user requested the foundation portion of Phase 0, calling it "Phase 1: Backend Foundation." This does **not** include the actors/orders/payments work called Phase 1 below.

- Initialized npm in the repository root with a locked dependency tree. Added strict TypeScript, Express, Zod environment validation, Pino logging and redaction, common error handling, Swagger UI at `/docs`, and GET `/health` with PostgreSQL/Redis readiness checks.
- Added Prisma schema and applied the `foundation` migration. `service_metadata` is a foundation-only table; domain tables are intentionally pending.
- Added ioredis and a separate BullMQ worker. The only worker job is `system.ping`; no dispatch or business route was implemented.
- Added Docker Compose for PostgreSQL/Redis, `.env.example`, `.gitignore`, ESLint, Prettier, Jest/Supertest, and run instructions in README.
- Local Compose services started and reported healthy. Prisma migration applied and client generated. `npm run typecheck`, `npm run build`, and `npm run lint` passed. `npm test` passed: 2 suites, 7 tests. Live GET `/health` returned HTTP 200 with both services up; `/docs` returned HTTP 200. The separate worker started and processed one `system.ping` job returning `{ "ok": true }`. Health probes now time out after two seconds.
- Initial Supertest runs inside the sandbox could not open a local socket; the final test run succeeded outside the sandbox. The live API and worker smoke-test processes were stopped afterward; PostgreSQL and Redis containers remain running.
- `npm audit --omit=dev --audit-level=high` still reports four high advisories via Prisma CLI's `@prisma/config` dependencies (`deepmerge-ts` and `effect`). The suggested automatic fix upgrades Prisma to a breaking major release, so that upgrade is deferred for separate compatibility work. Zod and BullMQ were updated to patched stable versions.
- Planned evaluation routes, role middleware, and domain migrations remain for subsequent phases. `/docs` currently lists only the implemented health route, keeping documentation aligned with actual behavior.

## Phase 0 — contract and foundation

1. Record exact evaluation endpoints and fixtures in OpenAPI and contract tests before implementation. Keep the exact snake_case eval and offer fields.
2. Scaffold strict TypeScript, Express, Prisma, Jest/Supertest, Docker Compose, and separate API/worker entry points. Add `.env.example`, README, health checks, and structured logging with secret redaction.
3. Define shared Zod schemas, a consistent error envelope, JWT role middleware, ownership checks, and database migrations. Verify PostgreSQL and Redis connectivity in containers.

**Exit:** API and worker start independently; migrations apply; `/docs` exposes the required surface; test commands run.

## Phase 1 — actors, orders, and payments

1. Implement customer, restaurant, rider, and admin identities, JWTs, and the flag-gated `POST /api/eval/actors` fixture route.
2. Implement `POST /api/orders` with scoped idempotency key, canonical payload hash, transaction, and response replay; `GET /api/orders/:id` with ownership; order state machine and authorized status updates.
3. Implement signed raw-body payment webhook, bounded timestamp skew, unique event ID, and payment record. Payment success gates a separate restaurant-authorized PLACED → ACCEPTED transition, per the later Phase 6 user decision. Preserve webhook replay safety.

**Exit:** state, idempotency, auth, and payment tests pass, including forgery and concurrent duplicates.

## Phase 2 — locations and dispatch

1. Write latest rider location and heartbeat to Redis GEO with a last-seen timestamp; represent offline after 60 seconds. Keep status/capacity authority in PostgreSQL.
2. On READY transition, atomically write a dispatch outbox record. A publisher enqueues BullMQ jobs; reconcile unsent rows after failure.
3. Worker searches nearby fresh riders, applies capacity and candidate rules, creates one 30-second offer, and schedules an expiry job. Persist offer state and expiry in PostgreSQL.
4. Acceptance transaction locks the order and rider in a consistent order, checks offer validity and remaining capacity, assigns exactly once, consumes the offer, and emits an event through the outbox. Expiry transaction invalidates an unaccepted offer and triggers the next candidate.
5. Make all jobs replayable; add a repair scan for READY orders without a live offer or assignment. Test parallel workers and accept/expire races.

**Exit:** 100-rider/300-order load run shows zero double assignments and zero capacity breaches; late accepts fail; nearest eligible rider is offered within the configured radius.

## Phase 3 — tracking and AI support

1. Implement authorized `GET /api/orders/:id/track` SSE with initial snapshot, status/location/ETA events, heartbeat, and reconnect with a fresh authoritative snapshot. Redis Pub/Sub provides ephemeral fanout; PostgreSQL/outbox store durable status changes. The later Phase 9 request explicitly rules out invented event IDs and replay guarantees.
2. Calculate ETA from current route distance, configurable speed assumptions, and update on rider pings or status changes. Clearly expose unavailable ETA when rider data is stale.
3. Implement `POST /api/support/ask` using OpenAI SDK tool calling. Restrict tools to authorized order reads and delay classification inputs. Construct answers from tool outputs, with no invented state; add deterministic fallback and delayed-order classification for ops.

**Exit:** SSE stream and authorization tests pass; AI mocked-tool tests show grounded status and delay answers.

## Phase 4 — release hardening and optional work

1. Run full tests, schema validation, integration tests with containerized PostgreSQL/Redis, dispatch race/load tests, and a documented manual walkthrough.
2. Add G1 race tests if not already complete and G2 simulator script for 200 orders and 100 moving riders. Observe queue latency, offer expiry, offline riders, and SSE delivery.
3. Add bonuses only after mandatory gates: two-order batching with route constraints, surge scoring, then rate limiting. Re-run invariant tests after each.
4. Verify public GitHub repository creation date against brief unlock date, deployment env flag and webhook test secret, docs, and deployment health. Do not commit, push, or deploy without approval.

## Decisions to confirm before implementation

- The brief does not define order creation payload, status request payload, cancellation rules, assignment exposure, support request payload, or ETA units. Specify these in OpenAPI while preserving every exact evaluation contract. Proposed rules are in `ARCHITECTURE.md`.
- The brief requires a public repository created after unlock. The local remote exists, but public visibility and creation date have not been verified.

## Local environment checked 2026-12-23

- Node.js v24.15.0, npm 11.12.1, TypeScript compiler available, Git 2.53.0.
- Docker 28.5.2 and Compose 2.40.3 installed; daemon responds when accessed outside the sandbox.
- Redis server binary 8.0.6 installed; the Docker Compose Redis 7 container is now healthy on `127.0.0.1:6379`.
- `psql`/`pg_isready` have no host PostgreSQL client version/default cluster; PostgreSQL 16 is healthy in Docker Compose and available through `docker compose exec postgres psql`.
- npm dependencies, foundation code, and tests were installed in the repository root during the foundation phase.

## Phase 12 — rate limiting

- Added a Redis Lua atomic fixed-window limiter with expiring per-identity keys, IP buckets for login/register, actor buckets for protected APIs, and a stricter support bucket.
- Exempted documented high-volume evaluator, GPS, offer-polling, webhook, and SSE routes. Configured trusted proxy hop count and safe Redis failure behavior.
- Verification: build, typecheck, lint, 7 focused rate-limit tests, and 11 evaluator contract tests passed. The isolated 300-order/100-rider EVALUATOR simulation passed in 15.8 seconds: 300 delivered, 0 HTTP 429, 0 failed requests, 0 double assignments, and 0 capacity violations. API latency p50/p95/p99 was 37.55/99.59/131.04 ms. See `reports/phase12/simulation-evaluator.json` for full measurements.
