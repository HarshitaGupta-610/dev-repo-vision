const express = require("express");
const cors = require("cors");
require("dotenv").config();

const { parseGitHubUrl } = require("./utils/github-url");
const {
  analyzeRepository,
  getRepositoryFile
} = require("./services/github.service");

const app = express();

app.use(cors());
app.use(express.json());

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

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`LensRepo backend running on http://localhost:${PORT}`);
});