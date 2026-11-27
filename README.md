# LensRepo

Explore, search and understand any public GitHub repository: file tree and code viewer, content search, an AI
**Lens Agent** that answers questions with cited sources, and a downloadable **PDF report**.

- **Frontend:** React + TanStack Start (Vite) in `src/`
- **Backend:** Node/Express in `server/` (GitHub integration, Groq calls, PDF generation)

## Quick start

**Run with Docker (recommended):**

```bash
cp .env.example server/.env        # set GROQ_API_KEY and GITHUB_TOKEN
docker compose up --build          # -> http://localhost:5000
```

**Run locally for development:**

```bash
npm install --legacy-peer-deps && npm --prefix server install
cp .env.example server/.env
npm run server                     # API      -> http://localhost:5000
npm run dev                        # frontend -> http://localhost:5173
```

See [DEPLOYMENT.md](DEPLOYMENT.md) for Render, Railway, Fly.io, Cloud Run, VPS and split-hosting instructions,
operations, scaling and troubleshooting.

Paste any repository in any of these forms: `https://github.com/owner/repo`, `.../tree/<branch>` (branch names containing
`/` are resolved), `github.com/owner/repo`, `owner/repo`, or an `.git` / SSH URL.

## Features

| Feature | How it works |
| --- | --- |
| Analysis | Reads the repository tree (branch from the URL or the default branch), language/file statistics. Monorepos whose listing GitHub truncates are rebuilt directory by directory. |
| Explore | Lazy file viewer. Public files are read from `raw.githubusercontent.com`, so browsing does not use the REST API quota. |
| Find | Searches paths and file contents (noise such as `node_modules`, lock files and minified bundles is skipped). |
| Lens Agent | Selects the most relevant files (README/manifests/entry points for overview questions; definition-aware excerpts for code questions), sends numbered excerpts to Groq, and validates every cited path/line against what it actually sent. |
| PDF report | A 10-page report: About the project, Technology stack, Architecture, How it works (entry points, run commands, request flow), Repository structure, Key features, Implementation details, Analysis & limitations, Conclusion. Built from source-grounded evidence and optionally enriched by Groq; long repositories are auto-fitted to the page budget. Works for apps, libraries, CLIs and data repositories. |

## Configuration

See [`.env.example`](.env.example) (every option is documented there). Highlights:

- `GROQ_API_KEY` is read **only on the server**; it is never sent to the browser or logged.
- `GITHUB_TOKEN` is optional locally but **recommended in production**: without it GitHub allows 60 API requests/hour per IP.
- `VITE_API_BASE_URL` is only needed when the API is on a different origin (production builds default to same-origin).

## Production features

Security headers (helmet/HSTS), per-IP rate limits, concurrency caps on PDF/AI requests, request IDs and structured JSON
logs with secret redaction, liveness/readiness probes, bounded TTL caches, graceful shutdown, non-root read-only container.

## Troubleshooting

| Message | Cause / fix |
| --- | --- |
| *Invalid API configuration: GROQ_API_KEY is not set / was rejected* | Set a valid key and restart the backend. |
| *The configured Groq model is unavailable or retired* | Update `GROQ_LENS_MODEL` / `GROQ_PDF_MODEL` (<https://console.groq.com/docs/models>). Retired models are skipped automatically. |
| *GitHub API rate limit exceeded* | Set `GITHUB_TOKEN`, or wait until the reset time shown. |
| *Repository not found* | Check the URL; private repositories need a `GITHUB_TOKEN` with access. |
| *Branch not found* | The branch in the URL does not exist; omit it to use the default branch. |
| *Unable to reach the LensRepo backend* | Start the backend (`npm run server`) or check `VITE_API_BASE_URL`. |

## Development

```bash
npm test          # backend test suite (node:test, no network required)
npm run build:node # production build (plain Node server instead of Cloudflare Workers)
npm run typecheck # TypeScript
npm run lint
npm run build
```
