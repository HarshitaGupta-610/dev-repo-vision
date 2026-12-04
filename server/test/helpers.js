// In-memory fake of GitHub (API + raw) and Groq, installed over global fetch.
const originalFetch = global.fetch;

function makeRepo(files, { branch = "main", truncated = false } = {}) {
  return { files, branch, truncated };
}

function install({ repos = {}, groq = null } = {}) {
  const calls = { github: [], raw: [], groq: [] };
  global.fetch = async (url, options = {}) => {
    const u = new URL(String(url));
    const json = (status, body, headers = {}) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", ...headers },
      });

    if (
      u.pathname.endsWith("/models") &&
      (u.hostname === "api.groq.com" || u.pathname.includes("/openai/"))
    ) {
      return json(200, {
        data: (global.__groqModels || ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]).map((id) => ({
          id,
        })),
      });
    }
    if (u.hostname === "api.github.com" && u.pathname === "/rate_limit") {
      return json(200, { resources: { core: { limit: 5000, remaining: 4999 } } });
    }
    if (u.hostname === "api.groq.com" || u.pathname.endsWith("/chat/completions")) {
      const body = JSON.parse(options.body);
      calls.groq.push({ body, auth: options.headers?.Authorization });
      return groq
        ? groq(body, calls.groq.length)
        : json(500, { error: { message: "no groq mock" } });
    }
    if (u.hostname === "raw.githubusercontent.com") {
      calls.raw.push(u.pathname);
      const [, owner, repo, ...rest] = u.pathname.split("/");
      const entry = repos[`${owner}/${repo}`];
      if (!entry) return new Response("404", { status: 404 });
      const path = decodeURIComponent(rest.slice(1).join("/"));
      const content = entry.files[path];
      return content === undefined
        ? new Response("404", { status: 404 })
        : new Response(Buffer.from(content), { status: 200 });
    }
    if (u.hostname === "api.github.com") {
      calls.github.push(u.pathname);
      let m;
      if ((m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)$/))) {
        const entry = repos[`${m[1]}/${m[2]}`];
        if (!entry) return json(404, { message: "Not Found" });
        if (entry.rateLimited)
          return json(
            403,
            { message: "API rate limit exceeded" },
            { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1900000000" },
          );
        return json(200, {
          name: m[2],
          full_name: `${m[1]}/${m[2]}`,
          owner: { login: m[1] },
          description: entry.description ?? null,
          html_url: `https://github.com/${m[1]}/${m[2]}`,
          default_branch: entry.branch,
          language: null,
          stargazers_count: 3,
          forks_count: 1,
          private: false,
          updated_at: "2026-01-01T00:00:00Z",
        });
      }
      if ((m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/git\/trees\/(.+)$/))) {
        const entry = repos[`${m[1]}/${m[2]}`];
        const ref = entry ? decodeURIComponent(m[3]) : "";
        // Branch names are accepted as-is (including "feature/x"); "d:<path>" addresses a subdirectory by sha.
        const isDirectory = ref.startsWith("d:");
        if (!entry || (!isDirectory && !(entry.branches || [entry.branch]).includes(ref)))
          return json(404, { message: "Not Found" });
        const recursive = u.searchParams.get("recursive") === "1";
        const prefix = isDirectory ? `${ref.slice(2)}/` : "";
        const tree = new Map();
        for (const [path, content] of Object.entries(entry.files)) {
          if (!path.startsWith(prefix)) continue;
          const relative = path.slice(prefix.length);
          const parts = relative.split("/");
          const dirDepth = recursive ? parts.length - 1 : Math.min(parts.length - 1, 1);
          for (let i = 1; i <= dirDepth; i += 1) {
            const dir = parts.slice(0, i).join("/");
            tree.set(dir, { path: dir, type: "tree", sha: `d:${prefix}${dir}` });
          }
          if (recursive || parts.length === 1) {
            tree.set(relative, {
              path: relative,
              type: "blob",
              sha: "b",
              size: Buffer.byteLength(content),
            });
          }
        }
        // Simulates GitHub refusing to return a huge recursive listing for the repository root.
        const truncated = Boolean(entry.truncated && recursive && !isDirectory);
        const listing = truncated ? [...tree.values()].slice(0, 2) : [...tree.values()];
        return json(200, { tree: listing, truncated });
      }
      if ((m = u.pathname.match(/^\/repos\/([^/]+)\/([^/]+)\/contents\/(.+)$/))) {
        const entry = repos[`${m[1]}/${m[2]}`];
        const content = entry?.files[decodeURIComponent(m[3])];
        if (content === undefined) return json(404, { message: "Not Found" });
        return json(200, {
          type: "file",
          size: content.length,
          encoding: "base64",
          content: Buffer.from(content).toString("base64"),
        });
      }
    }
    return json(404, { message: "unexpected url " + url });
  };
  return calls;
}

function restore() {
  global.fetch = originalFetch;
}

const groqOk = (content) =>
  new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content } }] }), {
    status: 200,
  });
const groqErr = (status, message, code) =>
  new Response(JSON.stringify({ error: { message, code } }), { status });

module.exports = { install, restore, makeRepo, groqOk, groqErr };
