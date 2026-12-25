# Requirement coverage matrix (Phase 13 audit)

Source of truth: `PROBLEM_STATEMENT.md`. Status below refers to local isolated PostgreSQL/Redis test and simulation runs on 2026-12-25, plus the Phase 13 audit recorded in `PLANS.md`. A source file or test name alone is not treated as a pass.

| ID | Endpoint or implementation | Main source | Executed automated verification | Remaining gap | Status |
| --- | --- | --- | --- | --- | --- |
| M1 | Four JWT roles, ownership, Zod validation, common error envelope | `src/modules/auth/*`, `src/shared/errors.ts`, protected routes | `auth.test.ts`, `order.integration.test.ts`, `rider.integration.test.ts`, `dispatch.integration.test.ts`, `tracking.integration.test.ts`, `support.integration.test.ts`, evaluator lifecycle | No deployed environment role audit | Passed locally |
| M2 | `POST /api/orders`, `POST /api/orders/:id/status`, `GET /api/orders/:id`; legal chain, cancellation, idempotency | `src/modules/orders/*`, Prisma constraints | `order.integration.test.ts` including 20 concurrent identical creates, evaluator lifecycle, invariant audit | No externally deployed traffic test | Passed locally |
| M3 | `POST /api/riders/:id/location`, Redis GEO and 60-second heartbeat | `src/modules/riders/*` | `rider.integration.test.ts`, `tracking.integration.test.ts`, evaluator lifecycle, moving-rider simulations, OFFLINE profile after a real 60-second lapse | No deployed heartbeat test | Passed locally |
| M4 | READY outbox, BullMQ worker, nearest offer, 30-second expiry, capacity and uniqueness | `src/modules/dispatch/*`, `src/worker.ts`, Prisma migration constraints | `dispatch.integration.test.ts` races and 100-rider/300-READY-order stress, evaluator lifecycle, 200/300 public HTTP simulations, EXPIRATION and RECOVERY profiles, and invariant audit | Public deployment benchmark not run | Passed locally |
| M5 | `GET /api/orders/:id/track` SSE with updated ETA | `src/modules/tracking/*` | `tracking.integration.test.ts` real HTTP/Redis stream tests, evaluator lifecycle SSE and ETA | Redis Pub/Sub has no historical replay guarantee by design | Passed locally |
| M6 | `POST /api/payments/webhook`, raw-body HMAC, replay handling and payment gate | `src/modules/payments/*` | `payment.signature.test.ts`, `payment.integration.test.ts` including 20 duplicate concurrent webhooks, evaluator lifecycle with evaluator secret | Real third-party payment provider not in challenge | Passed locally |
| M7 | `POST /api/support/ask` and operational delay classifier | `src/modules/support/*` | `support.integration.test.ts` with mocked AI, evaluator lifecycle grounded response | Optional real OpenAI smoke test skipped without explicit enablement and key | Passed with mocked provider; live AI unverified |
| G1 | Dispatch race integration tests | `src/modules/dispatch/*`, `src/test/invariants.ts` | Acceptance/expiry, cancellation/dispatch, duplicate jobs, capacity and concurrent delivery tests in `test:concurrency` | Repeated distributed multi-host run not performed | Passed locally |
| G2 | 200 orders and 100 moving riders | `scripts/simulate.ts` | `STANDARD` HTTP simulation; all 200 delivered with zero audited violations | Simulator actor placement uses server randomization | Passed locally |
| Engineering | OpenAPI at `/docs`, independent API/worker, isolated local setup | `src/docs/openapi.ts`, `src/server.ts`, `src/worker.ts`, `src/test/setup.ts` | `app.test.ts`, evaluator lifecycle, build/typecheck/lint/full Jest, 3 simulation profiles | Deployment and public GitHub creation date/visibility not verified | Passed locally; release checks open |

## Evaluator contract coverage

| Exact method and path | Required shape/header | Executed test |
| --- | --- | --- |
| `POST /api/eval/actors` | Exact `riders`, `restaurants`, `customers`, `near`, `rider_capacity`; actor `id`, `token`, rider `capacity`; flag-gated | `eval.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/orders` | Customer JWT; `Idempotency-Key`; order `id`, `status`, `total` in integer minor units | `order.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/orders/:id/status` | JWT and legal actor; `{status}` | `order.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `GET /api/orders/:id` | Authorized owner/actor; `id`, `status`, `total` | `order.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/payments/webhook` | Exact event fields and `X-Signature: t=...,v1=...` over raw body | `payment.signature.test.ts`, `payment.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/riders/:id/location` | Rider JWT/ownership; `{lat,lng}` | `rider.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `GET /api/riders/:id/offers` | Rider JWT/ownership; exact `{offers:[{offer_id,order_id}]}` | `dispatch.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider JWT/ownership; one assignment | `dispatch.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `GET /api/orders/:id/track` | Authorized SSE stream, current snapshot and ETA | `tracking.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `POST /api/support/ask` | Authenticated order-scoped `{order_id,question}`; shape documented because brief does not specify one | `support.integration.test.ts`, `evaluator-contract.e2e.test.ts` |
| `GET /docs` | Swagger/OpenAPI UI | `app.test.ts`, `evaluator-contract.e2e.test.ts` |

The simulator performs order lifecycle writes only through public HTTP APIs. Its separate read-only Prisma connection audits committed state and computes offer and assignment latencies from PostgreSQL timestamps. Test Jest processes use `TEST_DATABASE_URL` and Redis database 1; the six reported profiles use dedicated local databases and Redis databases 2–8. The simulator refuses the development database or Redis database 0.

## Phase 13 final audit

| Check | Result | Remaining blocker |
| --- | --- | --- |
| Evaluator routes/shapes, JWT ownership, validation/error envelope, webhook HMAC/replay, dispatch/capacity, SSE, and AI tool authorization | Source review and full local suite: 15 suites, 144 passed, 1 opt-in live AI test skipped. Phase 12 evaluator simulation delivered 300/300 with zero HTTP 429 and zero audited invariant violations. | No deployed evaluator run; live AI provider call unverified. |
| Rate limiting compatibility | Fixed case/trailing-slash route variants bypassing auth and AI buckets; regression test passed. | None locally. |
| Evaluation mode and production lifecycle | Compiled API and worker started against isolated test services; `/health` returned 200, enabled eval route returned validation 400 for `{}`, both processes exited 0 on SIGTERM. Flag-disabled behavior covered by contract tests. | Deployment configuration unverified. |
| Tracked files and Git history | Scanned tracked files and 222 historical source blobs for common key/token/private-key patterns; no unintended credentials found. The evaluator webhook test secret and local example database password are documented test values. | Pattern scan is not a guarantee against unknown secret formats. |
| `npm audit --omit=dev` | Four high, zero critical: `prisma` → `@prisma/config` → `deepmerge-ts`/`effect`. `prisma` is a dev dependency retained through the Prisma Client optional peer relationship; npm proposes a major Prisma upgrade. | Major-version compatibility work deferred; no forced upgrade in this phase. |
| Final checks | `npm test -- --silent`, `npm run build`, `npm run typecheck`, and `npm run lint` passed. | None locally. |
