# Contributing

Thanks for helping improve LensRepo.

## Setup

```bash
npm install --legacy-peer-deps && npm --prefix server install
cp .env.example server/.env
npm run server   # API on :5000
npm run dev      # frontend on :5173
```

Node 22 is recommended (`.nvmrc`).

## Before opening a pull request

```bash
npm run lint
npm run typecheck
npm test            # backend tests, no network or API keys needed
npm run build:node  # production build
```

CI runs the same checks plus a Docker build and smoke test.

## Guidelines

- Keep the backend free of repository-specific logic: detection must work for any repository.
- Add a test with every bug fix or feature. `server/test/helpers.js` provides an in-memory fake of GitHub and Groq.
- Never log, return or commit secrets. Do not weaken the rate limits, input validation or error mapping.
- UI components live in `src/components/lensrepo`; `src/components/ui` is generated shadcn/ui code.
- Formatting is enforced by Prettier through ESLint (`npm run format` fixes it).
