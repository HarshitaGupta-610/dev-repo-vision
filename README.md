# LensRepo

[![CI](https://github.com/HarshitaGupta-610/dev-repo-vision/actions/workflows/ci.yml/badge.svg)](https://github.com/HarshitaGupta-610/dev-repo-vision/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-React%2019-3178C6?logo=typescript&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

**Understand any GitHub repository in minutes.** Paste a repo URL to browse its code, search it, ask an AI agent questions
that are answered with cited file/line sources, and download a 10-page technical report: what the project is, its tech
stack, architecture and how it works.

![LensRepo landing page](docs/screenshots/landing.png)

## Features

| | |
| --- | --- |
| **Repository analysis** | Any public repo (private with a token), any URL form, any branch, including huge monorepos and branch names containing `/`. Language and file statistics. |
| **Code explorer** | Lazy file viewer with syntax highlighting, line numbers and copy; folders-first file tree. |
| **Search** | Searches file paths and file contents with noise (`node_modules`, lockfiles, minified bundles) filtered out. |
| **Lens Agent** | Ask questions in plain English. Relevant files are selected, sent to Groq as line-numbered excerpts, and **every cited path and line is verified** against what was actually sent. **Works even without an API key**: it then answers from retrieval alone (most relevant files, lines and snippets) instead of failing. |
| **Insights** | Project health score (0-100, 13 weighted checks with fixes), file composition, language mix, tech stack (confirmed vs declared), how to run, largest files. |
| **10-page PDF report** | About, Technology stack, Architecture, How it works (entry points, run commands, request flow), Structure, Features, Implementation, Analysis, Conclusion. Works for apps, libraries, CLIs and data repos. |
| **Shareable links** | `/?repo=owner/name` opens an analysis directly; recent repositories are remembered in the browser. |

![Code explorer](docs/screenshots/explore.png)
![Insights](docs/screenshots/insights.png)
![Search](docs/screenshots/search.png)

### The PDF report (pages 2-5 of a generated report)

![PDF report preview](docs/screenshots/report.png)

## Architecture

```mermaid
flowchart LR
  U[Browser<br/>React 19 + TanStack Start] -- "/api (same origin)" --> A[Express API]
  A -- "tree, files (raw + REST)" --> G[(GitHub)]
  A -- "line-numbered context" --> L[(Groq LLM)]
  A --> E[Evidence engine<br/>language-agnostic static analysis]
  E --> P[PDFKit report renderer]
  subgraph one container
    U
    A
    E
    P
  end
```

- **Frontend** (`src/`): React 19, TanStack Start/Router, Tailwind, shadcn/ui. Server-rendered, hydrated in the browser.
- **API** (`server/`): Express. `services/github.service.js` (GitHub access, search, context selection),
  `services/lens-groq.service.js` + `groq-client.service.js` (LLM calls), `services/report-evidence.service.js` +
  `pdf-report.service.js` (report).
- **Single container**: `server/start.js` runs the frontend on an internal port and the API on `$PORT`, proxying non-`/api` traffic.

## Quick start

**Docker (recommended):**

```bash
cp .env.example server/.env        # set GROQ_API_KEY and GITHUB_TOKEN
docker compose up --build          # -> http://localhost:5000
```

**Local development:**

```bash
npm install --legacy-peer-deps && npm --prefix server install
cp .env.example server/.env
npm run server                     # API      -> http://localhost:5000
npm run dev                        # frontend -> http://localhost:5173
```

**Verify your setup** (checks GitHub, Groq key + models and runs the real Lens Agent on a sample repo):

```bash
npm --prefix server run doctor
```

Accepted inputs: `https://github.com/owner/repo`, `.../tree/<branch>`, `github.com/owner/repo`, `owner/repo`, `.git` and SSH URLs.

Deployment guides (Render, Railway, Fly.io, Cloud Run, VPS, split hosting) are in [DEPLOYMENT.md](DEPLOYMENT.md).

## Configuration

Every option is documented in [`.env.example`](.env.example). The essentials:

| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` | Enables the Lens Agent and AI-assisted report text. Server-side only; never sent to the browser or logged. |
| `GITHUB_TOKEN` | Recommended: GitHub allows 60 anonymous requests/hour/IP; a token gives 5,000 and enables private repos. |
| `GROQ_LENS_MODEL`, `GROQ_PDF_MODEL` | Models (with automatic fallback; Groq retires models over time). |
| `VITE_API_BASE_URL` | Only when the API is on a different origin. |

## API

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/github/analyze` | `{ url, branch? }` -> repository metadata, file tree, statistics |
| `GET` | `/api/github/file?owner&repo&path&branch?` | File content |
| `GET` | `/api/github/search?owner&repo&q&branch?` | Path and content search |
| `POST` | `/api/github/ask` | `{ owner, repo, question, sessionId, history, branch? }` -> `{ answer, sources[] }` |
| `GET` | `/api/github/insights?owner&repo&branch?` | Health score, composition, tech stack, how to run |
| `GET` | `/api/github/report.pdf?owner&repo&branch?` | 10-page PDF report |
| `GET` | `/api/health`, `/api/ready` | Liveness / readiness (no secrets) |

Errors are JSON `{ success: false, error }` with meaningful status codes (400, 404, 413, 422, 429, 503...).

## Design decisions

- **Accuracy over fluency.** The Lens Agent only sees excerpts the server selected, with real line numbers; citations the
  model invents are dropped. The report separates *verified in source* from *only documented* (e.g. README claims).
- **No per-repo hardcoding.** Query understanding, technology detection and feature extraction are table- and pattern-based
  and tested on Go, Rust, Java, Ruby, PHP, Python, JS/TS, docs-only and 3,000-file repositories.
- **Graceful degradation.** No key, an invalid key, a retired model or an unusable answer never produce a dead end: the Lens Agent falls back to retrieval-only answers with the relevant files and lines.
- **Resilient LLM layer.** Model fallback chain, JSON-mode recovery, automatic context shrinking on token-limit errors, and
  precise error codes surfaced to the user.
- **API-quota friendly.** File contents are read from `raw.githubusercontent.com`, the tree is cached with a bounded TTL
  cache, and truncated listings are rebuilt directory by directory.
- **Production hardening.** Rate limits, concurrency caps for expensive endpoints, security headers, request ids,
  secret-redacting JSON logs, health/readiness probes, graceful shutdown, non-root container.

## Testing

```bash
npm test             # backend (49) + frontend (26) tests; no network or API keys needed
npm run lint && npm run typecheck && npm run build:node
```

The backend suite runs against an in-memory fake of GitHub and Groq (`server/test/helpers.js`), covering URL parsing, the
Groq failure modes (retired model, JSON-mode failure, oversized prompt, empty output), search and context selection,
PDF generation (including page count), rate limiting, concurrency gates, the reverse proxy and the HTTP API.
CI also builds the Docker image and smoke-tests the running container.

## Project structure

```
src/                     React app (routes, components/lensrepo, lib/lensrepo-data.ts = API client)
server/
  server.js              Express app, routes, error mapping, graceful shutdown
  start.js               production launcher (frontend + API in one container)
  config.js              validated environment configuration
  services/              github, Groq client, Lens Agent, report evidence engine, PDF renderer
  middleware/, utils/    rate limits, request context, logger, URL parser, reverse proxy
  test/                  backend tests + in-memory GitHub/Groq fakes
Dockerfile, docker-compose.yml, render.yaml, .github/workflows/ci.yml
```

## Troubleshooting

| Message | Cause / fix |
| --- | --- |
| *Invalid API configuration: GROQ_API_KEY is not set / was rejected* | Set a valid key and restart the backend. |
| *The configured Groq model is unavailable or retired* | Update `GROQ_*_MODEL` (<https://console.groq.com/docs/models>). |
| *GitHub API rate limit exceeded* | Set `GITHUB_TOKEN`, or wait until the reset time shown. |
| *Repository not found* | Check the URL; private repositories need a `GITHUB_TOKEN` with access. |
| *Branch not found* | The branch in the URL does not exist; omit it to use the default branch. |

## License

[MIT](LICENSE)
