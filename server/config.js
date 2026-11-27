const path = require("path");
// Load server/.env first, then fall back to a repository-root .env. Existing environment variables always win.
require("dotenv").config({ path: path.join(__dirname, ".env"), quiet: true });
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });

function int(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function list(name) {
  return (process.env[name] || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const env = process.env.NODE_ENV || "development";

/** Static, validated runtime configuration. Secrets (API keys) are deliberately not part of this object. */
const config = {
  env,
  isProduction: env === "production",
  port: int("PORT", 5000, { min: 1, max: 65535 }),
  corsOrigins: list("CORS_ORIGIN"),
  // Number of reverse proxies in front of the app (so rate limiting sees real client IPs). "true"/"false" also accepted.
  trustProxy: (() => {
    const raw = process.env.TRUST_PROXY;
    if (raw === "true") return true;
    if (raw === "false") return false;
    const hops = int("TRUST_PROXY", env === "production" ? 1 : 0, { min: 0, max: 10 });
    return hops === 0 ? false : hops;
  })(),
  rateLimit: {
    windowMs: int("RATE_LIMIT_WINDOW_MS", 60_000, { min: 1000 }),
    general: int("RATE_LIMIT_GENERAL", 240, { min: 1 }),
    ask: int("RATE_LIMIT_ASK", 20, { min: 1 }),
    report: int("RATE_LIMIT_REPORT", 6, { min: 1 }),
  },
  concurrency: {
    report: int("MAX_CONCURRENT_REPORTS", 3, { min: 1 }),
    ask: int("MAX_CONCURRENT_ASKS", 8, { min: 1 }),
  },
  // When set, non-/api requests are reverse-proxied to the SSR frontend server at this origin.
  webOrigin: process.env.WEB_ORIGIN || "",
  logLevel: process.env.LOG_LEVEL || (env === "test" ? "silent" : "info"),
  shutdownTimeoutMs: int("SHUTDOWN_TIMEOUT_MS", 10_000, { min: 1000 }),
};

module.exports = config;
