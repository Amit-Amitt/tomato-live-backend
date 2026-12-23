# Proposed architecture and database design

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

The location API validates coordinates and timestamp, authenticates the rider, and updates Redis GEO/last-seen. At five-second pings and 100 riders, this is a small write load; Redis stores only latest positions rather than every ping in PostgreSQL. A background sweep or read-time freshness check treats riders silent for 60 seconds as offline. Location updates for assigned riders publish throttled tracking events. An SSE subscriber receives an authorized snapshot immediately, then status, location, and ETA updates; heartbeat comments keep connections alive. Event IDs plus status-event replay handle reconnects. Redis Pub/Sub is ephemeral, so status events are recoverable from PostgreSQL; a reconnect refreshes the latest location and ETA. Per-order channel authorization is checked before subscription.

ETA uses rider-to-restaurant distance before pickup and rider-to-customer distance after pickup, with a documented speed and preparation assumption. Return ETA as seconds or an ISO arrival timestamp consistently in OpenAPI. Recompute after material location/status changes; report unknown when no fresh rider location exists. An approximation is acceptable if clearly labeled and monotonic expectations are tested within tolerance.

## AI support

The support endpoint first authorizes order access. Model tool calls may fetch the current order, status timeline, payment/assignment state, and the latest rider/ETA snapshot for that order. Tool arguments are validated and scoped to the caller; the model cannot choose an arbitrary unauthorized order. The final response is assembled from tool outputs, with a factual status field taken directly from the service rather than generated prose. Delay classification is a structured enum such as `RESTAURANT_PREPARATION`, `NO_RIDER`, `RIDER_DELAY`, `LOCATION_STALE`, or `UNKNOWN`, saved for ops with evidence and timestamp. If evidence is insufficient, answer uncertainty explicitly. On model errors, return a deterministic order summary.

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
