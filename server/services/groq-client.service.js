const GROQ_API = "https://api.groq.com/openai/v1/chat/completions";
const MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8000;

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
    .slice(0, 300);
}

function retryAfterMs(response, data) {
  const header = response.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const retryAfter = data?.error?.retry_after ?? data?.error?.retryAfter;
  if (typeof retryAfter === "number") return Math.min(RETRY_MAX_DELAY_MS, Math.max(0, retryAfter * 1000));
  return null;
}

function retryDelayMs(attempt, retryAfter) {
  if (retryAfter !== null) return Math.min(RETRY_MAX_DELAY_MS, retryAfter);
  const exponential = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * (2 ** (attempt - 1)));
  return Math.round(exponential * (0.75 + Math.random() * 0.5));
}

function isTransientStatus(status) {
  return [408, 409, 429, 500, 502, 503, 504].includes(status);
}

async function requestGroq({
  messages,
  model,
  timeoutMs,
  temperature = 0.1,
  maxTokens = 2200,
  responseFormat = "json_object",
  feature = "Groq"
}) {
  if (!process.env.GROQ_API_KEY) {
    throw new GroqError("Groq API key is not configured", {
      code: "MISSING_API_KEY",
      stage: "configuration",
      retryable: false
    });
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response;

    try {
      response = await fetch(GROQ_API, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`
        },
        body: JSON.stringify({
          model,
          temperature,
          max_tokens: maxTokens,
          response_format: { type: responseFormat },
          messages
        }),
        signal: controller.signal
      });
    } catch (error) {
      const timeoutError = error.name === "AbortError";
      const groqError = new GroqError(timeoutError ? `${feature} request timed out` : `Unable to reach Groq for ${feature}`, {
        code: timeoutError ? "TIMEOUT" : "NETWORK_ERROR",
        stage: "network",
        retryable: true,
        attempt: attempt + 1
      });
      if (attempt === MAX_RETRIES) throw groqError;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt + 1, null)));
      continue;
    } finally {
      clearTimeout(timeout);
    }

    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message = providerMessage(data);
      const groqError = new GroqError(
        response.status === 401 || response.status === 403
          ? "Groq API key is invalid or unauthorized"
          : response.status === 429
            ? `${feature} is rate limited`
            : response.status >= 500
              ? "Groq is temporarily unavailable"
              : `Groq rejected the ${feature} request`,
        {
          status: response.status,
          code: response.status === 429 ? "RATE_LIMIT" : response.status >= 500 ? "SERVICE_UNAVAILABLE" : `HTTP_${response.status}`,
          providerMessage: message,
          stage: "request",
          retryable: isTransientStatus(response.status),
          retryAfterMs: retryAfterMs(response, data),
          attempt: attempt + 1
        }
      );
      if (!groqError.retryable || attempt === MAX_RETRIES) throw groqError;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt + 1, groqError.retryAfterMs)));
      continue;
    }

    const content = data?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) {
      throw new GroqError(`Groq returned an empty ${feature} response`, {
        code: "EMPTY_RESPONSE",
        stage: "response",
        retryable: false,
        attempt: attempt + 1
      });
    }
    return content.trim();
  }

  throw new GroqError("Groq request failed", {
    code: "RETRY_EXHAUSTED",
    stage: "request",
    retryable: false
  });
}

module.exports = { GroqError, requestGroq, safeProviderMessage };
