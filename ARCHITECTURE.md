# Proposed architecture and database design

## Demonstration frontend boundary

The optional Vite frontend uses existing authenticated APIs only. Its session tokens stay in browser memory; SSE uses authenticated fetch. It has no global order or rider list, so dashboard totals are explicitly scoped to authorized order IDs opened in the current tab. Browser origins are checked against the API's `CORS_ORIGINS` allowlist; no payment signing or provider secrets are sent to the frontend. See `frontend/README.md`.

## Phase 14 Railway process layout

One repository and build produce two persistent Railway services: `api` runs `npm start` and exposes HTTP/SSE, while `worker` runs `npm run start:worker` without a public port. Both use the same private PostgreSQL and Redis reference URLs. The API's single `npm run db:deploy` pre-deploy command applies migrations before the new API starts; manual release order updates the API before the worker because independently triggered GitHub deployments have no cross-service ordering guarantee. Node 24/npm 11 are declared in `package.json`. The API binds `0.0.0.0:$PORT`; Redis clients permit IPv4/IPv6 private-host lookup. SSE uses flushed headers, no-transform/no-buffering hints, and periodic heartbeats. See [deployment steps](docs/DEPLOYMENT.md).

## Phase 11 verification architecture implemented 2026-12-25

Jest keeps the established module-local suites. `src/test/evaluator-contract.e2e.test.ts` adds one complete public HTTP lifecycle with real PostgreSQL, Redis, BullMQ, outbox publication, SSE, ETA, and a mocked external AI provider. It then reconstructs the API application and verifies committed order state survives. `src/test/invariants.ts` reads a repeatable-read PostgreSQL snapshot and checks assignment and pending-offer uniqueness, capacity limits and counter agreement, terminal offers, payment gating and duplicate success, legal status history, and referenced rows. The full simulator uses public HTTP APIs for all lifecycle writes; it uses a separate read-only Prisma connection for timing and invariant audits. The dispatch worker remains a separate process in load runs.

`src/test/setup.ts` refuses a test PostgreSQL database path equal to development, requires a local database named for testing, rejects production mode and nonlocal services, and uses Redis database 1 by default, distinct from development Redis database 0. Simulations refuse a nonlocal, development, or Redis-0 target. Each reported profile ran on its own migrated local PostgreSQL database and Redis database 2–8, avoiding stale rider heartbeat and queue interference. The simulator uses bounded HTTP retries and concurrency, a deterministic seed for its own movement and selection, a 5-second GPS interval, and monotonic elapsed timers. The evaluation actor API itself randomizes initial coordinates. JSON and Markdown reports include actual timings, errors, unfinished orders, queue backlog, and an invariant audit; no credentials or actor tokens are written.

The 200-order STANDARD profile delivered 200 orders in 12.00 seconds and the 300-order EVALUATOR profile delivered 300 in 12.01 seconds, both with zero audited double assignments and capacity violations. The evaluator window was 120 seconds. The first STANDARD attempt exposed a test-audit scope bug: valid riders from a prior run were marked orphaned. The audit now verifies PostgreSQL existence and uses global counter totals, and each benchmark uses fresh services. A measured excess of offer polls led to a simulator-only change from two polls to one poll per rider per second. No dispatch safety constraint or production timeout was changed. Additional RECOVERY, EXPIRATION, and OFFLINE profiles passed with the production 30-second offer and 60-second heartbeat values. Full measured results are in `reports/simulation-summary.md`.

Performance review: the evaluator run made 3,502 HTTP requests in 12.01 seconds, with API latency p95 80.82 ms and p99 110.99 ms. The existing schema indexes cover order status, offer expiry, rider offers, assignments, and unpublished outbox scans; no new index was justified by these measurements. The worker's bounded concurrency, recovery scans, and test queue prefixes were retained. The queue reported 322 delayed jobs at evaluator completion, mostly scheduled expiration checks for already accepted offers; no waiting, active, or failed jobs remained. The current GEO candidate query reads all riders inside the configured radius before filtering, so city-scale candidate memory usage and production database query counts remain unmeasured. The single-host tests observed no deadlock, SSE leak, or connection leak, but they do not prove multi-host behavior. No production dispatch transaction or database constraint was relaxed for the benchmark.

## Phase 10 AI support and delay classification implemented 2026-12-25

`POST /api/support/ask` accepts `{ "order_id": "<UUID>", "question": "Where is my order?" }` (3–1000 characters) and returns `{order_id,status,answer,mode,fallback_reason,delay,eta,location}`. The endpoint uses the existing JWT middleware and order read permissions: customer owner, owning restaurant, assigned rider, or admin. It authorizes the order before contacting OpenAI. Every tool invocation repeats the authorization and accepts only the same UUID. The independent `GET /api/support/orders/:orderId/delay` permits admins and the owning restaurant; it returns a current classification without storing a row. The challenge specifies neither a support response shape nor an operations endpoint, so these are documented additions that do not alter evaluator contracts.

The official OpenAI Node SDK uses Chat Completions function tools on the configurable `OPENAI_MODEL` (`gpt-4o-mini` default). The allowlist is `get_order_status`, `get_rider_location`, `get_order_eta`, and `classify_delay_reason`. Each tool requires a strict `{order_id}` object; Zod validates arguments, the server checks the authorized UUID, and tool IDs are returned in matching tool messages. Up to `AI_MAX_TOOL_ITERATIONS` model calls are made (default 5), with at most eight calls per response. The SDK request timeout is `AI_REQUEST_TIMEOUT_MS` (default 15000), maximum completion tokens is `AI_MAX_OUTPUT_TOKENS` (default 500), and SDK automatic retries are disabled. The model selects tools and receives their structured results. The final customer text is assembled by the server from a fresh authorized read and existing tracking/ETA and classification services; model prose cannot override status or other facts. The provider interface allows deterministic test responses.

`get_order_status` returns status, payment, restaurant acceptance, assignment, timestamps, and status history from PostgreSQL. `get_rider_location` uses the existing Redis heartbeat and GEO read, returning `UNASSIGNED`, `FRESH`, `STALE`, or `UNAVAILABLE` with no fabricated coordinates. `get_order_eta` reuses the Phase 9 tracking snapshot and ETA calculation, including null when unavailable. Redis failures yield unavailable location/ETA; they do not break order reads. Tool outputs omit personal profiles and credentials. Customer text and any tool free text are treated as untrusted.

The classifier uses status transition age and thresholds. PLACED with an unpaid payment past `DELAY_PAYMENT_SECONDS` is `PAYMENT_PENDING`; paid PLACED past `DELAY_ACCEPTANCE_SECONDS` is `RESTAURANT_ACCEPTANCE_DELAY`; ACCEPTED past `DELAY_PREPARATION_SECONDS` is an inferred `RESTAURANT_PREPARATION_DELAY`. READY without assignment past `DELAY_ASSIGNMENT_SECONDS` is inferred `RIDER_ASSIGNMENT_DELAY`, or inferred `NO_AVAILABLE_RIDER` if prior offers expired and no pending offer exists. READY with an assignment past `DELAY_PICKUP_SECONDS` is `RIDER_OFFLINE` if the heartbeat is absent or inferred `PICKUP_DELAY` if online. PICKED_UP past `DELAY_DELIVERY_SECONDS` is inferred `DELIVERY_DELAY`. Below thresholds is `NO_DELAY`; delivered is `NO_DELAY`; cancelled or insufficient evidence is `UNKNOWN`. Each result includes evidence, elapsed seconds, threshold, inference flag, and classification time. These categories indicate operational stage delays, not verified kitchen faults or traffic conditions. No migration is needed because classifications are computed on demand.

Missing API key, provider failure, rate limit, timeout, malformed or unauthorized model tool call, tool-free model reply, and loop limit produce a deterministic `mode=fallback` answer with `fallback_reason`. The response does not claim AI success. OpenAI receives only the question, order UUID, and authorized tool results. API keys and raw prompts are not logged. The support dependency does not participate in order, payment, or dispatch writes.

```mermaid
sequenceDiagram
  participant Customer
  participant API as Support API
  participant PG as PostgreSQL
  participant AI as OpenAI SDK
  participant Redis
  Customer->>API: POST /api/support/ask with JWT
  API->>PG: Authenticate and authorize order
  API->>AI: Question and allowlisted tools
  AI-->>API: Tool calls with IDs and arguments
  API->>PG: Reauthorize and read order/history/offers
  API->>Redis: Read rider heartbeat and GEO when needed
  API-->>AI: Structured results with matching call IDs
  AI-->>API: Final completion
  API->>PG: Fresh authorized status read
  API-->>Customer: Server-grounded answer and mode
```

## Real-time order tracking implemented 2026-12-25

`GET /api/orders/:id/track` authenticates a Bearer JWT and applies the same order read ownership rule as `GET /api/orders/:id` before sending SSE headers. The first event is `order.snapshot`, read from PostgreSQL plus the rider's current Redis heartbeat and GEO position. Snapshots contain only the order's status, payment state, coordinates, assignment, freshness, ETA, and timestamps. No rider location is presented when the heartbeat has expired. The stream emits status, assignment, location, online, ETA, cancellation, and delivery events from differences between authoritative snapshots. Delivered and cancelled streams emit a final snapshot and close. A heartbeat comment and periodic refresh each default to 15 seconds; the JWT expiry closes longer-lived streams.

The API process uses one dedicated ioredis subscriber, shared across all SSE clients, with reference-counted order and assigned-rider channels. Rider subscriptions follow assignment changes. `tomato:order:{orderId}:events` is published by the worker's outbox publisher after a committed status or assignment change; `tomato:rider:{riderId}:location` is published by the rider location Lua update after storage succeeds. Pub/Sub can lose events. On connect, the API reads a snapshot, subscribes, then reads again to close the setup race. On subscriber reconnect it restores subscriptions and sends a fresh snapshot; a periodic authoritative refresh also repairs current state after missed messages. There are no durable SSE event IDs and no historical replay guarantee. Client writes stop when the response backpressures; a drain requests a new snapshot, and a client blocked for 30 seconds is closed. The API closes streams and the subscriber on graceful shutdown.

Haversine distance uses radius 6371 km and clamps floating-point inputs before `asin`. Before pickup, ETA is rider-to-restaurant plus restaurant-to-delivery road-adjusted travel and a pickup buffer. After pickup, it is rider-to-delivery travel. Defaults are 20 km/h, multiplier 1.3, and 120 seconds pickup; configuration is validated. ETA is marked as an estimate. Missing or offline GPS and cancelled orders return unavailable ETA; delivered orders return zero. The calculation does not use live traffic or road routing.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant PG as PostgreSQL
  participant Redis
  participant Worker
  Client->>API: GET /api/orders/:id/track with Bearer JWT
  API->>PG: Authenticate and authorize order
  API->>Redis: Read rider heartbeat and GEO
  API-->>Client: order.snapshot SSE
  API->>Redis: Subscribe to order and assigned rider
  API->>PG: Refresh snapshot after subscribing
  Worker->>PG: Commit order or assignment change
  Worker->>Redis: Publish committed order event
  Redis-->>API: Order or rider location notification
  API->>PG: Read current order state
  API->>Redis: Read current rider presence
  API-->>Client: Status, assignment, location, ETA SSE
  API-->>Client: Heartbeat comments and periodic snapshots
```

## Asynchronous dispatch implemented 2026-12-24

READY writes `dispatch_requested` to PostgreSQL outbox inside the order status transaction. The separate worker process polls up to 50 unpublished rows with `FOR UPDATE SKIP LOCKED` inside a transaction. It adds a BullMQ `dispatch.order` job with deterministic ID `outbox_<event UUID>` and marks the row published only after queue insertion. Failed publication increments `attempts` and retries with exponential backoff capped at 30 seconds. Two publishers cannot claim the same row at once. A crash after queue insertion but before the database commit can enqueue a duplicate; the dispatch consumer always rereads order, offer, assignment, and rider state under PostgreSQL locks. Other outbox types (`order_status_changed`, `assignment_created`) publish to `tomato:order:{id}:events` for authorized tracking. Pub/Sub delivery is ephemeral; status history and assignments remain durable in PostgreSQL. Unknown outbox event types are logged and remain unpublished for investigation.

The BullMQ queue is `tomato-dispatch` with jobs `dispatch.order` and `offer.expire`, five attempts, exponential retry backoff, and configurable worker concurrency. Job IDs use underscores because BullMQ disallows colons in custom IDs. The worker searches Redis GEO within `DISPATCH_RADIUS_KM` (default 5), filters fresh heartbeats and PostgreSQL capacity, and tries nearest candidates in distance order. `DispatchOffer.round` records which riders were already offered in the current round; exhaustion increments `Order.dispatchRound` and stores `dispatchNextAttemptAt`. A delayed retry uses exponential backoff from `DISPATCH_RETRY_DELAY_MS`, capped at 30 seconds. A rider who becomes available later can therefore be reconsidered in a new round. Redis results are advisory: the worker locks and rechecks PostgreSQL before inserting an offer.

All competing flows use **order row → rider row(s) sorted by UUID → offer/assignment rows**. Offer insertion under those locks triggers one reserved slot. Acceptance locks the same rows, uses database time to reject a late offer, changes PENDING to ACCEPTED (trigger releases reservation), then inserts the unique assignment (trigger consumes assigned capacity), all in one transaction. The database checks `reservedCapacity + assignedCapacity <= capacity` and rejects negative counters. Expiry uses database `expiresAt`, changes PENDING to EXPIRED once, and requests the next candidate. Cancellation and delivery already use the same lock order and release counters through the triggers. Serialization failures and deadlocks receive two bounded retries. No HTTP handler creates an offer or assignment; the acceptance endpoint is the rider's explicit action.

Recovery runs every `DISPATCH_RECOVERY_INTERVAL_MS` (default 5000). Bounded indexed scans expire overdue offers, reissue delayed expiration jobs, enqueue READY orders without an assignment or valid offer, and revisit retry-due orders. The outbox poll revisits due unpublished events every `OUTBOX_POLL_INTERVAL_MS` (default 1000). A rotating 100-rider audit compares stored capacity counters with active offers and assignments and logs violations without silently changing counters. Recovery and dispatch jobs are safe to replay after crashes; PostgreSQL constraints remain the final guard. Expiration jobs may be duplicated, but their transaction is idempotent.

```mermaid
sequenceDiagram
  participant API
  participant PG as PostgreSQL
  participant Pub as Outbox publisher
  participant Q as BullMQ
  participant W as Dispatch worker
  participant Rider
  API->>PG: READY + dispatch_requested (one transaction)
  Pub->>PG: Lock unpublished outbox row
  Pub->>Q: Add dispatch.order with deterministic ID
  Pub->>PG: Mark event published
  Q->>W: Deliver dispatch.order
  W->>PG: Lock order, rider; create PENDING offer
  W->>Q: Schedule offer.expire
  Rider->>API: POST offer acceptance
  API->>PG: Lock order, rider, offer; accept + assign
  Q-->>W: Expiration if still pending
  W->>PG: Expire offer; release reserved slot
  W->>Q: Request next dispatch attempt
```

## Rider location service implemented 2026-12-24

`POST /api/riders/:id/location` requires a current RIDER JWT whose actor ID matches the path UUID. The strict JSON body is `{lat,lng}`; latitude is bounded to Redis GEO's Mercator range ±85.05112878 and longitude to ±180. A successful request returns `{riderId,timestamp}` with an ISO timestamp. Redis keeps only the latest position, not a PostgreSQL GPS history. Invalid role, ownership, rider existence, and coordinates use the common error envelope. The rider profile's `available` flag affects candidate search, but a temporarily offline rider is not deleted or unassigned.

The shared `RiderLocationService` writes `tomato:riders:geo` with `GEOADD` (longitude first), `tomato:rider:{id}:heartbeat` with a configurable `RIDER_OFFLINE_SECONDS` TTL (default 60), and sorted set `tomato:riders:last-seen` using Redis server milliseconds. One Lua script serializes these writes and publishes `rider.location.updated` on `tomato:rider:{id}:location` after storage succeeds. Pub/Sub is ephemeral; subscribers can miss messages and must read the current authorized snapshot on connect or reconnect. SSE authenticates and authorizes the order before subscribing and uses a dedicated Redis subscriber connection. The timestamp in the event is generated by the API server immediately before the atomic Redis write; the heartbeat and response timestamp use Redis server time.

`findNearbyRiders(lat,lng,radiusKm,limit)` uses `GEOSEARCH ... FROMLONLAT ... BYRADIUS ... km ASC WITHDIST WITHCOORD`. It reads all geographic candidates within the configured `DISPATCH_RADIUS_KM` (default 5) before applying the result limit, so unavailable nearer riders cannot hide eligible farther riders. A bulk `MGET` filters expired heartbeats; one PostgreSQL `findMany` filters missing or unavailable profiles and computes `capacity - reservedCapacity - assignedCapacity`. Results are distance ordered and advisory. The future dispatch worker must lock PostgreSQL rows and recheck capacity before an offer or assignment.

The API runs a 30-second bounded cleanup sweep. It reads up to 100 old IDs from `tomato:riders:last-seen`, then a Lua script checks the stored score and absence of a heartbeat before removing each GEO member and index entry. Lua serializes cleanup with a concurrent location write across instances. Search checks heartbeat even if cleanup is late. The API Redis client fails requests promptly when disconnected; the BullMQ worker retains its retrying connection behavior. Evaluation actor creation uses the same location service in batches of 100 inside its existing PostgreSQL fixture transaction; a Redis error rolls back actor rows and cleans written Redis keys. This is compensating cleanup across two stores, not a distributed transaction. If Redis stays unavailable during compensation, orphaned GEO members remain harmless after heartbeat expiry and are eventually removed by cleanup.

## Signed payment webhook implemented 2026-12-24

`POST /api/payments/webhook` receives exactly `{id,type:"payment.succeeded",data:{order_id,amount}}` and `X-Signature: t=<Unix seconds>,v1=<hex HMAC>`. The payment route's 64 KiB raw parser runs before the global JSON parser. It verifies HMAC-SHA256 over the original bytes prefixed by `<t>.`, checks the hex digest with `timingSafeEqual`, and rejects timestamps outside `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` (default 300). Only then does it decode UTF-8 and parse JSON. Unsupported event types return 400. No JWT is required or accepted as a substitute for the signature. The evaluator deployment must set `PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test` through environment configuration.

The webhook amount and order `totalMinor` use the same integer minor units. The service hashes the validated event fields for replay comparison; whitespace differences in separately signed JSON do not change event identity. It checks the global event ID before and after acquiring the order row lock, then locks the order's payment rows. The transaction verifies amount/state, updates one PENDING payment to SUCCEEDED with `succeededAt`, and inserts the WebhookEvent with its fingerprint, payment ID, and processing timestamp. The unique event ID and one-successful-payment-per-order indexes protect concurrent requests; same-ID replays return `{received:true}`, conflicting reuse returns 409, and a different event ID for an already-paid order is recorded without a second payment update. A cancelled or otherwise terminal unpaid order stores an unprocessed event (`processedAt` null) for reconciliation and remains unpaid. A payment/cancellation race serializes on the order row. If payment wins first, a subsequent customer cancellation may leave a paid cancelled order needing future refund reconciliation.

The webhook does not change order status. A paid PLACED order still requires its owning restaurant to request ACCEPTED. This explicit Phase 6 user requirement supersedes the earlier plan text proposing a payment-driven automatic transition. The simulator command is `npm run payment:simulate -- --order-id <UUID> --amount <minor units> [--event-id <ID>] [--base-url <URL>]`; it reads the secret from the environment.

## Order management implemented 2026-12-23

`POST /api/orders` accepts `{restaurant_id, items: [{name, quantity, unit_price}], delivery_lat, delivery_lng}` and an `Idempotency-Key` header. `unit_price` and returned `total` are integer minor units because the brief does not specify a currency conversion. The server multiplies price by quantity, bounds the resulting total to JavaScript's safe integer range, and rejects a client-supplied total. The order, items, PENDING payment, initial history, and idempotency response commit together. A transaction-scoped advisory lock on `(customer UUID, key)` serializes identical requests; the unique `(customerId,key)` index is the final guard. The fingerprint hashes the Zod-normalized request fields in a stable field order. Replays return the stored original 201 body, including its original status.

`GET /api/orders/:id` permits the customer, owning restaurant, assigned rider, or admin. The serialized response contains `id`, `status`, `total`, payment status, items, restaurant, assignment, delivery coordinates, and timestamps. `POST /api/orders/:id/status` accepts `{status}`. The brief states the main chain but does not specify cancellation permissions, so this phase adopts the existing proposed rule: customer may cancel PLACED or ACCEPTED; owning restaurant or admin may cancel PLACED, ACCEPTED, or READY; riders cannot cancel. Only the owning restaurant may move PLACED to ACCEPTED after a matching SUCCEEDED payment exists and ACCEPTED to READY. Only the assigned rider may move READY to PICKED_UP and PICKED_UP to DELIVERED. Identical authorized repeats return the current state without duplicate history or outbox records. The status transaction locks the order row first; cancellation and delivery lock affected rider rows in UUID order, then offer/assignment rows, before releasing capacity. READY writes one `dispatch_requested` outbox row in the same transaction, protected by a partial unique index. This phase leaves the row unpublished for a future worker. Cancellation and delivery release active assignments and pending offers through the existing capacity triggers. Paid cancellation still requires future refund reconciliation.

Order integration tests use a separate PostgreSQL database selected by `TEST_DATABASE_URL`; Jest refuses to run when it points at the same database path as `DATABASE_URL`. The test database receives ordinary migrations and fixture cleanup. Development and production databases are not reset.

## Authentication and evaluation actors implemented 2026-12-23

`POST /api/auth/register` accepts only customer email and password; the server assigns the CUSTOMER role and stores a bcrypt hash. `POST /api/auth/login` returns a signed HS256 JWT and public actor details. `GET /api/auth/me` verifies the token. Admins, restaurants, and riders require trusted provisioning; the evaluation hook creates token-only rider and restaurant identities with no password. JWTs contain the user UUID as `sub`, role, and the resource-facing `actorId` (Rider/Restaurant UUID or customer User UUID). Middleware checks signature, algorithm, issuer, audience, expiry, current user role, and linked actor ID against PostgreSQL on every protected request. `authorizeRoles` and `requireOwnership` are reusable for later routes.

`POST /api/eval/actors` is available only when `EVAL_MODE=true`; otherwise it returns 404. It is intentionally unauthenticated in evaluation mode. A single PostgreSQL transaction bulk-inserts users, riders, and restaurants. Rider GEO positions and 60-second heartbeat keys are written through a reusable Redis utility before commit; failure rolls back the transaction and attempts Redis cleanup. Restaurant coordinates are randomized within roughly 0.005 degrees of the supplied point and clamped to valid bounds. Synthetic `.invalid` emails contain no personal data. Customer IDs are User UUIDs; rider and restaurant IDs are their respective profile UUIDs. Tokens are issued after successful completion. Evaluation mode should be enabled only in the evaluator deployment.

## Runtime

One codebase produces two processes: an Express API and a BullMQ dispatch worker. PostgreSQL is authoritative. Redis holds GEO locations, heartbeat data, BullMQ queues, and Pub/Sub for live fanout. The API serves SSE. OpenAI SDK is used only by the support module. `/docs` serves the OpenAPI contract.

```mermaid
flowchart LR
  Client --> API[Express API and SSE]
  Provider[Payment provider] --> API
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis GEO and Pub/Sub)]
  Outbox[Outbox publisher] --> PG
  Outbox --> Queue[BullMQ]
  Queue --> Worker[Dispatch worker]
  Worker --> PG
  Worker --> Redis
  API --> OpenAI[OpenAI SDK]
```

An API transaction that changes an order to READY inserts a `dispatch_requested` outbox row. A publisher enqueues BullMQ after commit and marks the row sent. A periodic reconciliation scan retries unsent rows. Queue jobs carry IDs, not mutable order snapshots. Jobs and event publication are idempotent because BullMQ is at-least-once and a worker can crash between database commit and acknowledgment.

## Required HTTP contract

| Method and path | Contract and authority |
| --- | --- |
| `POST /api/orders` | Requires `Idempotency-Key`; customer JWT; returns order JSON with at least `id`, `status`, `total`. |
| `POST /api/orders/:id/status` | Restaurant/rider/admin according to transition; validated status body. |
| `POST /api/riders/:id/location` | Rider JWT for same rider; updates latest location and heartbeat. |
| `POST /api/riders/:id/offers/:offerId/accept` | Same rider JWT; atomic acceptance. |
| `GET /api/orders/:id` | Authorized owner, restaurant, assigned rider, or admin; includes `id`, `status`, `total`. |
| `GET /api/orders/:id/track` | Customer/authorized actor SSE. |
| `GET /api/riders/:id/offers` | Same rider JWT; exact `{ "offers": [{ "offer_id", "order_id" }] }` shape. |
| `POST /api/eval/actors` | Flag-gated; exact request `{ "riders": n, "restaurants": n, "customers": n, "near": { "lat", "lng" }, "rider_capacity": 2 }`; exact top-level arrays and actor `{id,token,capacity}` / `{id,token}` fields. Seed actors near the supplied point so evaluation dispatch can find them. |
| `POST /api/payments/webhook` | Exact event body and `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Deployment test secret: `whsec_aiopen_r2_test`. |
| `POST /api/support/ask` | Authenticated, order-scoped support; tool-grounded answer and delay classification. |
| `GET /docs` | OpenAPI documentation. |

The brief leaves several request and response details open. Proposed API additions: create order with `restaurant_id`, `items`, `delivery_lat`, `delivery_lng`; status body `{ "status": "..." }`; support body `{ "order_id", "question" }`. Document these before implementation and avoid changing the listed evaluation shapes. Use one error envelope `{ "error": { "code", "message", "details" } }` with stable HTTP status codes.

## Order and payment state

Persist `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Payment success is the only ordinary path from PLACED to ACCEPTED. Restaurant owns READY, assigned rider owns PICKED_UP and DELIVERED. Proposed cancellation: customer may cancel PLACED or ACCEPTED; restaurant/admin may cancel before PICKED_UP; rider cannot cancel an order directly. CANCELLED and DELIVERED are terminal. A refund obligation, if needed, is recorded separately; it must not silently reverse a paid order. Compare the persisted state inside a transaction for every transition, and insert a status event and outbox notification in the same transaction.

The payment route parses the raw body, verifies HMAC with a timing-safe comparison and bounded timestamp window, then validates JSON. Store `(provider, event_id)` uniquely. Replay of the same event must return success without repeating the transition; conflicting event data for an existing ID is rejected. `payment.succeeded` must match the order ID and amount exactly and is recorded once. If it arrives after cancellation, retain the payment event for audit and flag reconciliation rather than accepting the cancelled order. Payment amount uses integer minor units, never floating point.

Order creation idempotency uses `(customer_id, idempotency_key)` unique plus a canonical request hash and stored response metadata. A concurrent identical retry returns the original order. Reuse with a different payload returns conflict. The key and order are inserted in one transaction. A missing key is rejected.

## Dispatch algorithm and invariants

Redis GEO stores the newest position under a city key; rider last-seen is stored with it. Candidate search uses a configured radius and distance ordering. The worker ignores pings older than 60 seconds, unavailable riders, riders already attempted for the order, and riders at capacity. Freshness and distance are rechecked before an offer where possible. Redis may return stale candidates; PostgreSQL decides assignment.

The worker locks the order row before creating an offer. Only READY, unassigned orders without a live offer proceed. It first expires any elapsed PENDING offer under that lock, so a delayed expiry job cannot block a replacement. Persist one PENDING offer with `expires_at = database_now + 30 seconds` and an attempt number; enqueue expiration by offer ID. A partial unique index allows one PENDING offer per order. The worker may move to the next candidate on expiry, explicit rejection, or offline detection. If no candidate remains, schedule a bounded retry with backoff and re-search, allowing riders who later become available.

Offer acceptance is a transaction with a deterministic lock order: order row, then rider row, then offer row. It checks the authenticated rider ID, PENDING state, server/database time before `expiresAt`, READY order, no assignment, and rider availability. It changes the offer to ACCEPTED first, releasing its reserved slot through a trigger, then inserts the assignment, adding an assigned slot through a trigger. Both writes and the outbox event commit together. A unique assignment per order and `reservedCapacity + assignedCapacity <= capacity` prevent double assignment and overbooking. On DELIVERED or applicable cancellation, set `releasedAt` once; its trigger decrements assigned capacity. A timeout worker uses the same locking order and only expires PENDING offers. A database trigger also refuses acceptance after `expiresAt`, even if a timeout job is late.

The basic algorithm offers one order at a time to one rider. A rider may have several active assignments up to capacity. Route batching and surge scoring are bonuses and require separate routing and fairness rules.

## Tracking and ETA

The location API validates coordinates and timestamp, authenticates the rider, and updates Redis GEO/last-seen. At five-second pings and 100 riders, Redis stores only latest positions rather than every ping in PostgreSQL. A background sweep and read-time freshness check treat riders silent for 60 seconds as offline. Location updates for assigned riders trigger tracking refreshes. An SSE subscriber receives an authorized snapshot immediately, then status, location, and ETA updates; heartbeat comments keep connections alive. Redis Pub/Sub is ephemeral, so reconnects and periodic refreshes read current PostgreSQL and Redis state. Per-order authorization is checked before subscription.

ETA uses rider-to-restaurant distance before pickup and rider-to-customer distance after pickup, with a documented speed and preparation assumption. Return ETA as seconds or an ISO arrival timestamp consistently in OpenAPI. Recompute after material location/status changes; report unknown when no fresh rider location exists. An approximation is acceptable if clearly labeled and monotonic expectations are tested within tolerance.

## AI support

The implemented support endpoint first authorizes order access. Model tool calls fetch the current order, status timeline, payment/assignment state, and the latest rider/ETA snapshot for that order. Tool arguments are validated and scoped to the caller; the model cannot choose an arbitrary unauthorized order. The final response uses fresh backend facts, with a status field taken directly from the service. Delay classifications use the Phase 10 reason codes and are computed on demand for the operations endpoint, with evidence and timestamp. Insufficient evidence yields `UNKNOWN`; model errors yield an explicitly marked deterministic fallback.

## PostgreSQL schema (domain migration)

```mermaid
erDiagram
  User ||--o| Restaurant : owns
  User ||--o| Rider : is
  User ||--o{ Order : places
  Restaurant ||--o{ Order : prepares
  Order ||--o{ OrderItem : contains
  Order ||--o{ Payment : has
  Order ||--o{ WebhookEvent : receives
  Payment |o--o{ WebhookEvent : records
  Order ||--o{ DispatchOffer : offers
  Rider ||--o{ DispatchOffer : receives
  Order ||--o| Assignment : has
  Rider ||--o{ Assignment : carries
  DispatchOffer ||--o| Assignment : becomes
  User ||--o{ IdempotencyKey : scopes
  Order ||--o{ IdempotencyKey : created_by
  Order ||--o{ OrderStatusHistory : records
  User |o--o{ OrderStatusHistory : changes
```

All domain primary keys are UUIDs. A customer is a `User` with role CUSTOMER; no separate customer table is needed. `Order` references its customer and restaurant. `Restaurant` and `Rider` each reference one user. Monetary amounts are signed PostgreSQL BIGINT values representing integer minor units, with nonnegative checks. Restaurant and delivery coordinates use `DECIMAL(9,6)` with latitude/longitude range checks. `OrderItem` enforces `lineTotalMinor = quantity × unitPriceMinor` and positive quantity. `ServiceMetadata` from the foundation migration remains untouched.

`Payment` represents payment attempts; a partial unique index permits at most one SUCCEEDED payment per order. `WebhookEvent.eventId` is globally unique and stores a fingerprint for replay checks, with optional payment linkage. `IdempotencyKey` has unique `(customerId, key)` and a request fingerprint; the service must compare the fingerprint before replaying a stored response. `OrderStatusHistory` stores from/to status, actor, reason, metadata, timestamp, and a monotonic BIGSERIAL sequence for analysis and SSE replay. `OutboxEvent` stores aggregate ID/type, event type, JSON payload, attempts, and `publishedAt`; the partial unpublished index supports a polling publisher. The outbox aggregate ID is deliberately a logical reference because events may describe multiple aggregate types.

`DispatchOffer` has unique `(orderId, attempt)` and a partial unique index on `orderId WHERE status = PENDING`. A trigger requires a future expiration on insert, immutable offer identity/expiration, and a PENDING-to-terminal transition; accepting at or after expiration fails. `Assignment.orderId` is unique across its full history, enforcing at most one assignment ever per order. A matching ACCEPTED offer for a READY order is required before assignment insertion. Releasing an assignment sets `releasedAt`; reopening it is blocked. These constraints preserve evidence for audit and make reassignment a deliberate future schema change rather than an accidental duplicate.

`Rider` stores `capacity`, `reservedCapacity` (PENDING offers), and `assignedCapacity` (assignments with no `releasedAt`). Triggers adjust the counters on offer/assignment writes, and a check requires `capacity > 0`, both counters nonnegative, and their sum no greater than capacity. Direct application edits to counters are rejected. PostgreSQL row updates serialize competing reservations on the same rider, and the check rejects the loser. The acceptance transaction must change offer status before inserting the assignment so that its reservation becomes an assigned slot without temporarily exceeding capacity. Releasing an assignment decrements the assigned counter exactly once. Application authorization and legal order-state transitions remain service responsibilities in later phases.

### Indexes and lock order

Indexes support order lookup by `(customerId, createdAt)`, `(restaurantId, status)`, and `(status, createdAt)`; offers by `(riderId, status)` and `(status, expiresAt)`; assignments by `(riderId, releasedAt)`; payments/webhooks by order and processing state; status history by `(orderId, sequence)`; and outbox polling by unpublished `createdAt`. Unique indexes enforce user email, restaurant/rider user links, payment provider ID, webhook event ID, idempotency scope, offer attempt, assignment order/offer ID, and the partial uniqueness rules above.

Future dispatch transactions lock the **order row first**, then all affected **rider rows in UUID order**, then **offer/assignment rows in UUID order** before mutating them. Candidate IDs may be read first without a lock; all eligibility and capacity checks are repeated after locks. Offer creation, acceptance, expiry, cancellation, and delivery use this same order. Capacity triggers acquire the rider row again during writes, so callers must pre-lock it to avoid lock inversion. An acceptance or expiry race resolves by rechecking the offer state and `expiresAt` under the locks. The database constraints are the final defense if a job is retried or two workers compete.

## Security and operations

JWTs include actor ID and role, with expiry and a configured signing key. All tenant-scoped reads check ownership. Zod validates path, header, query, and body inputs; unknown status and invalid coordinates fail early. `/api/eval/actors` is disabled by default and should be isolated to the evaluator deployment. The webhook secret, JWT key, database URL, Redis URL, and OpenAI key live in environment variables. Logs redact credentials and signatures. Add health endpoints, queue lag, outbox backlog, dispatch latency, failed offers, offline rider counts, and SSE connection counts. Docker Compose supplies API, worker, PostgreSQL, and Redis for development; deployment runs API and worker as separate processes from the same image.
