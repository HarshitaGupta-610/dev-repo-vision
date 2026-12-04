const crypto = require("node:crypto");
const logger = require("../utils/logger");

/** Assigns a request id (honouring a sane inbound X-Request-Id) and logs one line per finished API request. */
function requestContext(req, res, next) {
  const inbound = req.get("x-request-id");
  req.id = inbound && /^[A-Za-z0-9._-]{8,64}$/.test(inbound) ? inbound : crypto.randomUUID();
  res.set("X-Request-Id", req.id);
  const started = process.hrtime.bigint();
  res.on("finish", () => {
    if (!req.originalUrl.startsWith("/api/") || req.originalUrl === "/api/health") return;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    logger[res.statusCode >= 500 ? "error" : res.statusCode >= 400 ? "warn" : "info"]("request", {
      id: req.id,
      method: req.method,
      path: req.originalUrl.split("?")[0], // full path, but query strings are never logged
      status: res.statusCode,
      ms: Math.round(ms),
    });
  });
  next();
}

module.exports = { requestContext };
