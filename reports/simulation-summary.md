# Phase 11 local simulation summary

Executed 2026-12-25 from working tree at Git commit `4598c57` (dirty). Node v24.15.0, local PostgreSQL 16 and Redis 7 containers, one compiled Express API and one compiled dispatch worker. Each profile used a separate migrated PostgreSQL database and Redis database. All lifecycle writes used public HTTP endpoints; Prisma was read-only for timing and invariant audits. The evaluator profile had a 120-second deadline and completed within it.

| Profile | Orders / riders | Duration | Delivered | HTTP p50 / p95 / p99 | Assignment p50 / p95 / p99 | Failed requests | Double assignments | Capacity violations | Result |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [SMOKE](simulation-smoke.json) | 10 / 5 | 1.39 s | 10 | 22.05 / 32.92 / 62.69 ms | 737 / 920 / 920 ms | 0 | 0 | 0 | PASS |
| [STANDARD](simulation-standard.json) | 200 / 100 | 12.00 s | 200 | 30.97 / 83.98 / 123.11 ms | 4698 / 7942 / 8656 ms | 0 | 0 | 0 | PASS |
| [EVALUATOR](simulation-evaluator.json) | 300 / 100 | 12.01 s | 300 | 33.94 / 80.82 / 110.99 ms | 4722 / 8518 / 8855 ms | 0 | 0 | 0 | PASS |
| [RECOVERY](simulation-recovery.json) | 10 / 5 | 6.41 s | 10 | 17.57 / 34.09 / 46.40 ms | 5787 / 5968 / 5968 ms | 0 | 0 | 0 | PASS |
| [EXPIRATION](simulation-expiration.json) | 10 / 5 | 31.73 s | 10 | 8.22 / 29.63 / 77.20 ms | 1824 / 31101 / 31101 ms | 0 | 0 | 0 | PASS |
| [OFFLINE](simulation-offline.json) | 10 / 5 | 72.18 s | 10 | 7.63 / 21.14 / 33.97 ms | 2425 / 6776 / 6776 ms | 0 | 0 | 0 | PASS |

Offer creation p95 was 690 ms (SMOKE), 6943 ms (STANDARD), and 7951 ms (EVALUATOR). Offer acceptance p95 was 32.09 ms, 88.26 ms, and 85.63 ms, respectively. All profile audits reported zero violations across assignment uniqueness, pending offers, rider capacity and counters, payment, transition history, and orphan references. Queue delayed counts at completion include scheduled offer-expiration jobs, which remain harmless after successful acceptance.

The first STANDARD attempt shared a database with the prior SMOKE run. All 200 orders were delivered, but the audit incorrectly treated six valid references to the prior run's riders as orphans. The audit was corrected to check actual PostgreSQL existence and global rider counters, and STANDARD was rerun on a fresh database and Redis database; the table reports only that clean, passing run. Offer polling was reduced from twice per second to once per second per rider after the first run showed unnecessary polling traffic.

The first EXPIRATION attempt ignored three riders and left two of ten orders unfinished after 80 seconds, although it recorded ten actual expired offers. The scenario was corrected to ignore the first rider who receives an offer. On a clean rerun, two offers expired at the production 30-second timeout and all ten orders were delivered. OFFLINE waited beyond the production 60-second heartbeat, then verified that stopped riders received no new offers; it recorded eight dispatch retry rounds. RECOVERY stopped and restarted a managed worker while orders were READY and recovered all ten orders.

The seed makes simulator movement and order selection repeatable. The evaluation actor endpoint itself randomizes initial coordinates. These are local single-host results; deployed latency and multi-host scaling remain unmeasured. The optional live AI smoke test was not enabled.

After the runs, the strengthened audit checked the complete transition chain and successful payment amount across each profile database. It found zero violations in all six reported profiles. The JSON `http_error_responses` and `network_errors` fields were derived from each run's recorded HTTP status distribution; all six were zero.
