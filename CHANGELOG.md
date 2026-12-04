# Changelog

## Unreleased - production-ready release

### Added
- Single-container deployment (Dockerfile, docker-compose, Render blueprint, GitHub Actions CI) and `DEPLOYMENT.md`.
- Production hardening: security headers, per-IP rate limits, concurrency caps, request IDs, structured redacted logs,
  `/api/health` + `/api/ready`, graceful shutdown, compression.
- 10-page PDF report: About, Technology stack, Architecture, How it works, Structure, Features, Implementation,
  Analysis & limitations, Conclusion; auto-fit for large repositories.
- Language-agnostic evidence engine (JS/TS, Python, Go, Rust, Java/Kotlin, Ruby, PHP, C/C++, docs and data repos).
- Shareable deep links (`?repo=owner/name`) and a recent-repositories list.
- Huge-monorepo support (directory-by-directory tree rebuild) and branch names containing `/`.
- Backend test suite (45 tests, in-memory GitHub/Groq fake) and frontend unit tests (25, Vitest).
- One-click example repositories on the landing page; README with screenshots, architecture diagram and API reference; MIT license.

- Insights tab and API (`/api/github/insights`): health score, composition, tech stack, how to run, largest files; health checklist also appears in the PDF.
- Lens Agent graceful degradation to retrieval-only answers when the model is unavailable.
- `npm --prefix server run doctor`: verifies GitHub, Groq key/models and the Lens Agent end to end, with fixes.

### Fixed
- Lens Agent failed by default: `llama-3.3-70b-versatile` was retired by Groq (2026-08-16). Model fallback, reasoning-model
  parameters, JSON-mode recovery and oversized-prompt shrinking added.
- URLs such as `.../tree/main` were rejected; many other URL forms now accepted.
- Analysis screen raced the real request and could open the workspace with stale data.
- Hardcoded repository-specific search/PDF heuristics removed; context selection and citations made accurate.
- PDF layout bugs (overlaps, bold bleed, footer collisions, invisible text) and misclassification of libraries.
- Frontend: hardcoded API URL and header stats, broken GitHub links, download cancellation, syntax-highlighter bug.
