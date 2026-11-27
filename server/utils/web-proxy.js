const http = require("node:http");
const logger = require("./logger");

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
]);

/**
 * Minimal streaming reverse proxy used in single-container deployments: the API process owns the public port and
 * forwards everything that is not /api to the SSR frontend server listening on localhost.
 */
function createWebProxy(origin) {
  const target = new URL(origin);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 64 });

  return function webProxy(req, res) {
    const headers = {};
    for (const [key, value] of Object.entries(req.headers))
      if (!HOP_BY_HOP.has(key.toLowerCase())) headers[key] = value;
    headers["x-forwarded-for"] = [req.headers["x-forwarded-for"], req.socket.remoteAddress]
      .filter(Boolean)
      .join(", ");
    headers["x-forwarded-host"] = req.headers.host || "";
    headers["x-forwarded-proto"] = req.headers["x-forwarded-proto"] || req.protocol || "http";

    const upstream = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: req.originalUrl,
        method: req.method,
        headers,
        agent,
        timeout: 30_000,
      },
      (upstreamRes) => {
        const outgoing = {};
        for (const [key, value] of Object.entries(upstreamRes.headers))
          if (!HOP_BY_HOP.has(key.toLowerCase())) outgoing[key] = value;
        res.writeHead(upstreamRes.statusCode || 502, outgoing);
        upstreamRes.pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy(new Error("upstream timeout")));
    upstream.on("error", (error) => {
      logger.warn("frontend proxy error", { message: error.message, path: req.path });
      if (res.headersSent) return res.destroy();
      res
        .status(502)
        .type("html")
        .send(
          "<h1>LensRepo is starting</h1><p>The web interface is not ready yet. Please retry in a few seconds.</p>",
        );
    });
    req.pipe(upstream);
  };
}

module.exports = { createWebProxy };
