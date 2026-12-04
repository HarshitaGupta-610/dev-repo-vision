#!/usr/bin/env node
/**
 * `npm run doctor` - verifies that this machine/deployment is configured correctly and that the real integrations work:
 * Node version, environment, GitHub access (token + quota), Groq key + models, and the full Lens Agent path on a tiny
 * public repository. Prints a pass/warn/fail line per check with a concrete fix, and exits 1 if anything failed.
 */
const config = require("../config");
const {
  requestGroq,
  buildModelChain,
  parseJsonLoose,
  DEFAULT_LENS_MODEL,
  DEFAULT_PDF_MODEL,
} = require("../services/groq-client.service");

const GITHUB_API = () => process.env.GITHUB_API_URL || "https://api.github.com";
const GROQ_CHAT = () =>
  process.env.GROQ_API_URL || "https://api.groq.com/openai/v1/chat/completions";
const SAMPLE_REPO = { owner: "octocat", repo: "Hello-World" };

async function timed(url, options = {}, ms = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function runDoctor({ log = console.log } = {}) {
  const results = [];
  const record = (status, name, detail, fix) => {
    results.push({ status, name, detail, fix });
    const icon = status === "pass" ? "PASS" : status === "warn" ? "WARN" : "FAIL";
    log(`[${icon}] ${name}${detail ? ` - ${detail}` : ""}`);
    if (fix && status !== "pass") log(`       fix: ${fix}`);
  };

  // 1. Runtime
  const major = Number(process.versions.node.split(".")[0]);
  record(
    major >= 20 ? "pass" : "fail",
    "Node.js version",
    `v${process.versions.node}`,
    "Install Node 20 or newer (22 recommended).",
  );

  // 2. Environment
  const hasGroq = Boolean(process.env.GROQ_API_KEY);
  const hasGithub = Boolean(process.env.GITHUB_TOKEN);
  record(
    hasGroq ? "pass" : "warn",
    "GROQ_API_KEY",
    hasGroq ? "set" : "not set (Lens Agent will use retrieval-only answers)",
    "Create a key at https://console.groq.com and put it in server/.env",
  );
  record(
    hasGithub ? "pass" : "warn",
    "GITHUB_TOKEN",
    hasGithub ? "set" : "not set (60 GitHub requests/hour limit)",
    "Create a fine-grained read-only token (Contents + Metadata: read) and put it in server/.env",
  );
  record(
    "pass",
    "Environment",
    `${config.env}, port ${config.port}, trust proxy ${String(config.trustProxy)}`,
  );

  // 3. GitHub
  let githubOk = false;
  try {
    const headers = {
      Accept: "application/vnd.github+json",
      "User-Agent": "LensRepo-doctor",
      ...(hasGithub ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
    };
    const response = await timed(`${GITHUB_API()}/rate_limit`, { headers });
    if (response.status === 401) {
      record(
        "fail",
        "GitHub access",
        "the token was rejected (401)",
        "Create a new token; make sure it has not expired.",
      );
    } else if (!response.ok) {
      record(
        "fail",
        "GitHub access",
        `HTTP ${response.status}`,
        "Check your network/proxy settings.",
      );
    } else {
      const body = await response.json();
      const core = body?.resources?.core || body?.rate || {};
      githubOk = true;
      const low = Number(core.remaining) < 20;
      record(
        low ? "warn" : "pass",
        "GitHub access",
        `${core.remaining}/${core.limit} requests left this hour`,
        low ? "Set GITHUB_TOKEN to raise the limit to 5,000/hour." : undefined,
      );
    }
  } catch (error) {
    record(
      "fail",
      "GitHub access",
      `cannot reach GitHub (${error.name === "AbortError" ? "timeout" : error.message})`,
      "Check your internet connection or firewall.",
    );
  }

  // 4. Groq: key + models
  let groqOk = false;
  if (hasGroq) {
    const lensChain = buildModelChain(process.env.GROQ_LENS_MODEL || DEFAULT_LENS_MODEL, [
      process.env.GROQ_LENS_FALLBACK_MODEL,
      DEFAULT_LENS_MODEL,
      DEFAULT_PDF_MODEL,
    ]);
    try {
      const response = await timed(GROQ_CHAT().replace(/\/chat\/completions\/?$/, "/models"), {
        headers: { Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      });
      if (response.status === 401) {
        record(
          "fail",
          "Groq API key",
          "rejected (401)",
          "Create a new key at https://console.groq.com and update GROQ_API_KEY.",
        );
      } else if (!response.ok) {
        record(
          "fail",
          "Groq API key",
          `HTTP ${response.status}`,
          "Check your network and https://status.groq.com",
        );
      } else {
        const body = await response.json();
        const available = new Set((body?.data || []).map((model) => model.id));
        record("pass", "Groq API key", `valid, ${available.size} models available`);
        const usable = lensChain.filter((model) => available.has(model));
        record(
          usable.length ? "pass" : "fail",
          "Groq models",
          usable.length
            ? `will use ${usable[0]}${usable.length > 1 ? ` (fallbacks: ${usable.slice(1).join(", ")})` : ""}`
            : `none of ${lensChain.join(", ")} is available`,
          "Set GROQ_LENS_MODEL to a model listed at https://console.groq.com/docs/models (for example openai/gpt-oss-120b).",
        );
        groqOk = usable.length > 0;
      }
    } catch (error) {
      record(
        "fail",
        "Groq API key",
        `cannot reach Groq (${error.name === "AbortError" ? "timeout" : error.message})`,
        "Check your internet connection or firewall.",
      );
    }
  }

  // 5. End-to-end Lens Agent on a tiny public repository
  if (githubOk) {
    try {
      const github = require("../services/github.service");
      const context = await github.getRepositoryContext(
        SAMPLE_REPO.owner,
        SAMPLE_REPO.repo,
        "What does this project do?",
      );
      record(
        context.files.length ? "pass" : "warn",
        "Repository analysis",
        `${SAMPLE_REPO.owner}/${SAMPLE_REPO.repo}: ${context.files.length} relevant file(s) selected from ${context.totalFiles}`,
      );
      if (groqOk && context.files.length) {
        const { askGroq } = require("../services/lens-groq.service");
        const answer = await askGroq("What does this project do?", context, []);
        record(
          answer.answer ? "pass" : "fail",
          "Lens Agent end-to-end",
          `answered with ${answer.sources.length} cited source(s): "${answer.answer.replace(/\s+/g, " ").slice(0, 90)}..."`,
        );
      } else if (!groqOk) {
        record(
          "warn",
          "Lens Agent end-to-end",
          "skipped (Groq not usable); the agent will answer from retrieval only",
        );
      }
      // A JSON-mode round trip proves the structured-output path used by reports works with the configured model.
      if (groqOk) {
        const text = await requestGroq({
          messages: [{ role: "user", content: 'Reply with exactly this JSON: {"ok": true}' }],
          model: process.env.GROQ_PDF_MODEL || DEFAULT_PDF_MODEL,
          fallbackModels: [DEFAULT_PDF_MODEL, DEFAULT_LENS_MODEL],
          timeoutMs: 30000,
          maxTokens: 200,
          feature: "doctor",
        });
        record(
          parseJsonLoose(text)?.ok === true ? "pass" : "warn",
          "Structured JSON output (PDF analysis)",
          parseJsonLoose(text)
            ? "works"
            : "model did not return valid JSON; reports will fall back to deterministic analysis",
        );
      }
    } catch (error) {
      record(
        "fail",
        "Lens Agent end-to-end",
        `${error.code || error.name}: ${String(error.message).slice(0, 120)}`,
        /github api rate limit/i.test(error.message)
          ? "GitHub's anonymous limit is used up: set GITHUB_TOKEN in server/.env (or wait for the reset) and run again."
          : error.code === "RATE_LIMIT"
            ? "Wait a minute and run again."
            : "Run with LOG_LEVEL=debug and check the message above.",
      );
    }
  }

  const failed = results.filter((result) => result.status === "fail").length;
  const warned = results.filter((result) => result.status === "warn").length;
  log(
    `\n${failed ? "Some checks FAILED" : "All required checks passed"}${warned ? ` (${warned} warning${warned > 1 ? "s" : ""})` : ""}.`,
  );
  return { results, ok: failed === 0 };
}

if (require.main === module) {
  runDoctor().then(({ ok }) => process.exit(ok ? 0 : 1));
}

module.exports = { runDoctor };
