process.env.LOG_LEVEL = "silent";
const test = require("node:test");
const assert = require("node:assert/strict");

const { askGroq } = require("../services/lens-groq.service");
const { analyzePdfEvidence } = require("../services/groq.service");
const { generatePdfReport } = require("../services/pdf-report.service");
const {
  cleanReadmeMarkdown,
  classifyFileRole,
  extractSourceSignals,
  extractProjectEvidence,
  classifyRepositoryType,
} = require("../services/pdf-report.service");

test("Lens Agent calls Groq and preserves grounded answer sources", async () => {
  process.env.GROQ_API_KEY = "test-lens-key";
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              answer: "The login route delegates to the auth service.",
              sources: [
                { path: "src/routes/auth.ts", line: 3, snippet: "export async function POST" },
              ],
            }),
          },
        },
      ],
    }),
  });

  try {
    const result = await askGroq(
      "How does login work?",
      { files: [{ path: "src/routes/auth.ts", content: "export async function POST" }] },
      [{ role: "user", content: "Explain the authentication flow." }],
    );
    assert.equal(result.answer, "The login route delegates to the auth service.");
    assert.equal(result.sources[0].path, "src/routes/auth.ts");
  } finally {
    global.fetch = originalFetch;
  }
});

test("Lens Agent reports malformed Groq responses", async () => {
  process.env.GROQ_API_KEY = "test-lens-key";
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ choices: [{ message: { content: " " } }] }),
  });

  try {
    await assert.rejects(
      askGroq("Question", { files: [] }),
      (error) => error.code === "EMPTY_RESPONSE",
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test("PDF analysis uses its separate Groq JSON service", async () => {
  process.env.GROQ_API_KEY = "test-pdf-key";
  const originalFetch = global.fetch;
  global.fetch = async (_url, options) => {
    assert.equal(
      JSON.parse(options.body).model,
      process.env.GROQ_PDF_MODEL || "openai/gpt-oss-20b",
    );
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                problemStatement: "A repository analysis application.",
                objectives: ["Summarize source code"],
                features: [],
                workflows: [],
                limitations: [],
                futureScope: [],
              }),
            },
          },
        ],
      }),
    };
  };

  const evidence = {
    implementationEvidence: [],
    projectDescription: "Test project",
    repositoryType: "application",
    artifactCounts: {},
    routeFiles: [],
    controllerFiles: [],
    modelFiles: [],
    frontendFiles: [],
    features: [],
    planned: [],
  };

  try {
    const result = await analyzePdfEvidence({
      repository: {
        name: "test",
        fullName: "owner/test",
        description: "Test",
        defaultBranch: "main",
      },
      technologies: [],
      evidence,
      files: [{ path: "README.md", content: "# Test" }],
    });
    assert.equal(result.problemStatement, "A repository analysis application.");
  } finally {
    global.fetch = originalFetch;
  }
});

test("PDF report generation completes without Groq configured", async () => {
  delete process.env.GROQ_API_KEY;
  const pdf = await generatePdfReport({
    repository: {
      name: "test",
      fullName: "owner/test",
      description: "Test repository",
      url: "https://github.com/owner/test",
      defaultBranch: "main",
      owner: "owner",
      language: "JavaScript",
      stars: 0,
      forks: 0,
      isPrivate: false,
    },
    tree: [{ path: "README.md", type: "blob" }],
    files: [
      {
        path: "README.md",
        language: "Markdown",
        content: "# Test\n\nA source-backed test repository.",
      },
    ],
  });
  assert.ok(Buffer.isBuffer(pdf));
  assert.ok(pdf.length > 100);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
});

test("README Markdown cleanup removes badges, links, HTML, and formatting", () => {
  const cleaned = cleanReadmeMarkdown(
    [
      '<p align="center"><img src="logo.png"></p>',
      "[![Build](https://img.shields.io/build.svg)](https://example.com)",
      "# Sample project",
      "",
      "A **source-backed** library that parses [configuration](https://example.com/configuration) files.",
      "",
      "## Usage",
      "- Run the CLI",
      "- Inspect generated output",
    ].join("\n"),
  );
  assert.doesNotMatch(cleaned, /<|https?:\/\/|!\[/);
  assert.match(cleaned, /source-backed library/);
  assert.match(cleaned, /Run the CLI/);
});

test("test and fixture files are not application routes", () => {
  assert.equal(classifyFileRole({ path: "test/routes/auth.test.ts" }), "test-or-fixture");
  assert.equal(classifyFileRole({ path: "__tests__/login.spec.js" }), "test-or-fixture");
  assert.equal(classifyFileRole({ path: "fixtures/users.json" }), "test-or-fixture");
  assert.equal(classifyFileRole({ path: "src/routes/auth.ts" }), "application");

  const evidence = extractProjectEvidence(
    [
      {
        path: "test/routes/auth.test.ts",
        content: "describe('auth', () => { it('uses POST /login', () => {}) });",
      },
      {
        path: "src/routes/auth.ts",
        content: "const app = require('express')(); app.post('/login', handler);",
      },
    ],
    [],
  );
  assert.deepEqual(evidence.routeFiles, ["src/routes/auth.ts"]);
});

test("SQL extraction rejects arbitrary strings and comments", () => {
  const noSql = extractSourceSignals({
    path: "src/constants.ts",
    content: "// SELECT is discussed here\nconst example = 'UPDATE status in documentation only';",
  });
  assert.deepEqual(noSql.sql, []);

  const genuineSql = extractSourceSignals({
    path: "src/db/repository.ts",
    content: "const result = await db.query(`SELECT id, name FROM users WHERE active = 1;`);",
  });
  assert.ok(genuineSql.sql.length > 0);
  assert.match(genuineSql.sql[0], /SELECT/i);
});

test("repository type and feature extraction stay evidence-driven", () => {
  const libraryEvidence = extractProjectEvidence(
    [
      {
        path: "README.md",
        content: "# Parser\n\nA configuration parser with no server or browser boundary.",
      },
      { path: "src/parser.py", content: "def parse_config(path):\n    return open(path).read()" },
      {
        path: "src/validator.py",
        content: "def validate_config(config):\n    return bool(config)",
      },
    ],
    [],
  );
  libraryEvidence.repositoryType = classifyRepositoryType(libraryEvidence);
  assert.match(libraryEvidence.repositoryType, /library|collection|software|source-code/i);
  assert.equal(libraryEvidence.architecture.frontend, false);
  assert.equal(libraryEvidence.architecture.backend, false);
  assert.equal(libraryEvidence.architecture.database, false);
});
