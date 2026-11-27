#!/usr/bin/env node
/**
 * Production launcher. Starts the built SSR frontend (if present) on an internal port, waits until it accepts
 * connections, then starts the API on the public PORT; the API reverse-proxies non-/api requests to the frontend.
 * If the frontend build is absent (API-only deployment) only the API starts.
 */
const { spawn } = require("node:child_process");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const config = require("./config");
const logger = require("./utils/logger");

const webEntry = path.join(__dirname, "..", ".output", "server", "index.mjs");
const webPort = Number(process.env.WEB_PORT) || 3000;
let web = null;
let stopping = false;

function waitForPort(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        resolve();
      });
      socket.once("error", () => {
        socket.destroy();
        if (Date.now() > deadline)
          reject(new Error(`frontend did not start within ${timeoutMs}ms`));
        else setTimeout(attempt, 200);
      });
    };
    attempt();
  });
}

async function main() {
  if (process.env.SERVE_WEB !== "false" && fs.existsSync(webEntry)) {
    const env = {
      ...process.env,
      PORT: String(webPort),
      NITRO_PORT: String(webPort),
      HOST: "127.0.0.1",
      NITRO_HOST: "127.0.0.1",
    };
    // The frontend must never see server-only secrets.
    delete env.GROQ_API_KEY;
    delete env.GITHUB_TOKEN;
    web = spawn(process.execPath, [webEntry], { env, stdio: ["ignore", "inherit", "inherit"] });
    web.on("exit", (code, signal) => {
      if (stopping) return;
      logger.error("frontend process exited unexpectedly", { code, signal });
      process.exit(1);
    });
    await waitForPort(webPort, 30_000);
    process.env.WEB_ORIGIN = `http://127.0.0.1:${webPort}`;
    logger.info("frontend ready", { port: webPort });
  } else {
    logger.info("serving API only (no frontend build found or SERVE_WEB=false)");
  }

  // Required after WEB_ORIGIN is known: config is read at require time.
  const { start } = require("./server");
  const server = start({
    onShutdown: () => {
      stopping = true;
      if (web && !web.killed) web.kill("SIGTERM");
    },
  });
  return server;
}

main().catch((error) => {
  logger.error("failed to start", { message: error.message });
  if (web && !web.killed) web.kill("SIGTERM");
  process.exit(1);
});

module.exports = { config };
