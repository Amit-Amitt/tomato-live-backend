# Repository instructions

## Source of truth and scope

- Read `PROBLEM_STATEMENT.md` before changing behavior. Preserve every evaluation route, method, header, field name, and response shape quoted there. Keep `/api/eval/actors` behind an environment flag; deployment must enable it for evaluation.
- Follow `ARCHITECTURE.md`, `PLANS.md`, and `TEST_MATRIX.md` unless a later user decision supersedes them. Record contract decisions and architectural changes in these files.
- Build a modular Node.js, Express, TypeScript monolith with a separate BullMQ dispatch worker process. Keep modules for auth, actors, orders, payments, riders, dispatch, tracking, support, and shared infrastructure.
- Prioritize M1–M7, then G1–G2, then bonuses. Do not let optional work delay mandatory correctness.

## Invariants

- Never assign or offer riders from an HTTP request. A READY transition persists a dispatch intent; a worker performs dispatch. HTTP offer acceptance is the explicit rider action, not dispatch.
- PostgreSQL owns order state, active offers, assignments, and rider capacity. Use transactions, row locks, and database constraints for all critical state changes. Redis GEO and BullMQ are accelerators, never the final authority for assignment.
- No order may have two active assignments. A rider's active assignment count must never exceed capacity. A late or expired offer cannot be accepted. Failed or duplicate jobs must be safe to replay.
- Verify payment webhook signatures against the **raw** request body before parsing business data. Enforce timestamp tolerance and unique event IDs; do not log secrets, tokens, signatures, or sensitive raw bodies.
- Enforce JWT roles and resource ownership on every protected route, including SSE, offer listing, and support. Validate request data with Zod and use one consistent error envelope.
- State machine transitions are explicit and transactional. Order creation is idempotent by customer and `Idempotency-Key`; reuse with a different payload is a conflict.
- Ground support responses in authorized, current database data obtained through tool calls. Never let model text override factual order status. Provide a deterministic fallback when the AI service is unavailable.

## Engineering workflow

- Keep HTTP handlers thin. Put business rules in services and persistence code in repositories. Use dependency injection or explicit module wiring to keep tests deterministic.
- Add migrations for schema changes. Document environment variables with safe placeholders; never commit credentials or real secrets.
- Write meaningful Jest/Supertest tests for state transitions, auth, idempotency, webhook verification, SSE behavior, and dispatch races. Run relevant tests and report actual results only.
- Provide OpenAPI at `/docs` and keep it in sync with implemented routes, errors, and auth requirements.
- Do not commit, push, publish, or deploy without the user's approval.
