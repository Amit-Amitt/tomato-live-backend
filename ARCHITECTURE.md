# Proposed architecture and database design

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

Offer acceptance is a transaction with a deterministic lock order: order row, then rider row, then offer row. It checks the authenticated rider ID, PENDING state, server/database time before `expires_at`, READY order, no assignment, rider availability, and active assignment count below capacity. It creates the assignment, marks offer ACCEPTED, invalidates other pending offers, and writes the outbox event before commit. A unique active assignment per order and a locked rider row protect against competing accepts. Every path that adds or removes an active assignment must lock that rider row; capacity is checked inside the lock. `active_load` can be stored on Rider with a database check `0 <= active_load <= capacity` and updated atomically in the same transaction as assignment. A uniqueness constraint on `(order_id)` for active assignments prevents double assignment. On DELIVERED or applicable cancellation, decrement load exactly once. A timeout worker uses the same order/offer locking and only expires PENDING offers; a late accept gets a conflict and cannot revive it. PostgreSQL constraints remain the final defense under parallel workers.

The basic algorithm offers one order at a time to one rider. A rider may have several active assignments up to capacity. Route batching and surge scoring are bonuses and require separate routing and fairness rules.

## Tracking and ETA

The location API validates coordinates and timestamp, authenticates the rider, and updates Redis GEO/last-seen. At five-second pings and 100 riders, this is a small write load; Redis stores only latest positions rather than every ping in PostgreSQL. A background sweep or read-time freshness check treats riders silent for 60 seconds as offline. Location updates for assigned riders publish throttled tracking events. An SSE subscriber receives an authorized snapshot immediately, then status, location, and ETA updates; heartbeat comments keep connections alive. Event IDs plus status-event replay handle reconnects. Redis Pub/Sub is ephemeral, so status events are recoverable from PostgreSQL; a reconnect refreshes the latest location and ETA. Per-order channel authorization is checked before subscription.

ETA uses rider-to-restaurant distance before pickup and rider-to-customer distance after pickup, with a documented speed and preparation assumption. Return ETA as seconds or an ISO arrival timestamp consistently in OpenAPI. Recompute after material location/status changes; report unknown when no fresh rider location exists. An approximation is acceptable if clearly labeled and monotonic expectations are tested within tolerance.

## AI support

The support endpoint first authorizes order access. Model tool calls may fetch the current order, status timeline, payment/assignment state, and the latest rider/ETA snapshot for that order. Tool arguments are validated and scoped to the caller; the model cannot choose an arbitrary unauthorized order. The final response is assembled from tool outputs, with a factual status field taken directly from the service rather than generated prose. Delay classification is a structured enum such as `RESTAURANT_PREPARATION`, `NO_RIDER`, `RIDER_DELAY`, `LOCATION_STALE`, or `UNKNOWN`, saved for ops with evidence and timestamp. If evidence is insufficient, answer uncertainty explicitly. On model errors, return a deterministic order summary.

## PostgreSQL schema sketch

| Table | Key columns and constraints |
| --- | --- |
| `users` | UUID PK, role enum, email/identity unique, password hash or fixture identity, created_at. |
| `restaurants` | UUID PK, owner user FK, name, lat/lng. |
| `customers` | UUID PK, user FK. |
| `riders` | UUID PK, user FK unique, `capacity > 0`, `active_load >= 0`, `active_load <= capacity`, availability. |
| `orders` | UUID PK, customer and restaurant FKs, status enum, `total_minor >= 0`, delivery coordinates, version, timestamps; index `(status, created_at)`. |
| `order_items` | Order FK, quantity/price in minor units; immutable totals after creation. |
| `order_idempotency` | Unique `(customer_id, key)`, request hash, order FK, response data. |
| `payment_events` | Unique `(provider, event_id)`, order FK, type, amount_minor, payload hash, processed_at. |
| `status_events` | Order FK, monotonic ID, old/new status, actor FK, occurred_at; index `(order_id, id)`. |
| `offers` | UUID PK, order/rider FKs, state, attempt, expires_at, unique `(order_id, attempt)`, partial unique PENDING per order; indexes `(rider_id, state)` and `(state, expires_at)`. |
| `assignments` | UUID PK, order/rider FKs, assigned_at, released_at; partial unique active `(order_id)`; index active `(rider_id)`. |
| `outbox_events` | UUID PK, aggregate ID, event type, payload, created_at, sent_at; index unsent rows. |
| `delay_classifications` | Order FK, reason enum, evidence JSON, classified_at. |

Prisma models define relations and ordinary constraints; raw SQL migrations add partial unique indexes and checks that Prisma cannot represent cleanly. Use transaction isolation and explicit row locks for critical mutations. The `(order_id)` assignment constraint plus locked rider load prevents double assignment and capacity overflow even if Redis, BullMQ, or application retries behave unexpectedly.

## Security and operations

JWTs include actor ID and role, with expiry and a configured signing key. All tenant-scoped reads check ownership. Zod validates path, header, query, and body inputs; unknown status and invalid coordinates fail early. `/api/eval/actors` is disabled by default and should be isolated to the evaluator deployment. The webhook secret, JWT key, database URL, Redis URL, and OpenAI key live in environment variables. Logs redact credentials and signatures. Add health endpoints, queue lag, outbox backlog, dispatch latency, failed offers, offline rider counts, and SSE connection counts. Docker Compose supplies API, worker, PostgreSQL, and Redis for development; deployment runs API and worker as separate processes from the same image.
