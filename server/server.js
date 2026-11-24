const express = require("express");
const cors = require("cors");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const { parseGitHubUrl } = require("./utils/github-url");
const {
  analyzeRepository,
  getRepositoryFile,
  searchRepository,
  getRepositoryContext,
  getRepositoryReportData
} = require("./services/github.service");
const { generatePdfReport } = require("./services/pdf-report.service");
const {
  askGroq,
  GroqError
} = require("./services/lens-groq.service");
const { safeProviderMessage } = require("./services/groq-client.service");

const app = express();
const pendingLensRequests = new Map();

app.use(cors());
app.use(express.json());
app.use((error, req, res, next) => {
  if (
    error &&
    (error.type === "entity.parse.failed" ||
      (error instanceof SyntaxError && error.status === 400 && "body" in error))
  ) {
    return res.status(400).json({
      success: false,
      error: "Request body must contain valid JSON"
    });
  }
  return next(error);
});

app.get("/", (req, res) => {
  res.json({
    message: "LensRepo backend is running"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    service: "LensRepo backend"
  });
});

app.get("/api/github/report.pdf", async (req, res) => {
  const { owner, repo, branch } = req.query;
  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    (branch !== undefined && typeof branch !== "string")
  ) {
    return res.status(400).json({ success: false, error: "Owner and repository are required" });
  }

  try {
    const reportData = await getRepositoryReportData(owner, repo, branch);
    const pdf = await generatePdfReport(reportData);
    const filename = `${reportData.repository.name || "repository"}-lensrepo-report.pdf`
      .replace(/[^A-Za-z0-9._-]+/g, "-");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": pdf.length,
      "Cache-Control": "no-store"
    });
    return res.send(pdf);
  } catch (error) {
    console.error("PDF report error:", error.message);
    if (error.message.startsWith("Invalid ")) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (error.message === "Repository not found") {
      return res.status(404).json({ success: false, error: "Repository not found" });
    }
    if (error.message === "Repository is inaccessible") {
      return res.status(403).json({ success: false, error: "This repository is private or inaccessible" });
    }
    if (error.message === "GitHub API rate limit exceeded") {
      return res.status(429).json({ success: false, error: "GitHub API rate limit exceeded" });
    }
    return res.status(502).json({ success: false, error: "Unable to generate the repository PDF report" });
  }
});

app.post("/api/github/analyze", async (req, res) => {
  const { url } = req.body;

  if (!url) {
    return res.status(400).json({
      error: "GitHub repository URL is required"
    });
  }

  const repository = parseGitHubUrl(url);

  if (!repository) {
    return res.status(400).json({
      error: "Invalid GitHub repository URL"
    });
  }

  try {
    const result = await analyzeRepository(
      repository.owner,
      repository.repo
    );

    return res.json({
      success: true,
      message: "Repository analyzed successfully",
      ...result
    });
  } catch (error) {
    console.error("GitHub API error:", error.message);

    if (error.message === "Repository not found") {
      return res.status(404).json({
        success: false,
        error: "Repository not found"
      });
    }

    if (error.message === "GitHub API rate limit exceeded") {
      return res.status(429).json({
        success: false,
        error: "GitHub API rate limit exceeded"
      });
    }

    if (error.message === "Repository is inaccessible") {
      return res.status(403).json({
        success: false,
        error: "This repository is private or inaccessible"
      });
    }

    if (error.message === "Unable to reach GitHub") {
      return res.status(502).json({
        success: false,
        error: "Unable to reach GitHub. Check your network connection and try again."
      });
    }

    if (error.message.startsWith("Invalid ")) {
      return res.status(400).json({
        success: false,
        error: error.message
      });
    }

    return res.status(500).json({
      success: false,
      error: "Failed to analyze repository"
    });
  }
});

async function handleRepositoryFile(req, res) {
  const source = req.method === "GET" ? req.query : req.body;
  const { owner, repo, path, branch } = source;

  if (!owner || !repo || !path || typeof owner !== "string" || typeof repo !== "string" || typeof path !== "string" || (branch !== undefined && typeof branch !== "string")) {
    return res.status(400).json({
      success: false,
      error: "Owner, repository, and file path are required"
    });
  }

  try {
    const file = await getRepositoryFile(owner, repo, path, branch);

    return res.json({
      success: true,
      file
    });
  } catch (error) {
    console.error("GitHub file API error:", error.message);

    if (error.message === "Repository not found" || error.message === "File not found") {
      return res.status(404).json({
        success: false,
        error: error.message
      });
    }

    if (error.message === "Path is a directory") {
      return res.status(400).json({
        success: false,
        error: error.message
      });
    }

    if (error.message.startsWith("Invalid ")) {
      return res.status(400).json({
        success: false,
        error: error.message
      });
    }

    if (error.message === "Repository is inaccessible") {
      return res.status(403).json({
        success: false,
        error: "This repository is private or inaccessible"
      });
    }

    if (error.message === "Unable to reach GitHub") {
      return res.status(502).json({
        success: false,
        error: "Unable to reach GitHub. Check your network connection and try again."
      });
    }

    if (error.message === "File is too large to display") {
      return res.status(413).json({
        success: false,
        error: error.message
      });
    }

    if (error.message.includes("binary or unsupported")) {
      return res.status(415).json({
        success: false,
        error: error.message
      });
    }

    if (error.message === "GitHub API rate limit exceeded") {
      return res.status(429).json({
        success: false,
        error: "GitHub API rate limit exceeded"
      });
    }

    return res.status(500).json({
      success: false,
      error: "Failed to fetch repository file"
    });
  }
}

app.get("/api/github/file", handleRepositoryFile);
app.post("/api/github/file", handleRepositoryFile);

app.get("/api/github/search", async (req, res) => {
  const { owner, repo, q, branch } = req.query;

  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    typeof q !== "string" ||
    (branch !== undefined && typeof branch !== "string")
  ) {
    return res.status(400).json({
      success: false,
      error: "Owner, repository, and search query are required"
    });
  }

  try {
    const result = await searchRepository(owner, repo, q, branch);
    return res.json({
      success: true,
      ...result
    });
  } catch (error) {
    console.error("GitHub search API error:", error.message);

    if (error.message === "Repository not found") {
      return res.status(404).json({ success: false, error: "Repository not found" });
    }
    if (error.message === "GitHub API rate limit exceeded") {
      return res.status(429).json({ success: false, error: "GitHub API rate limit exceeded" });
    }
    if (error.message === "Repository is inaccessible") {
      return res.status(403).json({ success: false, error: "This repository is private or inaccessible" });
    }
    if (error.message === "Unable to reach GitHub") {
      return res.status(502).json({
        success: false,
        error: "Unable to reach GitHub. Check your network connection and try again."
      });
    }
    if (error.message.startsWith("Invalid ")) {
      return res.status(400).json({ success: false, error: error.message });
    }

    return res.status(500).json({
      success: false,
      error: "Failed to search repository"
    });
  }
});

app.post("/api/github/ask", async (req, res) => {
  const { owner, repo, question, branch, sessionId, history } = req.body || {};

  if (
    typeof owner !== "string" ||
    typeof repo !== "string" ||
    typeof question !== "string" ||
    typeof sessionId !== "string" ||
    !/^[A-Za-z0-9_-]{8,100}$/.test(sessionId) ||
    !Array.isArray(history) ||
    (branch !== undefined && typeof branch !== "string")
  ) {
    return res.status(400).json({
      success: false,
      error: "Owner, repository, and question are required"
    });
  }

  try {
    const boundedHistory = history
      .filter((message) =>
        message &&
        (message.role === "user" || message.role === "assistant") &&
        typeof message.content === "string" &&
        message.content.trim().length > 0
      )
      .slice(-8)
      .map((message) => ({
        role: message.role,
        content: message.content.trim().slice(0, 2000)
      }))
      .filter((message, index, list) =>
        index === 0 ||
        message.role !== list[index - 1].role ||
        message.content !== list[index - 1].content
      );
    let historyCharacters = 0;
    const limitedHistory = boundedHistory.reverse().filter((message) => {
      if (historyCharacters + message.content.length > 10000) return false;
      historyCharacters += message.content.length;
      return true;
    }).reverse();
    const requestKey = `${sessionId}:${owner}/${repo}@${branch || ""}`;
    const requestFingerprint = JSON.stringify({ question, history: limitedHistory });
    const pending = pendingLensRequests.get(requestKey);
    if (pending && pending.fingerprint !== requestFingerprint) {
      return res.status(409).json({
        success: false,
        error: "Another Lens Agent request is already in progress for this chat session."
      });
    }
    let request = pending?.promise;
    if (!request) {
      request = (async () => {
        const context = await getRepositoryContext(owner, repo, question, branch, limitedHistory);
        if (context.files.length === 0) {
          return {
            success: true,
            answer: "I could not find enough relevant source context to answer that reliably. Try naming a file, folder, function, or technology used by the repository.",
            sources: []
          };
        }

        const result = await askGroq(question, context, limitedHistory);
        const contextByPath = new Map(context.files.map((file) => [file.path, file]));
        const validatedSources = result.sources
          .filter((source) => contextByPath.has(source.path))
          .map((source) => {
            const file = contextByPath.get(source.path);
            const lineCount = file.content.split("\n").length;
            const line = source.line && source.line >= 1 && source.line <= lineCount
              ? source.line
              : null;
            return {
              path: source.path,
              line,
              snippet: line ? file.content.split("\n")[line - 1].trim().slice(0, 240) : ""
            };
          });
        const citedPaths = new Set(validatedSources.map((source) => source.path));
        if (context.implementationFound) {
          for (const file of context.files) {
            if (file.evidence !== "implementation" || citedPaths.has(file.path)) continue;
            validatedSources.push({
              path: file.path,
              line: file.lines[0] || null,
              snippet: file.lines[0]
                ? file.content.split("\n")[file.lines[0] - 1].trim().slice(0, 240)
                : ""
            });
          }
        }
        return {
          success: true,
          answer: result.answer,
          sources: validatedSources
        };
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
    if (error instanceof GroqError) {
      console.error("Lens Agent Groq error:", {
        stage: error.stage || "unknown",
        status: error.status || null,
        code: error.code || "UNKNOWN",
        message: safeProviderMessage(error.providerMessage || error.message),
        attempt: error.attempt || null
      });
    } else {
      console.error("Lens Agent API error:", error.message);
    }

    if (error.message === "Repository not found") {
      return res.status(404).json({ success: false, error: "Repository not found" });
    }
    if (error.message === "GitHub API rate limit exceeded") {
      return res.status(429).json({ success: false, error: "GitHub API rate limit exceeded" });
    }
    if (error.message === "Repository is inaccessible") {
      return res.status(403).json({ success: false, error: "This repository is private or inaccessible" });
    }
    if (error.message === "Unable to reach GitHub") {
      return res.status(502).json({ success: false, error: "Unable to reach GitHub. Check your network connection and try again." });
    }
    if (error.message.startsWith("Invalid ")) {
      return res.status(400).json({ success: false, error: error.message });
    }
    if (error.code === "MISSING_API_KEY" || error.message.includes("Groq API key")) {
      return res.status(503).json({ success: false, error: "Invalid API configuration: Check backend configuration." });
    }
    if (error.code === "RATE_LIMIT") {
      return res.status(429).json({ success: false, error: "Temporary Groq rate limit. Please wait before trying again." });
    }
    if (error.code === "TIMEOUT") {
      return res.status(504).json({ success: false, error: "The Groq request took too long. Please try again." });
    }
    if (error.code === "SERVICE_UNAVAILABLE" || error.code === "NETWORK_ERROR") {
      return res.status(503).json({ success: false, error: "Groq is temporarily unavailable. Please try again." });
    }
    if (error.code === "EMPTY_RESPONSE" || error.code === "EMPTY_ANSWER" || error.code === "MALFORMED_RESPONSE") {
      return res.status(502).json({ success: false, error: "Groq returned no usable answer. Please try again." });
    }

    return res.status(502).json({ success: false, error: "Lens Agent could not generate an answer" });
  }
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`LensRepo backend running on http://localhost:${PORT}`);
});