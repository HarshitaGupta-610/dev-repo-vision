const config = require("../config");

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function threshold() {
  return LEVELS[process.env.LOG_LEVEL || config.logLevel] ?? LEVELS.info;
}

/** Keys whose values must never reach logs, however deeply they are nested. */
const SENSITIVE = /(authorization|api[-_]?key|token|secret|password|cookie)/i;

function scrub(value, depth = 0) {
  if (value === null || typeof value !== "object") return value;
  if (depth > 4) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 20).map((entry) => scrub(entry, depth + 1));
  const out = {};
  for (const [key, entry] of Object.entries(value))
    out[key] = SENSITIVE.test(key) ? "[redacted]" : scrub(entry, depth + 1);
  return out;
}

function write(level, message, fields) {
  if (LEVELS[level] < threshold()) return;
  const safeFields = fields ? scrub(fields) : undefined;
  const stream = level === "error" || level === "warn" ? process.stderr : process.stdout;
  if (config.isProduction) {
    stream.write(
      `${JSON.stringify({ time: new Date().toISOString(), level, message, ...safeFields })}\n`,
    );
  } else {
    const extra =
      safeFields && Object.keys(safeFields).length ? ` ${JSON.stringify(safeFields)}` : "";
    stream.write(`[${level}] ${message}${extra}\n`);
  }
}

module.exports = {
  debug: (message, fields) => write("debug", message, fields),
  info: (message, fields) => write("info", message, fields),
  warn: (message, fields) => write("warn", message, fields),
  error: (message, fields) => write("error", message, fields),
  scrub,
};
