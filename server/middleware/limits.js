const { rateLimit, ipKeyGenerator } = require("express-rate-limit");
const config = require("../config");

function makeLimiter(limit, message) {
  return rateLimit({
    windowMs: config.rateLimit.windowMs,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(req.ip || "unknown"),
    handler: (req, res) => {
      const retryAfter = Math.ceil(config.rateLimit.windowMs / 1000);
      res.set("Retry-After", String(retryAfter));
      res.status(429).json({ success: false, error: message, retryAfterSeconds: retryAfter });
    },
  });
}

const generalLimiter = () =>
  makeLimiter(
    config.rateLimit.general,
    "Too many requests. Please slow down and try again shortly.",
  );
const askLimiter = () =>
  makeLimiter(
    config.rateLimit.ask,
    "Too many Lens Agent questions. Please wait a moment before asking again.",
  );
const reportLimiter = () =>
  makeLimiter(
    config.rateLimit.report,
    "Too many report requests. Please wait a moment before generating another report.",
  );

/**
 * Caps the number of in-flight requests for an expensive endpoint so a burst cannot exhaust memory/CPU
 * (PDF generation) or provider quota (Groq). Excess requests get a clear 503 with Retry-After.
 */
function concurrencyGate(max, label) {
  let inFlight = 0;
  return (req, res, next) => {
    if (inFlight >= max) {
      res.set("Retry-After", "5");
      return res.status(503).json({
        success: false,
        error: `The server is busy with other ${label} requests. Please try again in a few seconds.`,
      });
    }
    inFlight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight -= 1;
    };
    res.on("finish", release);
    res.on("close", release);
    next();
  };
}

module.exports = { generalLimiter, askLimiter, reportLimiter, concurrencyGate };
