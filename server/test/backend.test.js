process.env.LOG_LEVEL = "silent";
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { install, restore, makeRepo, groqOk, groqErr } = require("./helpers");

process.env.GROQ_API_KEY = "test-key";
delete process.env.GITHUB_TOKEN;

const { parseGitHubUrl } = require("../utils/github-url");
const groqClient = require("../services/groq-client.service");
const github = require("../services/github.service");
const evidence = require("../services/report-evidence.service");
const { generatePdfReport, pdfSafe } = require("../services/pdf-report.service");

const expressApp = `const express = require('express');
const app = express();
function authenticate(req, res, next) { next(); }
app.get('/api/items', (req, res) => res.json([]));
app.post('/api/items', (req, res) => res.json({}));
module.exports = app;
`;
const FIXTURE = {
  "README.md":
    "# Demo\n\nDemo is a small inventory service for tracking items in a warehouse.\n\n## Features\n- Item tracking: create and list items\n- Barcode printing\n\n## Roadmap\n- Mobile app\n",
  "package.json": JSON.stringify({
    name: "demo",
    dependencies: { express: "^4.0.0", mysql2: "^3.0.0" },
  }),
  "src/app.js": expressApp,
  "src/routes/items.js":
    "const router = require('express').Router();\nrouter.get('/items', list);\nfunction list(req,res){res.json([])}\nmodule.exports = router;\n",
  "src/lib/context.js": Array.from({ length: 300 }, (_, i) =>
    i === 200 ? "class RequestContext {}" : `// filler line ${i}`,
  ).join("\n"),
  "test/app.test.js": "test('x', () => {})\n",
  "node_modules/x/index.js": "module.exports = 1",
  "logo.png": "\u0000PNG",
};

test.afterEach(() => {
  require("../services/insights.service").clearInsightsCache();
  restore();
  github.clearCaches();
});

/* ---------------------------------------------------------------- URL parsing */
test("parseGitHubUrl accepts the common ways of naming a repository", () => {
  assert.deepEqual(parseGitHubUrl("https://github.com/o/r"), { owner: "o", repo: "r" });
  assert.deepEqual(parseGitHubUrl("https://github.com/o/r.git"), { owner: "o", repo: "r" });
  assert.deepEqual(parseGitHubUrl("github.com/o/r/"), { owner: "o", repo: "r" });
  assert.deepEqual(parseGitHubUrl("o/r"), { owner: "o", repo: "r" });
  assert.deepEqual(parseGitHubUrl("git@github.com:o/r.git"), { owner: "o", repo: "r" });
  assert.deepEqual(parseGitHubUrl("https://github.com/o/r/tree/dev/src"), {
    owner: "o",
    repo: "r",
    branch: "dev",
    refCandidates: ["dev", "dev/src"],
  });
  assert.deepEqual(parseGitHubUrl("https://www.github.com/o/r/blob/main/a.js"), {
    owner: "o",
    repo: "r",
    branch: "main",
  });
});

test("parseGitHubUrl rejects other hosts and malformed input", () => {
  for (const bad of [
    "https://gitlab.com/o/r",
    "https://github.com/o",
    "https://github.com/",
    "javascript:alert(1)",
    "",
    null,
    "https://evil.com/github.com/o/r",
    "https://github.com/../r",
  ]) {
    assert.equal(parseGitHubUrl(bad), null, String(bad));
  }
});

/* ---------------------------------------------------------------- Groq client */
const msgs = [{ role: "user", content: "hi" }];
const run = (extra = {}) =>
  groqClient.requestGroq({
    messages: msgs,
    model: "openai/gpt-oss-120b",
    timeoutMs: 2000,
    feature: "Test",
    ...extra,
  });

test("Groq client sends reasoning-model parameters and never leaks the key", async () => {
  const calls = install({ groq: () => groqOk('{"a":1}') });
  assert.equal(await run(), '{"a":1}');
  const body = calls.groq[0].body;
  assert.equal(body.reasoning_effort, "low");
  assert.ok(body.max_completion_tokens >= 4096);
  assert.equal(body.max_tokens, undefined);
  assert.equal(body.response_format.type, "json_object");
  assert.equal(calls.groq[0].auth, "Bearer test-key");
});

test("Groq client never uses a retired model and falls back when a model is missing", async () => {
  const calls = install({
    groq: (body) =>
      body.model === "openai/gpt-oss-120b"
        ? groqErr(404, "The model does not exist", "model_not_found")
        : groqOk("ok"),
  });
  assert.equal(
    await run({
      model: "llama-3.3-70b-versatile",
      fallbackModels: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
    }),
    "ok",
  );
  assert.deepEqual(
    calls.groq.map((c) => c.body.model),
    ["openai/gpt-oss-120b", "openai/gpt-oss-20b"],
  );
});

test("Groq client recovers from json_validate_failed by retrying without JSON mode", async () => {
  const calls = install({
    groq: (body) =>
      body.response_format
        ? groqErr(400, "Failed to generate JSON", "json_validate_failed")
        : groqOk('```json\n{"a":2}\n```'),
  });
  const text = await run();
  assert.deepEqual(groqClient.parseJsonLoose(text), { a: 2 });
  assert.equal(calls.groq.length, 2);
  assert.equal(calls.groq[1].body.response_format, undefined);
});

test("Groq client reports oversized prompts, bad keys and empty output distinctly", async () => {
  install({ groq: () => groqErr(413, "Request too large for model", "rate_limit_exceeded") });
  await assert.rejects(run(), { code: "REQUEST_TOO_LARGE" });
  install({ groq: () => groqErr(401, "Invalid API Key", "invalid_api_key") });
  await assert.rejects(run(), { code: "INVALID_API_KEY" });
  install({ groq: () => groqOk("") });
  await assert.rejects(run({ fallbackModels: [] }), { code: "EMPTY_RESPONSE" });
});

test("Lens answers: prose is kept, but JSON without an answer is rejected instead of shown raw", () => {
  const { normalizeAnswer } = require("../services/lens-groq.service");
  assert.equal(normalizeAnswer("Just a plain answer.").answer, "Just a plain answer.");
  assert.equal(
    normalizeAnswer('{"answer":"x","sources":[{"path":"./a.js","line":"3"}]}').sources[0].path,
    "a.js",
  );
  assert.equal(
    normalizeAnswer('{"answer":"x","sources":[{"path":"a.js","line":"3"}]}').sources[0].line,
    3,
  );
  assert.throws(() => normalizeAnswer('```json\n{"problemStatement":"x"}\n```'), {
    code: "EMPTY_ANSWER",
  });
  assert.throws(() => normalizeAnswer('{"other":1}'), { code: "EMPTY_ANSWER" });
});

test("parseJsonLoose tolerates fences, prose, trailing commas and think blocks", () => {
  assert.deepEqual(groqClient.parseJsonLoose('<think>hmm {x}</think>\nSure: {"a": [1,2,],}'), {
    a: [1, 2],
  });
  assert.equal(groqClient.parseJsonLoose("no json here"), null);
  assert.equal(groqClient.parseJsonLoose("[1,2]"), null);
});

/* ---------------------------------------------------------------- GitHub service */
test("analyzeRepository reports stats, truncation and a missing branch distinctly", async () => {
  install({ repos: { "o/r": { ...makeRepo(FIXTURE), truncated: true } } });
  const result = await github.analyzeRepository("o", "r");
  // GitHub truncated the recursive listing, but the tree is rebuilt per directory, so nothing is missing.
  assert.equal(result.truncated, false);
  assert.ok(result.tree.some((item) => item.path === "src/routes/items.js"));
  assert.equal(result.stats.primaryLanguage, "JavaScript");
  await assert.rejects(github.analyzeRepository("o", "r", "nope"), /Branch not found/);
  await assert.rejects(github.analyzeRepository("o", "missing"), /Repository not found/);
});

test("rate limits surface a helpful hint with the reset time", async () => {
  install({ repos: { "o/r": { ...makeRepo(FIXTURE), rateLimited: true } } });
  await assert.rejects(github.getRepository("o", "r"), (error) => {
    assert.equal(error.message, "GitHub API rate limit exceeded");
    assert.match(error.hint, /GITHUB_TOKEN/);
    assert.ok(error.resetAt);
    return true;
  });
});

test("file reads use raw.githubusercontent.com (no API quota) and reject unsafe or binary content", async () => {
  const calls = install({ repos: { "o/r": makeRepo(FIXTURE) } });
  await github.analyzeRepository("o", "r");
  const file = await github.getRepositoryFile("o", "r", "src/app.js", "main");
  assert.match(file.content, /express/);
  assert.equal(file.language, "JavaScript");
  assert.ok(calls.raw.length >= 1);
  assert.ok(!calls.github.some((p) => p.includes("/contents/")));
  await assert.rejects(
    github.getRepositoryFile("o", "r", "../etc/passwd", "main"),
    /Invalid file path/,
  );
  await assert.rejects(
    github.getRepositoryFile("o", "r", "logo.png", "main"),
    /binary|File not found/,
  );
  await assert.rejects(github.getRepositoryFile("o", "r", "src", "main"), /directory/);
});

test("search returns code matches, skips noise and does not need hardcoded vocabulary", async () => {
  install({ repos: { "o/r": makeRepo(FIXTURE) } });
  const { results } = await github.searchRepository("o", "r", "authenticate");
  assert.ok(
    results.some((r) => r.path === "src/app.js" && r.matchType === "content" && r.line === 3),
  );
  assert.ok(!results.some((r) => r.path.startsWith("node_modules/")));
  const byPath = await github.searchRepository("o", "r", "items.js");
  assert.equal(byPath.results[0].path, "src/routes/items.js");
});

test("Lens context handles overview questions and prioritises definitions in large files", async () => {
  install({ repos: { "o/r": makeRepo(FIXTURE) } });
  const overview = await github.getRepositoryContext("o", "r", "What does this project do?");
  assert.ok(
    overview.files.some((f) => /readme/i.test(f.path)),
    "README anchors overview answers",
  );
  assert.ok(overview.overview.some((line) => line.startsWith("src/")));
  const specific = await github.getRepositoryContext(
    "o",
    "r",
    "Where is the RequestContext class defined?",
  );
  const file = specific.files.find((f) => f.path === "src/lib/context.js");
  assert.ok(file, "file with the definition is selected");
  assert.equal(file.lines[0], 201);
  file.segments.length;
  assert.ok(file.segments.some((s) => s.content.includes("class RequestContext")));
  assert.ok(!specific.files.some((f) => f.path.startsWith("node_modules/")));
});

test("question terms are generic: no repository-specific vocabulary is injected", () => {
  const terms = github.getQuestionTerms("How do users log in?");
  assert.ok(terms.synonyms.includes("auth"));
  const all = [...terms.original, ...terms.synonyms].join(" ");
  assert.ok(!/complaint|roommate|board/.test(all));
});

/* ---------------------------------------------------------------- Report evidence */
test("evidence: libraries are not mistaken for web apps and client routes are not API routes", () => {
  const files = [
    { path: "src/lib/core.py", content: "class Engine:\n    def run(self): pass\n" },
    {
      path: "src/routes/index.tsx",
      content:
        "import { createFileRoute } from '@tanstack/react-router'\nexport const Route = createFileRoute('/')({})",
    },
    { path: "examples/demo.py", content: "print('hi')" },
  ];
  const result = evidence.extractProjectEvidence(
    files,
    files.map((f) => ({ path: f.path, type: "blob" })),
  );
  assert.deepEqual(result.routeFiles, []);
  assert.deepEqual(result.clientRouteFiles, ["src/routes/index.tsx"]);
  assert.equal(result.artifactCounts.data, 0, "examples are code, not data");
});

test("evidence: README features are cross-checked against source", () => {
  const files = [
    { path: "README.md", content: FIXTURE["README.md"] },
    { path: "src/app.js", content: "function printBarcode(item) {}" },
  ];
  const result = evidence.extractProjectEvidence(files, []);
  const byTitle = Object.fromEntries(result.features.map((f) => [f.title, f.status]));
  assert.equal(byTitle["Barcode printing"], "PARTIALLY IMPLEMENTED");
  assert.equal(byTitle["Item tracking"], "PLANNED / DOCUMENTED ONLY");
  assert.deepEqual(result.planned, ["Mobile app"]);
});

test("evidence: technologies are detected across ecosystems and marked confirmed only with source usage", () => {
  const files = [
    { path: "requirements.txt", content: "flask==3.0\nnumpy\n# comment\n" },
    { path: "app.py", content: "from flask import Flask\n" },
    { path: "go.mod", content: "module x\nrequire github.com/gin-gonic/gin v1.9.0\n" },
  ];
  const tech = evidence.detectTechnologies(
    files,
    files.map((f) => ({ path: f.path, type: "blob" })),
  );
  assert.ok(tech.confirmed.some((t) => t.name === "Flask"));
  assert.ok(tech.inferred.some((t) => t.name === "NumPy"));
  assert.ok(tech.inferred.some((t) => t.name === "Gin"));
});

test("symbols inside comments and docstrings are not extracted", () => {
  const signals = evidence.extractSourceSignals({
    path: "a.py",
    content: '"""def fake(): pass"""\n# def nothere\ndef real(): pass\n',
  });
  assert.deepEqual(signals.functions, ["real"]);
});

/* ---------------------------------------------------------------- PDF */
function pdfData(files, tree) {
  return {
    repository: {
      name: "demo",
      fullName: "o/demo",
      owner: "o",
      description: "Demo — “quotes” 你好 🚀",
      url: "https://github.com/o/demo",
      defaultBranch: "main",
      stars: 1,
      forks: 0,
    },
    tree: tree || files.map((f) => ({ path: f.path, type: "blob" })),
    files,
  };
}

test("PDF reports render for a web app, a library and an almost-empty repository", async () => {
  delete process.env.GROQ_API_KEY;
  try {
    const app = Object.entries(FIXTURE)
      .filter(([p]) => !/node_modules|png/.test(p))
      .map(([path, content]) => ({ path, content }));
    for (const files of [app, [{ path: "lib.py", content: "def a(): pass\n" }], []]) {
      const pdf = await generatePdfReport(pdfData(files));
      assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
      assert.ok(pdf.length > 5000);
    }
  } finally {
    process.env.GROQ_API_KEY = "test-key";
  }
});

test("PDF reports are 9-10 pages whatever the repository, with the requested sections", async () => {
  delete process.env.GROQ_API_KEY;
  try {
    const big = Array.from({ length: 60 }, (_, i) => ({
      path: `src/module${i}/service.js`,
      content: `const express = require('express');\nconst router = express.Router();\nrouter.get('/m${i}', handler${i});\nfunction handler${i}(req, res) { res.json({}); }\nclass Thing${i} {}\nmodule.exports = router;\n`,
    }));
    const small = [{ path: "lib.py", content: "def a(): pass\n" }];
    const app = Object.entries(FIXTURE)
      .filter(([p]) => !/node_modules|png/.test(p))
      .map(([path, content]) => ({ path, content }));
    for (const files of [big, small, app, []]) {
      const pdf = await generatePdfReport(pdfData(files));
      const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
      assert.ok(
        pages >= 9 && pages <= 10,
        `expected 9-10 pages, got ${pages} for ${files.length} files`,
      );
    }
  } finally {
    process.env.GROQ_API_KEY = "test-key";
  }
});

test("run info is read from README code blocks, scripts and entry points", () => {
  const files = [
    {
      path: "README.md",
      content: "# X\n\n## Getting started\n```bash\n$ npm install\nnpm start\n```\n",
    },
    {
      path: "package.json",
      content: JSON.stringify({ scripts: { start: "node src/app.js", postinstall: "x" } }),
    },
    { path: "src/app.js", content: "console.log(1)" },
  ];
  const { run } = evidence.extractProjectEvidence(files, []);
  assert.deepEqual(run.commands[0], ["npm install", "npm start"]);
  assert.deepEqual(Object.keys(run.scripts), ["start"]);
  assert.deepEqual(run.entryPoints, ["src/app.js"]);
});

test("PDF generation survives Groq failure and uses the deterministic analysis", async () => {
  install({ groq: () => groqErr(503, "down", "service_unavailable") });
  const files = [{ path: "lib.py", content: "def a(): pass\n" }];
  const pdf = await generatePdfReport(pdfData(files));
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
});

test("pdfSafe keeps text drawable with the built-in PDF fonts", () => {
  assert.equal(pdfSafe("“a” — b…"), '"a" - b...');
  assert.ok(!/[^\n\t\u0020-\u00FF]/.test(pdfSafe("日本語 🚀 ok")));
});

/* ---------------------------------------------------------------- HTTP API */
async function withServer(fn) {
  const { app } = require("../server");
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const realFetch = global.fetch;
  // Route only the app's own requests to the real network stack; everything else stays mocked.
  global.fetch = (url, options) =>
    String(url).startsWith(base) ? nodeFetch(url, options) : realFetchMock(url, options);
  const realFetchMock = realFetch;
  try {
    await fn(base);
  } finally {
    global.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
  }
}
const nodeFetch = (url, options) =>
  new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      u,
      { method: options?.method || "GET", headers: options?.headers },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve(
            new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers }),
          ),
        );
      },
    );
    req.on("error", reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
const post = (base, path, body) =>
  nodeFetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("API: analyze accepts tree URLs, validates input and maps errors to the right status", async () => {
  install({ repos: { "o/r": makeRepo(FIXTURE) } });
  await withServer(async (base) => {
    let res = await post(base, "/api/github/analyze", { url: "https://github.com/o/r/tree/main" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(body.tree.length > 0 && body.stats.files > 0);
    res = await post(base, "/api/github/analyze", { url: "https://gitlab.com/o/r" });
    assert.equal(res.status, 400);
    res = await post(base, "/api/github/analyze", {
      url: "https://github.com/o/r",
      branch: "nope",
    });
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, /Branch not found/);
    res = await post(base, "/api/github/analyze", { url: "https://github.com/o/ghost" });
    assert.equal(res.status, 404);
    res = await nodeFetch(base + "/api/github/analyze", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    });
    assert.equal(res.status, 400);
    res = await nodeFetch(base + "/api/nope");
    assert.equal(res.status, 404);
  });
});

test("API: Lens Agent answers with validated sources and never exposes the API key", async () => {
  install({
    repos: { "o/r": makeRepo(FIXTURE) },
    groq: () =>
      groqOk(
        JSON.stringify({
          answer: "It lists items.",
          sources: [
            { path: "src/routes/items.js", line: 2 },
            { path: "invented.js", line: 1 },
          ],
        }),
      ),
  });
  await withServer(async (base) => {
    const res = await post(base, "/api/github/ask", {
      owner: "o",
      repo: "r",
      question: "How are items listed?",
      sessionId: "session-12345",
      history: [],
    });
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.ok(!text.includes("test-key"));
    const body = JSON.parse(text);
    assert.equal(body.answer, "It lists items.");
    assert.ok(
      body.sources.some(
        (s) => s.path === "src/routes/items.js" && s.line === 2 && /router\.get/.test(s.snippet),
      ),
    );
    assert.ok(!body.sources.some((s) => s.path === "invented.js"));
  });
});

test("API: Lens Agent degrades to a retrieval-only answer when the key is invalid, instead of failing", async () => {
  install({
    repos: { "o/r": makeRepo(FIXTURE) },
    groq: () => groqErr(401, "Invalid API Key", "invalid_api_key"),
  });
  await withServer(async (base) => {
    const res = await post(base, "/api/github/ask", {
      owner: "o",
      repo: "r",
      question: "How are items listed?",
      sessionId: "session-12345",
      history: [],
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, "retrieval");
    assert.match(body.answer, /rejected/);
    assert.ok(body.sources.length > 0 && body.sources.every((s) => s.path));
    assert.ok(!JSON.stringify(body).includes("test-key"));
  });
});

test("API: Lens Agent without any Groq key still answers from retrieval, and rate limits remain real errors", async () => {
  const saved = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    install({ repos: { "o/r": makeRepo(FIXTURE) } });
    await withServer(async (base) => {
      const res = await post(base, "/api/github/ask", {
        owner: "o",
        repo: "r",
        question: "Where are items listed?",
        sessionId: "session-67890",
        history: [],
      });
      const body = await res.json();
      assert.equal(res.status, 200);
      assert.equal(body.mode, "retrieval");
      assert.match(body.answer, /GROQ_API_KEY/);
      assert.match(body.answer, /src\/routes\/items\.js/);
    });
  } finally {
    process.env.GROQ_API_KEY = saved;
  }
  install({
    repos: { "o/r": makeRepo(FIXTURE) },
    groq: () => groqErr(429, "Rate limit reached", "rate_limit_exceeded"),
  });
  await withServer(async (base) => {
    const res = await post(base, "/api/github/ask", {
      owner: "o",
      repo: "r",
      question: "How are items listed?",
      sessionId: "session-24680",
      history: [],
    });
    assert.equal(res.status, 429);
  });
});

/* ---------------------------------------------------------------- Insights */
test("health score: checks are weighted to 100, graded, and ignore vendored files", () => {
  const {
    computeHealth,
    HEALTH_CHECKS,
    computeComposition,
    largestFiles,
  } = require("../services/insights.service");
  assert.equal(
    HEALTH_CHECKS.reduce((sum, check) => sum + check.weight, 0),
    100,
  );
  const bare = computeHealth([{ path: "main.py", type: "blob" }]);
  assert.equal(bare.score, 0);
  assert.equal(bare.grade, "E");
  const full = computeHealth(
    [
      "README.md",
      "LICENSE",
      "CONTRIBUTING.md",
      "SECURITY.md",
      "CHANGELOG.md",
      ".gitignore",
      ".editorconfig",
      "Dockerfile",
      "tsconfig.json",
      "package-lock.json",
      "docs/guide.md",
      "tests/a.test.js",
      "src/a.js",
      ".github/workflows/ci.yml",
    ].map((path) => ({ path, type: "blob" })),
  );
  assert.equal(full.score, 100);
  assert.equal(full.grade, "A");
  const vendored = computeHealth([
    { path: "node_modules/pkg/README.md", type: "blob" },
    { path: "node_modules/pkg/LICENSE", type: "blob" },
  ]);
  assert.equal(vendored.score, 0, "vendored files must not count");
  assert.ok(computeHealth([{ path: "a.py", type: "blob" }]).checks.every((check) => check.hint));
  const tree = [
    { path: "src/a.js", type: "blob", size: 10 },
    { path: "test/a.test.js", type: "blob", size: 30 },
    { path: "README.md", type: "blob", size: 99 },
    { path: "logo.png", type: "blob", size: 500 },
    { path: "node_modules/x.js", type: "blob", size: 9999 },
  ];
  const composition = computeComposition(tree);
  assert.deepEqual(
    [
      composition.counts.source,
      composition.counts.tests,
      composition.counts.docs,
      composition.counts.assets,
    ],
    [1, 1, 1, 1],
  );
  assert.equal(composition.testToSourceRatio, 1);
  assert.deepEqual(
    largestFiles(tree, 2).map((file) => file.path),
    ["logo.png", "README.md"],
  );
});

test("API: insights returns health, composition, technologies and how-to-run for any repository", async () => {
  install({ repos: { "o/r": makeRepo(FIXTURE) } });
  await withServer(async (base) => {
    const res = await nodeFetch(`${base}/api/github/insights?owner=o&repo=r`);
    assert.equal(res.status, 200);
    const { insights } = await res.json();
    assert.equal(insights.repository.fullName, "o/r");
    assert.ok(insights.health.score >= 0 && insights.health.score <= 100);
    assert.ok(insights.health.checks.find((check) => check.id === "readme").passed);
    assert.ok(insights.technologies.some((tech) => tech.name === "Express"));
    assert.ok(insights.composition.total > 0);
    assert.ok(Array.isArray(insights.largestFiles));
    assert.equal((await nodeFetch(`${base}/api/github/insights?owner=o`)).status, 400);
    assert.equal((await nodeFetch(`${base}/api/github/insights?owner=o&repo=ghost`)).status, 404);
  });
});

test("API: report.pdf streams a PDF with a safe filename", async () => {
  delete process.env.GROQ_API_KEY;
  install({ repos: { "o/r": makeRepo(FIXTURE) } });
  try {
    await withServer(async (base) => {
      const res = await nodeFetch(`${base}/api/github/report.pdf?owner=o&repo=r`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/pdf");
      assert.match(res.headers.get("content-disposition"), /r-lensrepo-report\.pdf/);
      assert.equal(
        Buffer.from(await res.arrayBuffer())
          .subarray(0, 5)
          .toString(),
        "%PDF-",
      );
    });
  } finally {
    process.env.GROQ_API_KEY = "test-key";
  }
});

/* ---------------------------------------------------------------- Robustness for arbitrary repositories */
test("huge repositories whose recursive listing GitHub truncates are rebuilt directory by directory", async () => {
  install({ repos: { "o/big": { ...makeRepo(FIXTURE), truncated: true } } });
  const result = await github.analyzeRepository("o", "big");
  const paths = result.tree.map((item) => item.path);
  assert.ok(paths.includes("src/routes/items.js"), "nested files recovered");
  assert.ok(paths.includes("package.json"), "root files kept");
  assert.equal(result.truncated, false, "fully recovered, so not flagged partial");
});

test("branch names containing slashes are resolved from /tree/<ref>/<path> URLs", async () => {
  install({
    repos: { "o/r": { ...makeRepo(FIXTURE), branch: "main", branches: ["main", "feature/login"] } },
  });
  const parsed = parseGitHubUrl("https://github.com/o/r/tree/feature/login/src");
  const result = await github.analyzeRepository("o", "r", parsed.branch, parsed.refCandidates);
  assert.equal(result.repository.selectedBranch, "feature/login");
  await assert.rejects(
    github.analyzeRepository("o", "r", "ghost", ["ghost", "ghost/x"]),
    /Branch not found/,
  );
});

test("repositories containing only binaries still analyze, search and answer gracefully", async () => {
  install({ repos: { "o/bin": makeRepo({ "a.png": "\u0000", "b.zip": "\u0000" }) } });
  const result = await github.analyzeRepository("o", "bin");
  assert.equal(result.stats.files, 2);
  assert.equal(result.stats.primaryLanguage, null);
  const search = await github.searchRepository("o", "bin", "anything");
  assert.deepEqual(search.results, []);
  const context = await github.getRepositoryContext("o", "bin", "What does this project do?");
  assert.deepEqual(context.files, []);
});

/* ---------------------------------------------------------------- Production hardening */
test("security headers, request ids and no-store caching are applied; x-powered-by is hidden", async () => {
  await withServer(async (base) => {
    const res = await nodeFetch(base + "/api/health");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-powered-by"), null);
    assert.match(res.headers.get("x-request-id"), /^[A-Za-z0-9-]{8,}$/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const own = await nodeFetch(base + "/api/health", {
      headers: { "x-request-id": "my-trace-12345" },
    });
    assert.equal(own.headers.get("x-request-id"), "my-trace-12345");
  });
});

test("/api/ready reports capabilities without leaking secrets", async () => {
  await withServer(async (base) => {
    const body = await (await nodeFetch(base + "/api/ready")).json();
    assert.equal(body.status, "ready");
    assert.equal(body.capabilities.lensAgent, true);
    assert.ok(!JSON.stringify(body).includes("test-key"));
  });
});

test("concurrency gate rejects excess in-flight requests with Retry-After and releases slots exactly once", () => {
  const { concurrencyGate } = require("../middleware/limits");
  const gate = concurrencyGate(1, "report");
  const makeRes = () => {
    const handlers = {};
    return {
      headers: {},
      set(k, v) {
        this.headers[k] = v;
      },
      status(code) {
        this.code = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
      on(event, fn) {
        handlers[event] = fn;
      },
      finish: () => handlers.finish && handlers.finish(),
      close: () => handlers.close && handlers.close(),
    };
  };
  let passed = 0;
  const first = makeRes();
  gate({}, first, () => passed++);
  const second = makeRes();
  gate({}, second, () => passed++);
  assert.equal(passed, 1);
  assert.equal(second.code, 503);
  assert.equal(second.headers["Retry-After"], "5");
  first.finish();
  first.close(); // releasing twice must not over-release
  gate({}, makeRes(), () => passed++);
  assert.equal(passed, 2);
  const fourth = makeRes();
  gate({}, fourth, () => passed++);
  assert.equal(fourth.code, 503);
});

test("rate limiting returns 429 with Retry-After once the per-IP budget is spent", async () => {
  const express = require("express");
  process.env.RATE_LIMIT_ASK = "2";
  delete require.cache[require.resolve("../config")];
  delete require.cache[require.resolve("../middleware/limits")];
  const { askLimiter } = require("../middleware/limits");
  const app = express();
  app.use(askLimiter());
  app.get("/", (req, res) => res.json({ ok: true }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await nodeFetch(url)).status);
    assert.deepEqual(statuses, [200, 200, 429]);
    assert.ok(Number((await nodeFetch(url)).headers.get("retry-after")) > 0);
  } finally {
    delete process.env.RATE_LIMIT_ASK;
    delete require.cache[require.resolve("../config")];
    delete require.cache[require.resolve("../middleware/limits")];
    await new Promise((resolve) => server.close(resolve));
  }
});

test("logger redacts secrets however deeply nested", () => {
  const { scrub } = require("../utils/logger");
  const out = scrub({
    a: 1,
    headers: { Authorization: "Bearer gsk_secret", nested: [{ apiKey: "x", ok: "y" }] },
    GROQ_API_KEY: "gsk_secret",
  });
  assert.equal(out.headers.Authorization, "[redacted]");
  assert.equal(out.headers.nested[0].apiKey, "[redacted]");
  assert.equal(out.headers.nested[0].ok, "y");
  assert.equal(out.GROQ_API_KEY, "[redacted]");
  assert.ok(!JSON.stringify(out).includes("gsk_secret"));
});

test("web proxy streams non-API requests to the SSR frontend and reports 502 when it is down", async () => {
  const { createWebProxy } = require("../utils/web-proxy");
  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html", "x-seen-path": req.url });
    res.end("<h1>frontend</h1>");
  });
  await new Promise((resolve) => upstream.listen(0, resolve));
  const express = require("express");
  const app = express();
  app.use(createWebProxy(`http://127.0.0.1:${upstream.address().port}`));
  const gateway = http.createServer(app);
  await new Promise((resolve) => gateway.listen(0, resolve));
  try {
    const res = await nodeFetch(`http://127.0.0.1:${gateway.address().port}/some/page?x=1`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "<h1>frontend</h1>");
    assert.equal(res.headers.get("x-seen-path"), "/some/page?x=1");
  } finally {
    await new Promise((resolve) => upstream.close(resolve));
  }
  const down = await nodeFetch(`http://127.0.0.1:${gateway.address().port}/`);
  assert.equal(down.status, 502);
  await new Promise((resolve) => gateway.close(resolve));
});

test("private or missing repositories explain the GITHUB_TOKEN requirement", async () => {
  install({ repos: {} });
  await withServer(async (base) => {
    const res = await post(base, "/api/github/analyze", { url: "https://github.com/o/secret" });
    assert.equal(res.status, 404);
    assert.match((await res.json()).error, /GITHUB_TOKEN/);
  });
});

/* ---------------------------------------------------------------- doctor */
test("doctor verifies GitHub, Groq key/models and the Lens Agent end to end, with fixes for failures", async () => {
  const { runDoctor } = require("../scripts/doctor");
  install({
    repos: {
      "octocat/Hello-World": makeRepo({
        "README.md": "# Hello World\\n\\nA tiny greeting project used to demonstrate GitHub.\\n",
        "hello.py": "print('hello')\\n",
      }),
    },
    groq: () =>
      groqOk(
        JSON.stringify({
          answer: "It prints a greeting.",
          sources: [{ path: "hello.py", line: 1 }],
          ok: true,
        }),
      ),
  });
  const lines = [];
  const good = await runDoctor({ log: (line) => lines.push(line) });
  assert.equal(good.ok, true, lines.join("\\n"));
  assert.ok(lines.some((line) => /Lens Agent end-to-end/.test(line) && /PASS/.test(line)));
  assert.ok(lines.some((line) => /Groq models.*openai\/gpt-oss-120b/.test(line)));

  // Retired/unknown model configuration is reported as a failure with an actionable fix.
  global.__groqModels = ["some-other-model"];
  try {
    const bad = [];
    const result = await runDoctor({ log: (line) => bad.push(line) });
    assert.equal(result.ok, false);
    assert.ok(bad.some((line) => /FAIL\] Groq models/.test(line)));
    assert.ok(bad.some((line) => /fix: Set GROQ_LENS_MODEL/.test(line)));
  } finally {
    delete global.__groqModels;
  }
});
