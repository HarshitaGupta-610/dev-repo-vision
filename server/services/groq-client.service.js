const GROQ_API = process.env.GROQ_API_URL || "https://api.groq.com/openai/v1/chat/completions";
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8000;
// Never sleep longer than this for a provider-requested retry; surface a rate-limit error instead.
const RETRY_AFTER_GIVE_UP_MS = 15000;

// Models Groq has shut down. Configured values pointing at these are replaced automatically so a stale
// .env does not turn every request into a 404. Source: console.groq.com/docs/deprecations
const RETIRED_MODELS = new Set([
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
  "qwen/qwen3-32b",
  "qwen/qwen3.6-27b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
  "moonshotai/kimi-k2-instruct-0905",
  "mixtral-8x7b-32768",
  "llama3-70b-8192",
  "llama3-8b-8192",
  "gemma2-9b-it",
]);
const DEFAULT_LENS_MODEL = "openai/gpt-oss-120b";
const DEFAULT_PDF_MODEL = "openai/gpt-oss-20b";

class GroqError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "GroqError";
    Object.assign(this, details);
  }
}

function providerMessage(data) {
  return typeof data?.error?.message === "string"
    ? data.error.message.slice(0, 300)
    : "No provider message";
}

function safeProviderMessage(message) {
  return String(message)
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(?:key|token)\s*[:=]\s*[^\s,]+/gi, "[redacted]")
    .replace(/gsk_[A-Za-z0-9_-]+/gi, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 300);
}

function retryAfterMs(response, data) {
  const header = response.headers?.get?.("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const retryAfter = data?.error?.retry_after ?? data?.error?.retryAfter;
  if (typeof retryAfter === "number") return Math.max(0, retryAfter * 1000);
  // Groq often reports "Please try again in 1.2s" / "in 2m3.4s" only in the message text.
  const text = typeof data?.error?.message === "string" ? data.error.message : "";
  const match = text.match(/try again in (?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i);
  if (match && (match[1] || match[2])) {
    return Math.round((Number(match[1] || 0) * 60 + Number(match[2] || 0)) * 1000);
  }
  return null;
}

function retryDelayMs(attempt, retryAfter) {
  if (retryAfter !== null && retryAfter !== undefined)
    return Math.min(RETRY_MAX_DELAY_MS, retryAfter + 100);
  const exponential = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** (attempt - 1));
  return Math.round(exponential * (0.75 + Math.random() * 0.5));
}

function isTransientStatus(status) {
  return [408, 409, 429, 500, 502, 503, 504].includes(status);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isReasoningModel(model) {
  return /gpt-oss|qwen3|deepseek-r1/i.test(model);
}

function isGptOss(model) {
  return /gpt-oss/i.test(model);
}

/** Models to try, in order, without duplicates and without models Groq has already retired. */
function buildModelChain(primary, fallbacks = []) {
  const chain = [];
  for (const candidate of [primary, ...fallbacks]) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const model = candidate.trim();
    if (RETIRED_MODELS.has(model) || chain.includes(model)) continue;
    chain.push(model);
  }
  return chain;
}

function isModelUnavailable(status, data) {
  const code = String(data?.error?.code || "");
  const message = String(data?.error?.message || "");
  return (
    status === 404 ||
    /model_(not_found|decommissioned|terminated)/i.test(code) ||
    (/decommissioned|does not exist|not found|no longer supported|has been shut down/i.test(
      message,
    ) &&
      /model/i.test(message))
  );
}

function isJsonValidateFailure(status, data) {
  return (
    status === 400 &&
    /json_validate_failed/i.test(String(data?.error?.code || data?.error?.message || ""))
  );
}

function isRequestTooLarge(status, data) {
  const message = String(data?.error?.message || "");
  return (
    status === 413 ||
    /request too large|reduce your message size|context length|maximum context/i.test(message) ||
    (status === 429 && /request too large/i.test(message))
  );
}

/** Reasoning models put thoughts in <think> blocks on some configurations; remove them. */
function stripReasoning(text) {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

/**
 * Extract a JSON object from model output that may be fenced, prefixed by prose,
 * truncated, or contain trailing commas. Returns null when nothing usable exists.
 */
function parseJsonLoose(raw) {
  if (typeof raw !== "string") return null;
  const text = stripReasoning(raw);
  const candidates = [text];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) candidates.push(fenced[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(text.slice(first, last + 1));

  for (const candidate of candidates) {
    for (const variant of [candidate, candidate.replace(/,\s*([}\]])/g, "$1")]) {
      try {
        const parsed = JSON.parse(variant);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
        // try next candidate
      }
    }
  }
  return null;
}

function buildBody({ model, messages, temperature, maxTokens, responseFormat, jsonMode }) {
  const body = {
    model,
    temperature,
    messages,
  };
  // Reasoning models spend completion tokens on hidden reasoning before the visible answer. Without
  // headroom and a low effort setting the visible content can come back empty (finish_reason: length).
  if (isReasoningModel(model)) {
    body.max_completion_tokens = Math.max(maxTokens, 4096);
    if (isGptOss(model)) {
      body.reasoning_effort = "low";
      body.include_reasoning = false;
    }
  } else {
    body.max_tokens = maxTokens;
  }
  if (jsonMode && responseFormat) body.response_format = { type: responseFormat };
  return body;
}

async function requestGroq({
  messages,
  model,
  fallbackModels = [],
  timeoutMs,
  temperature = 0.1,
  maxTokens = 2200,
  responseFormat = "json_object",
  feature = "Groq",
}) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new GroqError("Groq API key is not configured", {
      code: "MISSING_API_KEY",
      stage: "configuration",
      retryable: false,
    });
  }

  const chain = buildModelChain(model, fallbackModels);
  if (chain.length === 0) chain.push(DEFAULT_LENS_MODEL);

  let jsonMode = Boolean(responseFormat);
  let lastError = null;

  for (let modelIndex = 0; modelIndex < chain.length; modelIndex += 1) {
    const activeModel = chain[modelIndex];
    let attempt = 0;

    while (attempt <= MAX_RETRIES) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      let response;

      try {
        response = await fetch(GROQ_API, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildBody({
              model: activeModel,
              messages,
              temperature,
              maxTokens,
              responseFormat,
              jsonMode,
            }),
          ),
          signal: controller.signal,
        });
      } catch (error) {
        const timeoutError = error.name === "AbortError";
        lastError = new GroqError(
          timeoutError ? `${feature} request timed out` : `Unable to reach Groq for ${feature}`,
          {
            code: timeoutError ? "TIMEOUT" : "NETWORK_ERROR",
            stage: "network",
            retryable: true,
            attempt: attempt + 1,
            model: activeModel,
          },
        );
        if (attempt >= MAX_RETRIES) throw lastError;
        attempt += 1;
        await sleep(retryDelayMs(attempt, null));
        continue;
      } finally {
        clearTimeout(timeout);
      }

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        const message = providerMessage(data);
        const status = response.status;

        // The model was retired or does not exist: move on to the next configured model.
        if (isModelUnavailable(status, data) && modelIndex < chain.length - 1) {
          lastError = new GroqError(`Groq model ${activeModel} is unavailable`, {
            status,
            code: "MODEL_UNAVAILABLE",
            providerMessage: message,
            stage: "request",
            retryable: false,
            model: activeModel,
          });
          break;
        }

        // JSON mode rejected the output. Use the failed generation if it is parseable, else retry once
        // without response_format and rely on tolerant parsing.
        if (isJsonValidateFailure(status, data)) {
          const failed = data?.error?.failed_generation;
          if (typeof failed === "string" && parseJsonLoose(failed)) return failed.trim();
          if (jsonMode) {
            jsonMode = false;
            continue;
          }
        }

        const tooLarge = isRequestTooLarge(status, data);
        const groqError = new GroqError(
          status === 401 || status === 403
            ? "Groq API key is invalid or unauthorized"
            : tooLarge
              ? `${feature} request is too large for the model's limits`
              : status === 429
                ? `${feature} is rate limited`
                : isModelUnavailable(status, data)
                  ? `Groq model ${activeModel} is unavailable`
                  : status >= 500
                    ? "Groq is temporarily unavailable"
                    : `Groq rejected the ${feature} request`,
          {
            status,
            code: tooLarge
              ? "REQUEST_TOO_LARGE"
              : status === 401 || status === 403
                ? "INVALID_API_KEY"
                : status === 429
                  ? "RATE_LIMIT"
                  : isModelUnavailable(status, data)
                    ? "MODEL_UNAVAILABLE"
                    : status >= 500
                      ? "SERVICE_UNAVAILABLE"
                      : `HTTP_${status}`,
            providerMessage: message,
            stage: "request",
            retryable: !tooLarge && isTransientStatus(status),
            retryAfterMs: retryAfterMs(response, data),
            attempt: attempt + 1,
            model: activeModel,
          },
        );
        lastError = groqError;

        const waitMs = groqError.retryAfterMs;
        const tooLongToWait =
          waitMs !== null && waitMs !== undefined && waitMs > RETRY_AFTER_GIVE_UP_MS;
        if (!groqError.retryable || attempt >= MAX_RETRIES || tooLongToWait) throw groqError;
        attempt += 1;
        await sleep(retryDelayMs(attempt, waitMs));
        continue;
      }

      const choice = data?.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== "string" || !stripReasoning(content)) {
        // Reasoning ate the whole budget, or the provider returned nothing. Try the next model once.
        lastError = new GroqError(`Groq returned an empty ${feature} response`, {
          code: "EMPTY_RESPONSE",
          stage: "response",
          retryable: false,
          attempt: attempt + 1,
          model: activeModel,
          finishReason: choice?.finish_reason || null,
        });
        if (modelIndex < chain.length - 1) break;
        throw lastError;
      }
      return stripReasoning(content);
    }
  }

  throw (
    lastError ||
    new GroqError("Groq request failed", {
      code: "RETRY_EXHAUSTED",
      stage: "request",
      retryable: false,
    })
  );
}

module.exports = {
  GroqError,
  requestGroq,
  safeProviderMessage,
  parseJsonLoose,
  buildModelChain,
  DEFAULT_LENS_MODEL,
  DEFAULT_PDF_MODEL,
};
