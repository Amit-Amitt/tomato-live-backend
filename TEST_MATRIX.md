# Requirement-to-test mapping

This maps the full challenge to verification. Foundation and database constraint tests have been run; business behavior tests remain planned. Actual results are recorded in `PLANS.md`.

| ID | Requirement / contract | Verification |
| --- | --- | --- |
| M1 | Four JWT roles, ownership, validation, one error format | Supertest role matrix for protected routes; cross-customer/rider 403; expired/invalid token 401; malformed body/path 400; assert common error envelope. |
| M1 implementation | Auth and evaluation actor phase | JWT signature, tamper, expiry, algorithm, registration/login, role/ownership middleware, eval flag and invalid inputs, exact response, repeated calls, capacity, token usability, Redis locations, and 100-rider/300-customer bulk creation are covered by `auth.test.ts` and `eval.integration.test.ts` against PostgreSQL/Redis. Later resource routes still need their own ownership tests. |
| M2 | Legal transitions and cancellation | Table-driven service and API tests for each allowed/forbidden transition, wrong actor, terminal states, and simultaneous status updates. |
| M2 implementation | Order API and PostgreSQL transactions | `order.integration.test.ts` covers creation, validation, minor-unit totals, auth, ownership, cancellation, payment gate, all legal states, terminal states, 20 concurrent idempotent requests, status races, history, READY outbox uniqueness, and rollback failures against an isolated test database. |
| M2 | `POST /api/orders` idempotency | Same customer/key/body returns same order; changed body conflicts; missing key rejected; parallel requests create one order and one idempotency record. |
| M3 | Five-second location pings, GEO, 60-second offline | Redis integration test for latest-position overwrite and nearest ordering; fake-clock freshness boundaries at 59/60/61 seconds; invalid coordinates and rider spoofing rejected. |
| M4 | READY dispatch is asynchronous | API test verifies READY commits dispatch intent without making an offer in request; worker integration test consumes outbox/queue and creates offer. |
| M4 | Nearest available within radius | Seed near/far, stale, busy, full, and unavailable riders; assert nearest eligible candidate offered and none outside radius. |
| M4 | 30-second offers and next rider | Fake-clock expiry at boundary, next eligible rider offered, late acceptance conflict, accept/expire race yields one terminal outcome. |
| M4 | Parallel safety and capacity | PostgreSQL/Redis integration test with parallel workers and simultaneous accepts; assert unique assignment per order, every `active_load <= capacity`, and load decrements once. Run evaluator-scale 100 riders/300 orders in 2 minutes and record actual metrics. |
| M5 | SSE live status, location, ETA | Supertest SSE client receives snapshot and subsequent events; unauthorized subscriber rejected; reconnect gets current state and missed durable status; stale location produces unknown ETA; ETA updates after ping. |
| M6 | Signed, idempotent webhook | Known HMAC vector passes; modified body, wrong secret, malformed signature, old/future timestamp fail; duplicate event no-op; same ID/different body conflict; wrong amount/order rejected; success marks one payment SUCCEEDED and leaves order status unchanged. |
| M6 implementation | Raw signed webhook and payment gate | `payment.signature.test.ts` and `payment.integration.test.ts` verify exact raw bytes, whitespace, signature format/tolerance, unsupported types, amount/order validation, one SUCCEEDED payment, 20 concurrent duplicate events, conflicting reuse, rollback/retry, no automatic ACCEPTED transition, and cancellation races on the isolated PostgreSQL database. |
| M7 | Grounded support and delay reason | Mock OpenAI tool calls and DB snapshots; verify order-scoped tool access, actual status in response, no invented status on model hallucination, explicit unknown reason, saved ops classification, provider failure fallback. |
| Contract | Exact evaluator hooks | Snapshot/contract tests for `POST /api/eval/actors` request and token-bearing response, flag off behavior, exact `GET /api/riders/:id/offers` snake_case shape, order `id/status/total`, webhook header/body, `/docs` route. |
| G1 | Dispatch race coverage | Repeated randomized concurrent offer/accept/expire/job replay tests against real PostgreSQL and Redis; check DB invariants after each run. |
| G2 | 200-order/100-moving-rider simulator | Script runs against local Compose with signed fixture actors, periodic pings, payment events, status changes, and summary of assignments, latency, capacity, and violations. |
| Bonus | Batching, surge, rate limiting | Only if implemented: two-order route/capacity tests, scoring tests, and 429/window/auth tests. |
| Engineering | Docs and deployment | OpenAPI schema validation and required-path assertions; clean Compose build/start, migrations, health checks, API/worker restart and outbox recovery smoke test. |
| Database schema | Assignment and capacity constraints | PostgreSQL integration tests for one PENDING offer/order, one assignment/order, trigger-maintained reserved and assigned capacity, direct counter edit rejection, and over-capacity rejection. |
| Database schema | Payment, replay, history, and values | PostgreSQL integration tests for unique webhook IDs, customer-scoped idempotency, one successful payment/order, amount and coordinate checks, late-offer acceptance, status history, and transactional outbox writes. |

Use Jest and Supertest for API tests; testcontainers or Docker Compose for PostgreSQL/Redis integration. Keep unit tests for pure state/ETA logic and integration tests for constraints and races. Record command, date, environment, and measured result when tests are actually run.
