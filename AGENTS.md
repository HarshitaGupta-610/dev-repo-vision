<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

## Project architecture

- Keep LensRepo's backend-ready demo operations in `src/lib/lensrepo-data.ts`; UI components consume the same async boundary future APIs will use.

## Groq configuration

Set `GROQ_API_KEY` in `server/.env`. A `.env.example` at the repository root documents the supported variables.

- `GROQ_LENS_MODEL` controls the Lens Agent model.
- `GROQ_PDF_MODEL` controls repository PDF analysis.
- `GROQ_LENS_TIMEOUT_MS` and `GROQ_PDF_TIMEOUT_MS` control request timeouts.

Never commit API keys or overwrite an existing local `.env` file.
