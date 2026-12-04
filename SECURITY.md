# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's
[private vulnerability reporting](../../security/advisories/new) on this repository, or contact the maintainer directly.
Include steps to reproduce and the affected version/commit. You can expect an acknowledgement within a few days.

## Design notes relevant to security

- `GROQ_API_KEY` and `GITHUB_TOKEN` are read only by the API process, are stripped from the frontend process
  environment, and are redacted from logs. They must never be committed; `.env` files are git-ignored.
- Only `github.com` repositories are accepted; owner, repository, branch and file-path inputs are validated, and the
  GitHub/Groq endpoints are fixed by server configuration, not by request data.
- Repository content is treated as untrusted data when it is sent to the language model, and every file/line the model
  cites is verified against the context that was actually sent.
- Rate limits and concurrency caps protect the expensive endpoints; see `DEPLOYMENT.md`.
- Run the container with the provided hardening (`--read-only`, `--cap-drop ALL`, non-root user).
