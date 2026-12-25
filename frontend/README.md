# Tomato Live demonstration frontend

React, Vite, TypeScript, Tailwind CSS, shadcn-style Radix UI components, Lucide, React Router, TanStack Query, React Leaflet, and Recharts.

## Local setup

Use Node 24/npm 11. Start the backend API, worker, PostgreSQL, and Redis as described in the repository README. Then:

```sh
cd frontend
npm ci
cp .env.example .env
npm run dev
```

The empty `VITE_API_BASE_URL` uses Vite's local `/api`, `/health`, and `/docs` proxy to `http://127.0.0.1:3000`. For a different backend, set `VITE_API_BASE_URL` to its HTTPS origin. Add the exact frontend origin to the backend's `CORS_ORIGINS` comma-separated environment variable. `Origin` must match exactly; browser preflight allows `Authorization`, `Content-Type`, and `Idempotency-Key`. No credentials or signing keys belong in `VITE_` variables.

## Vercel

Import this repository, set **Root Directory** to `frontend`, Framework Preset to **Vite**, Build Command to `npm run build`, and Output Directory to `dist`. `vercel.json` routes deep links to `index.html`. Node 24 is selected by `package.json`. Set only `VITE_API_BASE_URL=https://<railway-api-domain>` in Vercel project variables; it is a public URL, not a secret. Set `CORS_ORIGINS=https://<vercel-domain>` on the Railway API. Add preview origins explicitly if needed. Deploy the backend and worker first. Do not deploy this frontend from the repository root.

## Contract boundaries

- JWTs and generated demo actor tokens live in React memory and disappear on reload. The frontend uses authenticated `fetch` for SSE, aborts streams and intervals on unmount, and shows API errors.
- The current backend has no global order/rider list or fleet statistics endpoint. Overview counts only accessible order IDs opened in this tab and maps fresh rider coordinates from an authorized order stream. Other metrics are explicitly unavailable.
- The restaurant portal uses known or pasted authorized order IDs. The rider offer endpoint omits `expiresAt`, so no fabricated deadline is shown.
- The demo lab needs `EVAL_MODE=true`. Its payment step is manual and requires the existing backend signed webhook simulator or provider from a trusted server environment. The browser never signs payments. Generated actors and orders persist in PostgreSQL; the lab cleans up browser timers and streams, not backend records.
- Live AI requires `OPENAI_API_KEY` on the backend only. Support displays the backend's actual `tool_grounded` or `fallback` result.
