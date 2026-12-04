# Deploying LensRepo

LensRepo ships as **one container**: an Express API plus the server-rendered frontend behind a single port.
`server/start.js` starts the frontend on an internal port, waits until it is ready, then starts the API on `$PORT`
and reverse-proxies everything that is not `/api/*` to the frontend. No separate web server is required.

## 1. Quick start (Docker)

```bash
cp .env.example server/.env        # set GROQ_API_KEY and GITHUB_TOKEN
docker compose up --build          # -> http://localhost:5000
```

Or without compose:

```bash
docker build -t lensrepo .
docker run -d --name lensrepo -p 5000:5000 --env-file server/.env \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges lensrepo
```

The image runs as a non-root user, has a built-in `HEALTHCHECK`, and shuts down gracefully on `SIGTERM`.

## 2. Platforms

| Platform | How |
| --- | --- |
| **Render** | *New > Blueprint*, select this repo (`render.yaml`). Add `GROQ_API_KEY` and `GITHUB_TOKEN` in the dashboard. |
| **Railway / Fly.io / Cloud Run / Azure Container Apps** | Deploy the `Dockerfile`. Set env vars as secrets, route health checks to `/api/health`, and keep `TRUST_PROXY=1`. The app listens on `$PORT`. |
| **VPS (no Docker)** | `npm ci --legacy-peer-deps && NITRO_PRESET=node-server npm run build && npm --prefix server ci --omit=dev`, then run `NODE_ENV=production node server/start.js` under systemd/pm2 behind nginx or Caddy for TLS. |
| **Split hosting** | Host the API alone (`SERVE_WEB=false`) and the frontend elsewhere. Build the frontend with `VITE_API_BASE_URL=https://api.example.com` and set `CORS_ORIGIN=https://app.example.com` on the API. The default `npm run build` targets Cloudflare Workers. |

TLS is terminated by your platform or reverse proxy; the app sets HSTS and other security headers via `helmet`.

## 2b. Verify the deployment

Run `npm --prefix server run doctor` (locally, or inside the container with `docker exec lensrepo node server/scripts/doctor.js`;
`server/scripts` is included in the image). It checks Node, environment variables, GitHub access and quota, the Groq key and
configured models, and runs the real Lens Agent on a small public repository, printing a fix for anything that fails.

## 3. Configuration

All options are documented in [`.env.example`](.env.example). The essentials:

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Enables the Lens Agent and AI-assisted reports. Optional: without it the rest of the app works. |
| `GITHUB_TOKEN` | **Set this in production.** Anonymous GitHub access is 60 requests/hour *per egress IP*, which shared hosting exhausts quickly. Also enables private repositories. |
| `TRUST_PROXY` | Number of proxies in front of the app (default `1` in production) so rate limits key on real client IPs. |
| `RATE_LIMIT_*`, `MAX_CONCURRENT_*` | Per-IP request budgets and caps on simultaneous PDF/Lens requests. |
| `CORS_ORIGIN` | Only for cross-origin frontends. |

Secrets are read only by the API process. The launcher strips `GROQ_API_KEY` and `GITHUB_TOKEN` from the frontend
process environment, and logs redact anything that looks like a credential.

## 4. Operations

- **Health:** `GET /api/health` (liveness, cheap) and `GET /api/ready` (capabilities and warnings, no secrets).
- **Logs:** JSON lines in production (`time`, `level`, `message`, `id`, `method`, `path`, `status`, `ms`). Each response
  carries an `X-Request-Id`; quote it when investigating an incident. Query strings are never logged.
- **Limits:** a `429` or `503` includes `Retry-After`. Tune `RATE_LIMIT_*` / `MAX_CONCURRENT_*` for your traffic.
- **Scaling:** the instance keeps in-memory caches (GitHub data, 10-minute TTL, bounded) and in-memory rate-limit counters.
  Horizontal scaling works, but limits are then per instance; put a shared limiter at your gateway if you need global limits.
  A PDF report can use ~100-200 MB transiently, which is why `MAX_CONCURRENT_REPORTS` exists. 512 MB RAM is a safe minimum.
- **Upgrades:** rolling deploys are safe (graceful shutdown drains in-flight requests, `SHUTDOWN_TIMEOUT_MS` caps the wait).
- **Groq model retirement:** if a configured model is retired the app falls back automatically and logs a warning; update
  `GROQ_*_MODEL` at your convenience.

## 5. CI

`.github/workflows/ci.yml` runs lint, typecheck, the backend test suite, a production build and a dependency audit on every
push/PR, then builds the Docker image and smoke-tests the running container (`/api/health`, `/api/ready`, `/`).

## 6. Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| *GitHub API rate limit exceeded* | Set `GITHUB_TOKEN`. |
| *Repository not found* for a private repo | The token must have access to that repository. |
| `429` from the API for normal use behind a proxy | `TRUST_PROXY` is wrong (all clients share one IP). |
| *Invalid API configuration* / *model unavailable* | Check `GROQ_API_KEY` and `GROQ_*_MODEL`; see `/api/ready`. |
| Blank page / *LensRepo is starting* | The frontend child is not up yet; check logs for `frontend ready`. |
