/**
 * Graceful degradation for the Lens Agent: when the language model is unavailable (no key, invalid key, retired model,
 * unusable output) the user still gets the most relevant places in the repository instead of an error page.
 */
const DEGRADABLE_CODES = new Set([
  "MISSING_API_KEY",
  "INVALID_API_KEY",
  "MODEL_UNAVAILABLE",
  "EMPTY_RESPONSE",
  "EMPTY_ANSWER",
  "MALFORMED_RESPONSE",
  "SERVICE_UNAVAILABLE",
  "NETWORK_ERROR",
]);

const REASONS = {
  MISSING_API_KEY: "no GROQ_API_KEY is configured on the server",
  INVALID_API_KEY: "the configured Groq API key was rejected",
  MODEL_UNAVAILABLE: "the configured Groq model is unavailable or retired",
  EMPTY_RESPONSE: "the model returned no usable answer",
  EMPTY_ANSWER: "the model returned no usable answer",
  MALFORMED_RESPONSE: "the model returned an unreadable answer",
  SERVICE_UNAVAILABLE: "Groq is temporarily unavailable",
  NETWORK_ERROR: "Groq could not be reached",
};

function canDegrade(error) {
  return Boolean(error && DEGRADABLE_CODES.has(error.code));
}

function lineAt(content, line) {
  return line ? (content.split("\n")[line - 1] || "").trim().slice(0, 200) : "";
}

/** Builds an answer from the already-selected context: files, matching lines and their snippets. */
function buildRetrievalAnswer(question, context, reasonCode) {
  const reason = REASONS[reasonCode] || "the AI model is unavailable";
  const lines = [
    `AI answers are unavailable right now (${reason}), so here are the most relevant places in this repository for "${question.trim().slice(0, 120)}":`,
    "",
  ];
  const sources = [];
  for (const file of context.files.slice(0, 5)) {
    const matched = file.lines.slice(0, 3);
    const first = matched[0] || null;
    lines.push(
      `- ${file.path}${first ? ` (line ${first})` : ""} - ${file.evidence === "documentation" ? "documentation" : "source code"}`,
    );
    for (const line of matched) {
      const snippet = lineAt(file.content, line);
      if (snippet) lines.push(`    line ${line}: ${snippet}`);
    }
    sources.push({ path: file.path, line: first, snippet: lineAt(file.content, first) });
  }
  lines.push("", "Open the cited files in the explorer to read them in full.");
  return { answer: lines.join("\n"), sources, mode: "retrieval" };
}

module.exports = { buildRetrievalAnswer, canDegrade };
