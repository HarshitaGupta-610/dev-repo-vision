const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const compression = require("compression");
const config = require("./config");
const logger = require("./utils/logger");
const { requestContext } = require("./middleware/request-context");
const {
  generalLimiter,
  askLimiter,
  reportLimiter,
  concurrencyGate,
} = require("./middleware/limits");
const { createWebProxy } = require("./utils/web-proxy");

const { parseGitHubUrl } = require("./utils/github-url");
const {
  analyzeRepository,
  getRepositoryFile,
  searchRepository,
  getRepositoryContext,
  getRepositoryReportData,
} = require("./services/github.service");
const { generatePdfReport } = require("./services/pdf-report.service");
const { buildInsights } = require("./services/insights.service");
const { buildRetrievalAnswer, canDegrade } = require("./services/retrieval-answer.service");
const { askGroq, GroqError } = require("./services/lens-groq.service");
const { safeProviderMessage } = require("./services/groq-client.service");

const app = express();
const pendingLensRequests = new Map();
const startedAt = Date.now();

app.disable("x-powered-by");
app.set("trust proxy", config.trustProxy);
app.use(requestContext);
// CSP is left to the frontend host: the SSR pages use inline hydration scripts. Everything else is helmet's default.
app.use(
  helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }),
);
app.use(compression());
app.use(
  cors(
    config.corsOrigins.length
      ? { origin: config.corsOrigins, exposedHeaders: ["Content-Disposition", "X-Request-Id"] }
      : { exposedHeaders: ["Content-Disposition", "X-Request-Id"] },
  ),
);
app.use("/api", (req, res, next) => {
  // API responses depend on live GitHub state and must not be cached by intermediaries.
  res.set("Cache-Control", "no-store");
  next();
});
app.use("/api", generalLimiter());
app.use(express.json({ limit: "200kb" }));
app.use((error, req, res, next) => {
  if (
    error &&
    (error.type === "entity.parse.failed" ||
      (error instanceof SyntaxError && error.status === 400 && "body" in error))
  ) {
    return res.status(400).json({ success: false, error: "Request body must contain valid JSON" });
  }
  if (error && error.type === "entity.too.large") {
    return res.status(413).json({ success: false, error: "Request body is too large" });
  }
  return next(error);
});

/** Maps service-layer errors to an HTTP status and a message that is safe to show to users. */
function describeError(error, fallback) {
  const message = typeof error?.message === "string" ? error.message : "";

  if (error instanceof GroqError || error?.name === "GroqError") {
    switch (error.code) {
      case "MISSING_API_KEY":
        return {
          status: 503,
          error: "Invalid API configuration: GROQ_API_KEY is not set on the backend.",
        };
      case "INVALID_API_KEY":
        return {
          status: 503,
          error:
            "Invalid API configuration: the Groq API key was rejected. Check GROQ_API_KEY on the backend.",
        };
      case "MODEL_UNAVAILABLE":
        return {
          status: 503,
          error:
            "The configured Groq model is unavailable or retired. Update GROQ_LENS_MODEL / GROQ_PDF_MODEL (e.g. openai/gpt-oss-120b).",
        };
      case "RATE_LIMIT":
        return {
          status: 429,
          error: "Temporary Groq rate limit. Please wait a moment before trying again.",
        };
      case "REQUEST_TOO_LARGE":
        return {
          status: 413,
          error:
            "That question needed more repository context than Groq allows for this account. Try a narrower question.",
        };
      case "TIMEOUT":
        return { status: 504, error: "The Groq request took too long. Please try again." };
      case "SERVICE_UNAVAILABLE":
      case "NETWORK_ERROR":
        return { status: 503, error: "Groq is temporarily unavailable. Please try again." };
      case "EMPTY_RESPONSE":
      case "EMPTY_ANSWER":
      case "MALFORMED_RESPONSE":
        return { status: 502, error: "Groq returned no usable answer. Please try again." };
      default:
        return { status: 502, error: fallback };
    }
  }

  if (message === "Repository not found") {
    return {
      status: 404,
      error:
        "Repository not found. Check the URL; if the repository is private, the server needs a GITHUB_TOKEN with access to it.",
    };
  }
  if (message === "Branch not found")
    return {
      status: 404,
      error: "Branch not found. Check the branch name, or omit it to use the default branch.",
    };
  if (message === "File not found") return { status: 404, error: "File not found" };
  if (message === "Repository is empty") return { status: 422, error: "This repository is empty" };
  if (message === "Path is a directory") return { status: 400, error: message };
  if (message.startsWith("Invalid ")) return { status: 400, error: message };
  if (message === "GitHub API rate limit exceeded") {
    return {
      status: 429,
      error: `GitHub API rate limit exceeded${error.hint ? `. ${error.hint}` : ""}`,
      resetAt: error.resetAt,
    };
  }
  if (message === "Repository is inaccessible")
    return { status: 403, error: "This repository is private or inaccessible" };
  if (message === "GitHub authentication failed")
    return {
      status: 502,
      error:
        "GitHub rejected the configured GITHUB_TOKEN. Remove or replace it in the backend environment.",
    };
  if (message === "Unable to reach GitHub")
    return {
      status: 502,
      error: "Unable to reach GitHub. Check your network connection and try again.",
    };
  if (message === "File is too large to display") return { status: 413, error: message };
  if (message.includes("binary or unsupported")) return { status: 415, error: message };
  return { status: 500, error: fallback };
}

function sendError(res, error, fallback, label) {
  if (error instanceof GroqError || error?.name === "GroqError") {
    logger.error(`${label} Groq error`, {
      stage: error.stage || "unknown",
      status: error.status || null,
      code: error.code || "UNKNOWN",
      model: error.model || null,
      message: safeProviderMessage(error.providerMessage || error.message),
      attempt: error.attempt || null,
    });
  } else {
    logger.error(`${label} error`, {
      message: safeProviderMessage(error?.message || String(error)),
    });
  }
  const { status, error: message, resetAt } = describeError(error, fallback);
  return res
    .status(status)
    .json({ success: false, error: message, ...(resetAt ? { resetAt } : {}) });
}

// Liveness: the process is up. Cheap and dependency-free so orchestrators can poll it frequently.
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    service: "LensRepo backend",
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    groqConfigured: Boolean(process.env.GROQ_API_KEY),
    githubTokenConfigured: Boolean(process.env.GITHUB_TOKEN),
  });
});

// Readiness: reports degraded capabilities without exposing any secret values.
app.get("/api/ready", (req, res) => {
  const capabilities = {
    repositoryAnalysis: true,
    lensAgent: Boolean(process.env.GROQ_API_KEY),
    aiReportAnalysis: Boolean(process.env.GROQ_API_KEY),
    privateRepositories: Boolean(process.env.GITHUB_TOKEN),
  };
  res.json({
    status: "ready",
    environment: config.env,
    capabilities,
    warnings: [
      ...(capabilities.lensAgent
        ? []
        : [
            "GROQ_API_KEY is not set: Lens Agent is disabled and PDF reports use deterministic analysis only.",
          ]),
      ...(capabilities.privateRepositories
        ? []
        : [
            "GITHUB_TOKEN is not set: GitHub allows only 60 API requests per hour and private repositories are unavailable.",
          ]),
    ],
  });
});

app.get(
  "/api/github/report.pdf",
  reportLimiter(),
  concurrencyGate(config.concurrency.report, "report"),
  async (req, res) => {
    const { owner, repo, branch } = req.query;
    if (
      typeof owner !== "string" ||
      typeof repo !== "string" ||
      (branch !== undefined && typeof branch !== "string")
    ) {
      return res.status(400).json({ success: false, error: "Owner and repository are required" });
    }

    try {
      const reportData = await getRepositoryReportData(owner, repo, branch || undefined);
      const pdf = await generatePdfReport(reportData);
      const filename = `${reportData.repository.name || "repository"}-lensrepo-report.pdf`.replace(
        /[^A-Za-z0-9._-]+/g,
        "-",
      );
      res.set({
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": pdf.length,
        "Cache-Control": "no-store",
      });
      return res.send(pdf);
    } catch (error) {
      return sendError(res, error, "Unable to generate the repository PDF report", "PDF report");
    }
  },
);

app.post("/api/github/analyze", async (req, res) => {
  const { url, branch: requestedBranch } = req.body || {};

  if (!url) {
    return res.status(400).json({ success: false, error: "GitHub repository URL is required" });
  }

  const repository = parseGitHubUrl(url);
  if (!repository) {
    return res.status(400).json({ success: false, error: "Invalid GitHub repository URL" });
  }

  try {
    const result = await analyzeRepository(
      repository.owner,
      repository.repo,
      typeof requestedBranch === "string" && requestedBranch ? requestedBranch : repository.branch,
      typeof requestedBranch === "string" && requestedBranch ? [] : repository.refCandidates || [],
    );
    return res.json({ success: true, message: "Repository analyzed successfully", ...result });
  } catch (error) {
    return sendError(res, error, "Failed to analyze repository", "Analyze");
  }
});

async function handleRepositoryFile(req, res) {
  const source = req.method === "GET" ? req.query : req.body || {};
  const { owner, repo, path: filePath, branch } = source;

  if (
    !owner ||
    !repo ||
    !filePath ||
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    typeof filePath !== "string" ||
    (branch !== undefined && typeof branch !== "string")
  ) {
    return res
      .status(400)
      .json({ success: false, error: "Owner, repository, and file path are required" });
  }

  try {
    const file = await getRepositoryFile(owner, repo, filePath, branch || undefined);
    return res.json({ success: true, file });
  } catch (error) {
    return sendError(res, error, "Failed to fetch repository file", "File");
  }
}

app.get("/api/github/file", handleRepositoryFile);
app.post("/api/github/file", handleRepositoryFile);

app.get(
  "/api/github/insights",
  concurrencyGate(config.concurrency.report, "insights"),
  async (req, res) => {
    const { owner, repo, branch } = req.query;
    if (
      typeof owner !== "string" ||
      typeof repo !== "string" ||
      (branch !== undefined && typeof branch !== "string")
    ) {
      return res.status(400).json({ success: false, error: "Owner and repository are required" });
    }
    try {
      return res.json({
        success: true,
        insights: await buildInsights(owner, repo, branch || undefined),
      });
    } catch (error) {
      return sendError(res, error, "Failed to compute repository insights", "Insights");
    }
  },
);

app.get("/api/github/search", async (req, res) => {
  const { owner, repo, q, branch } = req.query;

  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    typeof q !== "string" ||
    (branch !== undefined && typeof branch !== "string")
  ) {
    return res
      .status(400)
      .json({ success: false, error: "Owner, repository, and search query are required" });
  }

  try {
    const result = await searchRepository(owner, repo, q, branch || undefined);
    return res.json({ success: true, ...result });
  } catch (error) {
    return sendError(res, error, "Failed to search repository", "Search");
  }
});

function snippetAt(content, line) {
  return line ? (content.split("\n")[line - 1] || "").trim().slice(0, 240) : "";
}

function boundHistory(history) {
  const bounded = history
    .filter(
      (message) =>
        message &&
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string" &&
        message.content.trim().length > 0,
    )
    .slice(-8)
    .map((message) => ({ role: message.role, content: message.content.trim().slice(0, 2000) }))
    .filter(
      (message, index, list) =>
        index === 0 ||
        message.role !== list[index - 1].role ||
        message.content !== list[index - 1].content,
    );
  let characters = 0;
  return bounded
    .reverse()
    .filter((message) => {
      if (characters + message.content.length > 10000) return false;
      characters += message.content.length;
      return true;
    })
    .reverse();
}

app.post(
  "/api/github/ask",
  askLimiter(),
  concurrencyGate(config.concurrency.ask, "Lens Agent"),
  async (req, res) => {
    const { owner, repo, question, branch, sessionId, history } = req.body || {};

    if (
      typeof owner !== "string" ||
      typeof repo !== "string" ||
      typeof question !== "string" ||
      question.trim().length < 3 ||
      typeof sessionId !== "string" ||
      !/^[A-Za-z0-9_-]{8,100}$/.test(sessionId) ||
      !Array.isArray(history) ||
      (branch !== undefined && typeof branch !== "string")
    ) {
      return res
        .status(400)
        .json({ success: false, error: "Owner, repository, and question are required" });
    }

    try {
      const limitedHistory = boundHistory(history);
      const requestKey = `${sessionId}:${owner}/${repo}@${branch || ""}`;
      const requestFingerprint = JSON.stringify({ question, history: limitedHistory });
      const pending = pendingLensRequests.get(requestKey);
      if (pending && pending.fingerprint !== requestFingerprint) {
        return res.status(409).json({
          success: false,
          error: "Another Lens Agent request is already in progress for this chat session.",
        });
      }

      let request = pending?.promise;
      if (!request) {
        request = (async () => {
          const context = await getRepositoryContext(
            owner,
            repo,
            question,
            branch || undefined,
            limitedHistory,
          );
          if (context.files.length === 0) {
            return {
              success: true,
              answer:
                "I could not find enough relevant source context to answer that reliably. Try naming a file, folder, function, or technology used by the repository.",
              sources: [],
            };
          }

          let result;
          let mode = "ai";
          try {
            if (!process.env.GROQ_API_KEY) {
              const missing = new GroqError("Groq API key is not configured", {
                code: "MISSING_API_KEY",
              });
              throw missing;
            }
            result = await askGroq(question, context, limitedHistory);
          } catch (error) {
            // The model is unavailable: answer from retrieval alone rather than failing the request.
            if (!canDegrade(error)) throw error;
            logger.warn("Lens Agent degraded to retrieval-only answer", {
              code: error.code,
              id: req.id,
            });
            return { success: true, ...buildRetrievalAnswer(question, context, error.code) };
          }
          const contextByPath = new Map(context.files.map((file) => [file.path, file]));
          const seen = new Set();
          const validatedSources = [];
          for (const source of result.sources) {
            const file = contextByPath.get(source.path);
            if (!file) continue;
            const lineCount = file.content.split("\n").length;
            const line =
              source.line && source.line >= 1 && source.line <= lineCount ? source.line : null;
            const key = `${source.path}:${line}`;
            if (seen.has(key)) continue;
            seen.add(key);
            validatedSources.push({
              path: source.path,
              line,
              snippet: snippetAt(file.content, line),
            });
          }

          // Always show where the answer came from, even when the model forgot to cite.
          const citedPaths = new Set(validatedSources.map((source) => source.path));
          for (const file of context.files) {
            if (citedPaths.has(file.path)) continue;
            if (validatedSources.length >= 3) break;
            if (context.implementationFound && file.evidence !== "implementation") continue;
            const line = file.lines[0] || null;
            validatedSources.push({
              path: file.path,
              line,
              snippet: snippetAt(file.content, line),
            });
          }

          return { success: true, answer: result.answer, sources: validatedSources, mode };
        })();
        pendingLensRequests.set(requestKey, { fingerprint: requestFingerprint, promise: request });
      }

      try {
        return res.json(await request);
      } finally {
        if (pendingLensRequests.get(requestKey)?.promise === request) {
          pendingLensRequests.delete(requestKey);
        }
      }
    } catch (error) {
      return sendError(res, error, "Lens Agent could not generate an answer", "Lens Agent");
    }
  },
);

app.use("/api", (req, res) => {
  res.status(404).json({ success: false, error: "Unknown API endpoint" });
});

// Single-container deployments: everything that is not /api is served by the SSR frontend.
if (process.env.WEB_ORIGIN) {
  app.use(createWebProxy(process.env.WEB_ORIGIN));
} else {
  app.get("/", (req, res) => {
    res.json({ message: "LensRepo backend is running" });
  });
}

// Last-resort handler so unexpected failures are JSON, never an HTML stack trace.
app.use((error, req, res, next) => {
  logger.error("Unhandled server error", {
    message: safeProviderMessage(error?.message || String(error)),
    id: req.id,
  });
  if (res.headersSent) return next(error);
  res.status(500).json({ success: false, error: "Internal server error" });
});

/**
 * Starts the HTTP server with production-grade timeouts and graceful shutdown: on SIGTERM/SIGINT it stops accepting
 * connections, lets in-flight requests finish, and force-exits after SHUTDOWN_TIMEOUT_MS.
 */
function start({ port = config.port, onShutdown } = {}) {
  const server = app.listen(port, () => {
    logger.info("LensRepo backend listening", {
      port,
      environment: config.env,
      frontend: Boolean(process.env.WEB_ORIGIN),
    });
    if (!process.env.GROQ_API_KEY) {
      logger.warn(
        "GROQ_API_KEY is not set: Lens Agent is disabled and PDF reports use deterministic analysis only.",
      );
    }
    if (!process.env.GITHUB_TOKEN) {
      logger.warn(
        "GITHUB_TOKEN is not set: GitHub allows 60 API requests/hour per IP; set it for real deployments.",
      );
    }
  });
  // Longer than typical load-balancer idle timeouts (60s) to avoid sporadic 502s from reused connections.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 120_000;

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("shutting down", { signal });
    if (onShutdown) onShutdown();
    const force = setTimeout(() => {
      logger.error("forced shutdown after timeout");
      process.exit(1);
    }, config.shutdownTimeoutMs);
    force.unref();
    server.close(() => process.exit(0));
    server.closeIdleConnections?.();
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) =>
    logger.error("unhandled rejection", { reason: String(reason?.message || reason) }),
  );
  return server;
}

if (require.main === module) start();

module.exports = { app, start, describeError };
