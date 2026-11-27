const GITHUB_API = process.env.GITHUB_API_URL || "https://api.github.com";
const RAW_BASE = process.env.GITHUB_RAW_URL || "https://raw.githubusercontent.com";
const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20000;
const MAX_SEARCH_RESULTS = 30;
const MAX_SEARCH_FILES = 300;
const MAX_CONTEXT_SCAN_FILES = 160;
const MAX_CONTEXT_FILES = 6;
const FETCH_CONCURRENCY = 8;
const CACHE_TTL_MS = 10 * 60 * 1000;
const contextCharBudget = () => Number(process.env.LENS_CONTEXT_CHARS) || 24000;

/* ----------------------------------------------------------------------------------------------
 * Bounded TTL/LRU cache so a long-running server cannot grow without limit or serve stale data.
 * -------------------------------------------------------------------------------------------- */
class TtlCache {
  constructor({
    ttlMs = CACHE_TTL_MS,
    maxEntries = 500,
    maxBytes = 64 * 1024 * 1024,
    sizeOf = () => 1,
  } = {}) {
    Object.assign(this, { ttlMs, maxEntries, maxBytes, sizeOf });
    this.map = new Map();
    this.bytes = 0;
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expires < Date.now()) {
      this.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    this.delete(key);
    const size = this.sizeOf(value);
    this.map.set(key, { value, size, expires: Date.now() + this.ttlMs });
    this.bytes += size;
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      this.delete(oldest);
    }
  }

  delete(key) {
    const entry = this.map.get(key);
    if (entry) {
      this.bytes -= entry.size;
      this.map.delete(key);
    }
  }

  clear() {
    this.map.clear();
    this.bytes = 0;
  }
}

const repositoryCache = new TtlCache({ maxEntries: 200 });
const repositoryTreeCache = new TtlCache({
  maxEntries: 50,
  maxBytes: 32 * 1024 * 1024,
  sizeOf: (tree) => tree.items.length * 120,
});
const fileContentCache = new TtlCache({
  maxEntries: 4000,
  maxBytes: 96 * 1024 * 1024,
  sizeOf: (file) => file.content.length * 2 + 200,
});
const inflight = new Map();

/** Collapses concurrent identical requests (e.g. several search files asked for at once). */
function dedupe(key, factory) {
  if (inflight.has(key)) return inflight.get(key);
  const promise = factory().finally(() => inflight.delete(key));
  inflight.set(key, promise);
  return promise;
}

function clearCaches() {
  repositoryCache.clear();
  repositoryTreeCache.clear();
  fileContentCache.clear();
  inflight.clear();
}

/* ----------------------------------------------------------------------------------------------
 * Generic query vocabulary. Nothing here is specific to a particular repository: these are common
 * software-engineering concepts used to broaden a natural-language question.
 * -------------------------------------------------------------------------------------------- */
const SEARCH_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "be",
  "can",
  "code",
  "does",
  "do",
  "explain",
  "find",
  "for",
  "from",
  "give",
  "how",
  "i",
  "implementation",
  "implemented",
  "in",
  "into",
  "is",
  "it",
  "me",
  "of",
  "on",
  "or",
  "please",
  "show",
  "tell",
  "that",
  "the",
  "their",
  "there",
  "these",
  "this",
  "to",
  "used",
  "uses",
  "using",
  "was",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
  "work",
  "works",
  "you",
  "your",
  "about",
  "any",
  "all",
  "has",
  "have",
  "happen",
  "happens",
  "handled",
  "handle",
  "handles",
  "located",
  "line",
  "lines",
  "file",
  "files",
]);
const CONCEPT_GROUPS = [
  [
    "auth",
    "authentication",
    "authenticate",
    "authorize",
    "authorization",
    "login",
    "logout",
    "signin",
    "signup",
    "session",
    "token",
    "jwt",
    "oauth",
    "password",
    "credential",
  ],
  [
    "database",
    "db",
    "sql",
    "query",
    "schema",
    "migration",
    "model",
    "orm",
    "postgres",
    "mysql",
    "sqlite",
    "mongo",
    "mongoose",
    "prisma",
    "sequelize",
  ],
  ["route", "router", "routing", "endpoint", "api", "handler", "controller", "middleware"],
  ["config", "configuration", "settings", "env", "environment", "dotenv"],
  ["test", "tests", "testing", "spec", "jest", "vitest", "pytest", "mocha"],
  ["error", "errors", "exception", "exceptions", "failure", "catch"],
  ["build", "bundle", "compile", "webpack", "vite", "rollup", "tsc"],
  ["deploy", "deployment", "docker", "dockerfile", "pipeline", "workflow", "kubernetes", "ci"],
  ["state", "store", "redux", "reducer", "zustand", "context"],
  ["component", "components", "page", "pages", "view", "views", "render", "ui", "frontend"],
  ["log", "logs", "logging", "logger"],
  ["cache", "caching", "redis", "memoize"],
  ["upload", "download", "storage", "s3", "multipart"],
  ["payment", "payments", "stripe", "billing", "checkout"],
  ["email", "mail", "smtp", "notification", "notifications"],
];
const OVERVIEW_WORDS = new Set([
  "overview",
  "architecture",
  "architectural",
  "project",
  "repo",
  "repository",
  "structure",
  "summary",
  "summarize",
  "purpose",
  "setup",
  "install",
  "stack",
  "tech",
  "technology",
  "technologies",
  "layout",
  "folder",
  "folders",
  "directory",
  "directories",
  "entry",
  "start",
  "run",
  "overall",
  "design",
  "describe",
  "description",
  "readme",
  "introduction",
  "app",
  "application",
  "system",
  "works",
]);

const IMPLEMENTATION_PATH_WEIGHTS = [
  ["/controller", 6],
  ["/route", 6],
  ["/model", 5],
  ["/service", 5],
  ["/component", 4],
  ["/api/", 5],
  ["/lib/", 3],
  ["/src/", 2],
  ["/server", 3],
  ["/backend", 3],
];
const DOCUMENTATION_EXTENSIONS = new Set(["md", "mdx", "txt", "rst", "adoc"]);
const BINARY_EXTENSIONS = new Set([
  "7z",
  "avi",
  "bmp",
  "class",
  "dll",
  "doc",
  "docx",
  "eot",
  "gif",
  "gz",
  "ico",
  "jar",
  "jpeg",
  "jpg",
  "mov",
  "mp3",
  "mp4",
  "otf",
  "pdf",
  "png",
  "pyc",
  "so",
  "svg",
  "tar",
  "ttf",
  "webp",
  "woff",
  "woff2",
  "zip",
  "exe",
  "bin",
  "dylib",
  "wasm",
  "psd",
  "ai",
  "heic",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "parquet",
  "pkl",
  "onnx",
  "pt",
  "h5",
]);
const NOISE_PATH =
  /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.next|\.nuxt|\.output|\.git|\.venv|venv|__pycache__|target|\.gradle|\.idea|\.vscode|bower_components|third_party)\//i;
const NOISE_FILE =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock|go\.sum)$|\.min\.(js|css)$|\.(map|lock)$/i;
const REPORT_SOURCE_EXTENSIONS =
  /\.(html|css|scss|js|jsx|ts|tsx|mjs|cjs|py|pyi|java|kt|kts|go|rs|rb|php|cs|fs|swift|c|h|cpp|hpp|sql|vue|svelte|dart|scala|sh|lua)$/i;
const REPORT_SOURCE_DIRECTORIES =
  /(^|\/)(frontend|public|client|src|app|server|backend|lib|components|pages|api|services|hooks|utils|views|templates|cmd|pkg|internal)\//i;
// Tests, examples, docs and benchmarks are rarely the best answer unless the question is about them.
const NON_PRIMARY_PATH =
  /(^|\/)(tests?|__tests__|spec|specs|examples?|samples?|benchmarks?|fixtures?|docs?|demo|demos)(\/|$)|\.(test|spec)\.[^.]+$|\.test-d\.ts$|(^|\/)(test|benchmark)\.[^.]+$/i;
const WANTS_NON_PRIMARY =
  /^(tests?|testing|specs?|examples?|samples?|docs?|documentation|benchmarks?|fixtures?|demos?|mocks?|usage)$/;
const MANIFEST_NAMES = new Set([
  "package.json",
  "requirements.txt",
  "pyproject.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "cargo.toml",
  "go.mod",
  "composer.json",
  "gemfile",
  "pubspec.yaml",
  "mix.exs",
  "setup.py",
  "setup.cfg",
  "pipfile",
]);

function getHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "LensRepo",
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  return headers;
}

async function timedFetch(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function rateLimitError(response) {
  const error = new Error("GitHub API rate limit exceeded");
  const reset = Number(response.headers?.get?.("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) error.resetAt = new Date(reset * 1000).toISOString();
  error.hint = process.env.GITHUB_TOKEN
    ? "The configured GITHUB_TOKEN has exhausted its quota."
    : "Set GITHUB_TOKEN in server/.env to raise the limit from 60 to 5,000 requests per hour.";
  return error;
}

async function githubRequest(endpoint, notFoundMessage = "Repository not found") {
  let response;
  try {
    response = await timedFetch(`${GITHUB_API}${endpoint}`, { headers: getHeaders() });
  } catch {
    throw new Error("Unable to reach GitHub");
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => null);
    const message = String(errorData?.message || "");
    if (response.status === 404) throw new Error(notFoundMessage);
    if (response.status === 409 && /empty/i.test(message)) throw new Error("Repository is empty");
    if (response.status === 401) throw new Error("GitHub authentication failed");
    if (
      response.status === 429 ||
      (response.status === 403 &&
        (response.headers.get("x-ratelimit-remaining") === "0" ||
          /rate limit|abuse|secondary/i.test(message)))
    ) {
      throw rateLimitError(response);
    }
    if (response.status === 403 || response.status === 451)
      throw new Error("Repository is inaccessible");
    throw new Error(message || `GitHub API error: ${response.status}`);
  }

  return response.json();
}

function validateRepositoryPart(value, label) {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9._-]+$/.test(value) ||
    value === "." ||
    value === ".."
  ) {
    throw new Error(`Invalid ${label}`);
  }
}

function validateBranch(branch) {
  if (branch === undefined || branch === null || branch === "") return undefined;
  if (
    typeof branch !== "string" ||
    branch.length > 255 ||
    /[\s~^:?*[\\]|\.\./.test(branch) ||
    branch.startsWith("/") ||
    branch.endsWith("/")
  ) {
    throw new Error("Invalid branch");
  }
  return branch;
}

function validateFilePath(path) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.endsWith("/") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  ) {
    throw new Error("Invalid file path");
  }
}

const encodePath = (path) =>
  path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");

async function getRepository(owner, repo) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");

  const key = `${owner}/${repo}`.toLowerCase();
  const cached = repositoryCache.get(key);
  if (cached) return cached;

  return dedupe(`repo:${key}`, async () => {
    const data = await githubRequest(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    );
    const repository = {
      name: data.name,
      fullName: data.full_name,
      owner: data.owner?.login || owner,
      description: data.description,
      url: data.html_url,
      defaultBranch: data.default_branch,
      language: data.language,
      stars: data.stargazers_count,
      forks: data.forks_count,
      isPrivate: data.private,
      isArchived: Boolean(data.archived),
      topics: Array.isArray(data.topics) ? data.topics : [],
      license: data.license?.spdx_id || null,
      updatedAt: data.updated_at,
      pushedAt: data.pushed_at,
    };
    repositoryCache.set(key, repository);
    return repository;
  });
}

async function resolveBranch(owner, repo, branch) {
  const requested = validateBranch(branch);
  if (requested) return requested;
  return (await getRepository(owner, repo)).defaultBranch;
}

/** Returns { items, truncated }. Branch-not-found is reported as such rather than as a missing repository. */
async function loadTree(owner, repo, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  const cacheKey = `${owner}/${repo}@${branch}`.toLowerCase();
  const cached = repositoryTreeCache.get(cacheKey);
  if (cached) return cached;

  return dedupe(`tree:${cacheKey}`, async () => {
    const base = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`;
    const data = await githubRequest(
      `${base}/${encodeURIComponent(branch)}?recursive=1`,
      "Branch not found",
    );
    if (!Array.isArray(data?.tree)) throw new Error("GitHub returned an invalid repository tree");

    const toItem = (item, prefix = "") => ({
      path: prefix ? `${prefix}/${item.path}` : item.path,
      type: item.type,
      sha: item.sha,
      size: typeof item.size === "number" ? item.size : null,
    });
    let items = data.tree
      .filter((item) => item.type === "blob" || item.type === "tree")
      .map((item) => toItem(item));
    let truncated = Boolean(data.truncated);

    // GitHub caps a recursive listing (~100k entries / 7 MB). Rebuild the tree one top-level directory at a time so
    // huge monorepos are still explorable; anything that still cannot be listed keeps the "partial" flag.
    if (truncated) {
      try {
        const rootListing = await githubRequest(
          `${base}/${encodeURIComponent(branch)}`,
          "Branch not found",
        );
        const rootEntries = Array.isArray(rootListing?.tree) ? rootListing.tree : [];
        const directories = rootEntries.filter((entry) => entry.type === "tree");
        const expanded = rootEntries
          .filter((entry) => entry.type === "blob")
          .map((entry) => toItem(entry));
        const MAX_DIRECTORIES = 80;
        let complete = directories.length <= MAX_DIRECTORIES;
        const results = await mapPool(
          directories.slice(0, MAX_DIRECTORIES),
          4,
          async (directory) => {
            try {
              const sub = await githubRequest(
                `${base}/${encodeURIComponent(directory.sha)}?recursive=1`,
                "Branch not found",
              );
              if (!Array.isArray(sub?.tree)) return null;
              if (sub.truncated) complete = false;
              return [
                toItem(directory),
                ...sub.tree
                  .filter((entry) => entry.type === "blob" || entry.type === "tree")
                  .map((entry) => toItem(entry, directory.path)),
              ];
            } catch {
              complete = false;
              return null;
            }
          },
        );
        const merged = [...expanded, ...results.flatMap((entries) => entries || [])];
        if (merged.length > items.length) {
          items = merged;
          truncated = !complete;
        }
      } catch {
        // Keep the partial recursive listing GitHub gave us.
      }
    }

    const result = { items, truncated };
    repositoryTreeCache.set(cacheKey, result);
    return result;
  });
}

async function getRepositoryTree(owner, repo, branch) {
  return (await loadTree(owner, repo, branch)).items;
}

const LANGUAGE_BY_EXTENSION = {
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  py: "Python",
  pyi: "Python",
  java: "Java",
  kt: "Kotlin",
  kts: "Kotlin",
  go: "Go",
  rs: "Rust",
  rb: "Ruby",
  php: "PHP",
  cs: "C#",
  fs: "F#",
  swift: "Swift",
  c: "C",
  h: "C",
  cpp: "C++",
  cc: "C++",
  hpp: "C++",
  scala: "Scala",
  dart: "Dart",
  lua: "Lua",
  r: "R",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  ps1: "PowerShell",
  sql: "SQL",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  sass: "Sass",
  less: "Less",
  vue: "Vue",
  svelte: "Svelte",
  md: "Markdown",
  mdx: "Markdown",
  json: "JSON",
  yml: "YAML",
  yaml: "YAML",
  toml: "TOML",
  xml: "XML",
  ipynb: "Jupyter Notebook",
  tf: "Terraform",
  proto: "Protocol Buffers",
  graphql: "GraphQL",
  gql: "GraphQL",
  ex: "Elixir",
  exs: "Elixir",
  hs: "Haskell",
  clj: "Clojure",
  jl: "Julia",
};
const NON_PROGRAMMING_LANGUAGES = new Set(["Markdown", "JSON", "YAML", "TOML", "XML"]);

function getLanguage(path) {
  const name = path.split("/").pop() || "";
  if (/^dockerfile/i.test(name)) return "Dockerfile";
  if (/^makefile$/i.test(name)) return "Makefile";
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return LANGUAGE_BY_EXTENSION[extension] || "Text";
}

function computeStats(tree) {
  const counts = new Map();
  let files = 0;
  let folders = 0;
  for (const item of tree) {
    if (item.type === "tree") {
      folders += 1;
      continue;
    }
    files += 1;
    if (NOISE_PATH.test(item.path)) continue;
    const language = getLanguage(item.path);
    if (language !== "Text") counts.set(language, (counts.get(language) || 0) + 1);
  }
  const languages = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));
  const primary =
    languages.find(
      (entry) =>
        !NON_PROGRAMMING_LANGUAGES.has(entry.name) &&
        !["HTML", "CSS", "SCSS", "Text"].includes(entry.name),
    ) || languages[0];
  return {
    files,
    folders,
    languages: languages.slice(0, 12),
    primaryLanguage: primary?.name || null,
  };
}

/* ----------------------------------------------------------------------------------------------
 * File content. Public repositories are read from raw.githubusercontent.com, which does not consume
 * the (60/hour unauthenticated) REST API quota; with GITHUB_TOKEN the contents API is used so private
 * repositories the token can read also work.
 * -------------------------------------------------------------------------------------------- */
function decodeTextFile(buffer) {
  if (buffer.length > MAX_TEXT_FILE_BYTES) throw new Error("File is too large to display");
  if (buffer.includes(0))
    throw new Error("File content is unavailable because the file is binary or unsupported");
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

async function fetchRawFile(owner, repo, ref, path) {
  const url = `${RAW_BASE}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodePath(ref)}/${encodePath(path)}`;
  let response;
  try {
    response = await timedFetch(url, { headers: { "User-Agent": "LensRepo" } });
  } catch {
    return { status: "unreachable" };
  }
  if (response.status === 404) return { status: "not_found" };
  if (!response.ok) return { status: "error" };
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_TEXT_FILE_BYTES)
    throw new Error("File is too large to display");
  return { status: "ok", buffer: Buffer.from(await response.arrayBuffer()) };
}

async function fetchContentsFile(owner, repo, ref, path) {
  const data = await githubRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
    "File not found",
  );
  if (Array.isArray(data)) throw new Error("Path is a directory");
  if (data.type !== "file") throw new Error("Unsupported GitHub content type");
  if (typeof data.size === "number" && data.size > MAX_TEXT_FILE_BYTES)
    throw new Error("File is too large to display");
  if (data.encoding !== "base64" || !data.content) {
    throw new Error("File content is unavailable because the file is binary or unsupported");
  }
  return Buffer.from(data.content.replace(/\s/g, ""), "base64");
}

async function getRepositoryFile(owner, repo, path, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  validateFilePath(path);

  const ref = await resolveBranch(owner, repo, branch);
  const cacheKey = `${owner}/${repo}@${ref}:${path}`.toLowerCase();
  const cached = fileContentCache.get(cacheKey);
  if (cached) return cached;

  return dedupe(`file:${cacheKey}`, async () => {
    let buffer = null;
    if (!process.env.GITHUB_TOKEN) {
      const raw = await fetchRawFile(owner, repo, ref, path);
      if (raw.status === "ok") buffer = raw.buffer;
      else if (raw.status === "not_found") {
        // A directory (or private repo) is also a raw 404; ask the API once to give the right error.
        const tree = repositoryTreeCache.get(`${owner}/${repo}@${ref}`.toLowerCase());
        if (tree?.items.some((item) => item.path === path && item.type === "tree"))
          throw new Error("Path is a directory");
        if (tree?.items.some((item) => item.path === path && item.type === "blob")) {
          buffer = await fetchContentsFile(owner, repo, ref, path);
        } else {
          throw new Error("File not found");
        }
      }
    }
    if (!buffer) buffer = await fetchContentsFile(owner, repo, ref, path);

    const file = { path, language: getLanguage(path), content: decodeTextFile(buffer) };
    fileContentCache.set(cacheKey, file);
    return file;
  });
}

const SKIPPABLE_FILE_ERRORS = (error) =>
  error.message === "File is too large to display" ||
  error.message.includes("binary or unsupported") ||
  error.message === "File not found" ||
  error.message === "Path is a directory" ||
  error.message === "Unsupported GitHub content type";

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

/** Loads files in parallel; unreadable files are skipped, fatal errors (rate limit, network) propagate. */
async function loadFiles(owner, repo, ref, items) {
  const loaded = await mapPool(items, FETCH_CONCURRENCY, async (item) => {
    try {
      return await getRepositoryFile(owner, repo, item.path, ref);
    } catch (error) {
      if (SKIPPABLE_FILE_ERRORS(error)) return null;
      throw error;
    }
  });
  return loaded.filter(Boolean);
}

/* ----------------------------------------------------------------------------------------------
 * Query understanding and scoring
 * -------------------------------------------------------------------------------------------- */
function stem(term) {
  if (term.length > 5 && term.endsWith("ies")) return `${term.slice(0, -3)}y`;
  if (term.length > 5 && /(sses|xes|ches|shes)$/.test(term)) return term.slice(0, -2);
  if (term.length > 4 && term.endsWith("s") && !term.endsWith("ss")) return term.slice(0, -1);
  if (term.length > 6 && term.endsWith("ing")) return term.slice(0, -3);
  if (term.length > 5 && term.endsWith("ed")) return term.slice(0, -2);
  return term;
}

function getQuestionTerms(question) {
  const baseTerms = String(question || "")
    .toLowerCase()
    // Two-word forms people actually type, normalised to the identifiers code uses.
    .replace(/\blog[\s-]?in\b/g, "login")
    .replace(/\blog[\s-]?out\b/g, "logout")
    .replace(/\bsign[\s-]?in\b/g, "signin")
    .replace(/\bsign[\s-]?up\b/g, "signup")
    .replace(/[^a-z0-9_./-]+/g, " ")
    .split(/\s+/)
    .map((term) => term.replace(/^[./-]+|[./-]+$/g, ""))
    .filter((term) => term.length >= 2 && !SEARCH_STOP_WORDS.has(term));

  const original = new Set();
  for (const term of baseTerms) {
    original.add(term);
    const stemmed = stem(term);
    if (stemmed.length >= 3) original.add(stemmed);
  }

  const synonyms = new Set();
  for (const group of CONCEPT_GROUPS) {
    if (group.some((word) => original.has(word)))
      group.forEach((word) => !original.has(word) && synonyms.add(word));
  }

  const originalList = [...original];
  return {
    original: originalList,
    // `expanded` keeps its historical meaning (every term worth matching), capped to keep scans cheap.
    expanded: [...originalList, ...synonyms].slice(0, 40),
    synonyms: [...synonyms].slice(0, 30),
    overview: baseTerms.some((term) => OVERVIEW_WORDS.has(term)) || baseTerms.length === 0,
  };
}

function getPathRoleWeight(path) {
  const normalizedPath = `/${path.toLowerCase()}`;
  return IMPLEMENTATION_PATH_WEIGHTS.reduce(
    (weight, [marker, value]) =>
      normalizedPath.includes(marker) ? Math.max(weight, value) : weight,
    0,
  );
}

function getFileEvidence(path) {
  const extension = path.split(".").pop()?.toLowerCase();
  return DOCUMENTATION_EXTENSIONS.has(extension) || /(^|\/)(readme|docs?)(\/|\.|$)/i.test(path)
    ? "documentation"
    : "implementation";
}

/** Score of how well a path matches the terms. The role bonus only applies when a term matched. */
function scorePath(path, terms) {
  const normalizedPath = path.toLowerCase();
  const basename = normalizedPath.split("/").pop() || normalizedPath;
  const stemName = basename.replace(/\.[^.]+$/, "");
  let score = 0;
  for (const term of terms.original) {
    if (stemName === term) score += 45;
    else if (basename.includes(term)) score += 24;
    else if (normalizedPath.includes(term)) score += 14;
  }
  for (const term of terms.synonyms) {
    if (basename.includes(term)) score += 6;
    else if (normalizedPath.includes(term)) score += 3;
  }
  return score > 0 ? score + getPathRoleWeight(path) : 0;
}

function isSearchableFile(item) {
  if (item.type !== "blob") return false;
  if (NOISE_PATH.test(item.path) || NOISE_FILE.test(item.path)) return false;
  const extension = item.path.split(".").pop()?.toLowerCase();
  if (BINARY_EXTENSIONS.has(extension)) return false;
  return typeof item.size !== "number" || item.size <= MAX_TEXT_FILE_BYTES;
}

function isManifest(path) {
  return MANIFEST_NAMES.has((path.split("/").pop() || "").toLowerCase());
}

function isAnchorFile(path) {
  const name = (path.split("/").pop() || "").toLowerCase();
  const depth = path.split("/").length;
  if (depth <= 2 && /^readme(\.[a-z]+)?$/.test(name)) return true;
  if (depth <= 2 && isManifest(path)) return true;
  return (
    depth <= 3 && /^(index|main|app|server|application|manage|__main__|cli|lib)\.[a-z]+$/.test(name)
  );
}

function countOccurrences(lowerContent, term) {
  let count = 0;
  let from = 0;
  while (count < 50) {
    const at = lowerContent.indexOf(term, from);
    if (at === -1) break;
    count += 1;
    from = at + term.length;
  }
  return count;
}

/** Content relevance: weighted term frequency with diminishing returns plus a bonus for term coverage. */
function scoreContent(path, content, terms) {
  const lower = content.toLowerCase();
  let score = scorePath(path, terms);
  let matchedOriginal = 0;
  for (const term of terms.original) {
    const hits = countOccurrences(lower, term);
    if (hits) {
      matchedOriginal += 1;
      score += 6 + Math.min(Math.log2(hits + 1) * 5, 20);
    }
  }
  for (const term of terms.synonyms) {
    const hits = countOccurrences(lower, term);
    if (hits) score += 1 + Math.min(Math.log2(hits + 1), 4);
  }
  if (terms.original.length > 1 && matchedOriginal === terms.original.length) score += 25;
  if (terms.original.length > 1 && lower.includes(terms.original.join(" "))) score += 40;
  return score;
}

/** Code identifiers named in a question: `backticked`, camelCase, PascalCase or snake_case tokens. */
function extractIdentifiers(question) {
  const found = new Set();
  for (const match of String(question).matchAll(/`([^`\s]{2,80})`/g)) found.add(match[1]);
  for (const match of String(question).matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]{2,60})\b/g)) {
    const token = match[1];
    if (
      /[a-z][A-Z]/.test(token) ||
      (/^[A-Z][a-z0-9]+/.test(token) && /[A-Z]/.test(token.slice(1))) ||
      /_/.test(token) ||
      (/^[A-Z][a-z]{2,}$/.test(token) &&
        !/^(What|Where|How|Why|When|Which|Does|Explain|Show|Tell|Give|Find|Can|Is|Are)$/.test(
          token,
        ))
    ) {
      found.add(token);
    }
  }
  return [...found].slice(0, 6);
}

function definitionLineNumbers(content, identifiers) {
  if (!identifiers.length) return [];
  const escaped = identifiers.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const pattern = new RegExp(
    `^\\s*(?:export\\s+)?(?:default\\s+)?(?:public\\s+|private\\s+|protected\\s+|static\\s+|abstract\\s+|final\\s+|async\\s+|pub\\s+)*(?:class|interface|enum|struct|trait|type|function|def|func|fn|const|let|var|object|impl|module)\\s+(?:${escaped})\\b|^\\s*(?:${escaped})\\s*[:=]\\s*(?:async\\s*)?(?:function|\\(|class)`,
  );
  const lines = [];
  content.split("\n").forEach((line, index) => {
    if (lines.length < 20 && pattern.test(line)) lines.push(index + 1);
  });
  return lines;
}

function matchingLineNumbers(content, termList) {
  const lines = [];
  const split = content.split("\n");
  for (let index = 0; index < split.length && lines.length < 400; index += 1) {
    const lower = split[index].toLowerCase();
    if (termList.some((term) => lower.includes(term))) lines.push(index + 1);
  }
  return lines;
}

/**
 * Windows of numbered source around the given lines. Lines are taken in priority order (definitions
 * first) until the character budget is used, then windows are merged and returned in file order.
 */
function buildSegments(content, priorityLines, maxChars) {
  if (content.length <= maxChars) return [{ startLine: 1, content }];
  const lines = content.split("\n");
  const anchors = priorityLines.length ? priorityLines : [1];
  let ranges = [];
  let used = 0;
  for (const line of anchors) {
    if (ranges.some((range) => line >= range.start && line <= range.end)) continue;
    const start = Math.max(1, line - 8);
    const end = Math.min(lines.length, line + 22);
    const size = lines.slice(start - 1, end).join("\n").length;
    if (used + size > maxChars && ranges.length) break;
    ranges.push({ start, end });
    used += size;
  }
  ranges = ranges
    .sort((a, b) => a.start - b.start)
    .reduce((merged, range) => {
      const last = merged[merged.length - 1];
      if (last && range.start <= last.end + 3) last.end = Math.max(last.end, range.end);
      else merged.push({ ...range });
      return merged;
    }, []);
  const segments = [];
  let budget = maxChars;
  for (const range of ranges) {
    let text = lines.slice(range.start - 1, range.end).join("\n");
    if (text.length > budget) text = text.slice(0, Math.max(0, budget));
    if (!text) break;
    segments.push({ startLine: range.start, content: text });
    budget -= text.length;
    if (budget <= 0) break;
  }
  return segments.length ? segments : [{ startLine: 1, content: content.slice(0, maxChars) }];
}

function buildOutline(tree, maxLines = 60) {
  const files = tree.filter((item) => item.type === "blob" && !NOISE_PATH.test(item.path));
  const top = new Map();
  for (const item of files) {
    const [first, ...rest] = item.path.split("/");
    const entry = top.get(first) || { files: 0, isDir: rest.length > 0 };
    entry.files += 1;
    entry.isDir = entry.isDir || rest.length > 0;
    top.set(first, entry);
  }
  const lines = [...top.entries()]
    .sort((a, b) => Number(b[1].isDir) - Number(a[1].isDir) || a[0].localeCompare(b[0]))
    .slice(0, maxLines)
    .map(([name, info]) => (info.isDir ? `${name}/ (${info.files} files)` : name));
  return lines;
}

/* ----------------------------------------------------------------------------------------------
 * Search
 * -------------------------------------------------------------------------------------------- */
async function searchRepository(owner, repo, query, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  if (typeof query !== "string" || !query.trim() || query.length > 200)
    throw new Error("Invalid search query");

  const ref = await resolveBranch(owner, repo, branch);
  const { items: tree, truncated } = await loadTree(owner, repo, ref);
  const phrase = query.trim().toLowerCase();
  const terms = getQuestionTerms(query);
  // For literal code search, match what the user typed, not just stems/synonyms.
  const literalTerms = [
    ...new Set([...phrase.split(/\s+/).filter((term) => term.length >= 2), ...terms.original]),
  ];

  const pathResults = tree
    .filter((item) => !NOISE_PATH.test(item.path))
    .map((item) => {
      const lowerPath = item.path.toLowerCase();
      let score = lowerPath.includes(phrase) ? 80 : 0;
      if (
        !score &&
        literalTerms.length > 1 &&
        literalTerms.every((term) => lowerPath.includes(term))
      )
        score = 50;
      if (!score) score = Math.min(scorePath(item.path, terms), 45);
      return { item, score };
    })
    .filter(({ score }) => score >= 24)
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map(({ item, score }) => ({
      path: item.path,
      type: item.type === "tree" ? "folder" : "file",
      matchType: "path",
      line: null,
      snippet: item.type === "tree" ? `Folder: ${item.path}` : `File: ${item.path}`,
      score,
    }));

  const searchable = tree
    .filter(isSearchableFile)
    .map((item) => ({
      item,
      rank:
        scorePath(item.path, terms) +
        (REPORT_SOURCE_EXTENSIONS.test(item.path) ? 2 : 0) -
        (item.size || 0) / 200000,
    }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_SEARCH_FILES)
    .map(({ item }) => item);

  const results = [];
  const files = await loadFiles(owner, repo, ref, searchable);
  for (const file of files) {
    const fileResults = [];
    const lines = file.content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      const lower = lines[index].toLowerCase();
      const hasPhrase = lower.includes(phrase);
      const matched = hasPhrase
        ? literalTerms.length
        : literalTerms.filter((term) => lower.includes(term)).length;
      const qualifies =
        hasPhrase ||
        (literalTerms.length > 1
          ? matched >= Math.max(2, Math.ceil(literalTerms.length * 0.6))
          : matched >= 1);
      if (!qualifies) continue;
      fileResults.push({
        path: file.path,
        type: "file",
        matchType: "content",
        line: index + 1,
        snippet: lines[index].trim().slice(0, 240) || "(matching blank line)",
        score: (hasPhrase ? 100 : 0) + matched * 10 + Math.min(scorePath(file.path, terms), 20),
      });
      if (fileResults.length >= 400) break;
    }
    results.push(...fileResults.sort((a, b) => b.score - a.score).slice(0, 3));
  }

  const combined = [...pathResults, ...results]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_SEARCH_RESULTS)
    .map(({ score, ...result }) => result);

  const totalFiles = tree.filter((item) => item.type === "blob").length;
  return {
    results: combined,
    partial: truncated || searchable.length < tree.filter(isSearchableFile).length,
    searchedFiles: files.length,
    totalFiles,
  };
}

/* ----------------------------------------------------------------------------------------------
 * Lens Agent context
 * -------------------------------------------------------------------------------------------- */
async function getRepositoryContext(owner, repo, question, branch, history = []) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  if (typeof question !== "string" || question.trim().length < 3 || question.length > 1000)
    throw new Error("Invalid question");

  const ref = await resolveBranch(owner, repo, branch);
  const currentTerms = getQuestionTerms(question);
  const historyTerms = getQuestionTerms(
    history
      .filter((m) => m?.role === "user" && typeof m.content === "string")
      .map((m) => m.content)
      .join(" "),
  );
  const { items: tree, truncated } = await loadTree(owner, repo, ref);
  const allFiles = tree.filter((item) => item.type === "blob");
  const searchable = tree.filter(isSearchableFile);
  const overviewQuestion = currentTerms.overview || currentTerms.original.length === 0;

  const pathScore = (item) =>
    scorePath(item.path, currentTerms) * 4 + scorePath(item.path, historyTerms);
  const ranked = searchable
    .map((item) => ({
      item,
      rank:
        pathScore(item) +
        (isAnchorFile(item.path) ? (overviewQuestion ? 80 : 8) : 0) +
        (REPORT_SOURCE_EXTENSIONS.test(item.path) ? getPathRoleWeight(item.path) : 0) -
        (item.size || 0) / 250000,
    }))
    .sort((a, b) => b.rank - a.rank);

  const toScan = ranked.slice(0, MAX_CONTEXT_SCAN_FILES).map(({ item }) => item);
  const loaded = await loadFiles(owner, repo, ref, toScan);

  const termsForLines = [
    ...new Set([
      ...currentTerms.original,
      ...currentTerms.synonyms.slice(0, 8),
      ...historyTerms.original.slice(0, 6),
    ]),
  ];
  const identifiers = extractIdentifiers(question);
  const wantsNonPrimary = currentTerms.original.some((term) => WANTS_NON_PRIMARY.test(term));
  const scored = loaded
    .map((file) => {
      const item = toScan.find((entry) => entry.path === file.path);
      const anchor = isAnchorFile(file.path);
      const depth = file.path.split("/").length;
      // Overview questions are about the whole project: favour anchors and shallow files over term frequency.
      const contentWeight = overviewQuestion ? 1 : 4;
      const content = currentTerms.original.length
        ? scoreContent(file.path, file.content, currentTerms) * contentWeight
        : 0;
      const historyScore = historyTerms.original.length
        ? scoreContent(file.path, file.content, historyTerms)
        : 0;
      const anchorBonus = anchor ? (overviewQuestion ? 80 : 4) : 0;
      const shallowBonus = overviewQuestion ? Math.max(0, 30 - depth * 6) : 0;
      const penalty =
        !wantsNonPrimary && NON_PRIMARY_PATH.test(file.path) ? 40 * (overviewQuestion ? 2 : 1) : 0;
      return {
        file,
        score:
          content +
          historyScore +
          anchorBonus +
          shallowBonus +
          (item ? pathScore(item) : 0) -
          penalty,
        lines: (() => {
          const matches = matchingLineNumbers(file.content, termsForLines);
          const definitions = definitionLineNumbers(file.content, identifiers);
          // Definitions first, then ordinary matches; `lines` is also what sources cite.
          return [...definitions, ...matches.filter((line) => !definitions.includes(line))];
        })(),
      };
    })
    .filter((entry) => entry.score > 0 && (entry.lines.length > 0 || isAnchorFile(entry.file.path)))
    .sort((a, b) => b.score - a.score);

  // Drop weak tail matches: they add tokens without adding evidence.
  const topScore = scored[0]?.score || 0;
  const relevant = scored.filter((entry, index) => index < 2 || entry.score >= topScore * 0.25);
  scored.length = 0;
  scored.push(...relevant);

  // Prefer implementation over docs unless the question is an overview, but always keep one doc if it is all we have.
  const pick = [];
  const implementation = scored.filter(
    (entry) => getFileEvidence(entry.file.path) === "implementation",
  );
  const documentation = scored.filter(
    (entry) => getFileEvidence(entry.file.path) === "documentation",
  );
  if (overviewQuestion) {
    pick.push(...documentation.slice(0, 1), ...implementation.slice(0, MAX_CONTEXT_FILES - 1));
  } else {
    pick.push(...implementation.slice(0, MAX_CONTEXT_FILES - 1), ...documentation.slice(0, 1));
  }
  const chosen = [...new Map(pick.map((entry) => [entry.file.path, entry])).values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CONTEXT_FILES);

  const budget = contextCharBudget();
  const perFile = Math.max(2500, Math.floor(budget / Math.max(chosen.length, 1)));
  const files = chosen.map((entry) => ({
    path: entry.file.path,
    content: entry.file.content,
    segments: buildSegments(entry.file.content, entry.lines, perFile),
    lines: entry.lines.slice(0, 50),
    evidence: getFileEvidence(entry.file.path),
  }));

  return {
    files,
    terms: currentTerms.original,
    repository: `${owner}/${repo}@${ref}`,
    overview: buildOutline(tree),
    coverage: truncated || searchable.length > toScan.length ? "partial" : "complete",
    implementationFound: files.some((file) => file.evidence === "implementation"),
    documentationFound: files.some((file) => file.evidence === "documentation"),
    searchLimit: truncated || searchable.length > toScan.length,
    scannedFiles: loaded.length,
    totalFiles: allFiles.length,
  };
}

/**
 * Branch names may contain "/" (feature/login), which makes /tree/<ref>/<path> URLs ambiguous. When the caller
 * supplies progressively longer candidates, the first one that exists wins.
 */
async function analyzeRepository(owner, repo, branch, refCandidates = []) {
  const repository = await getRepository(owner, repo);
  const candidates = [
    ...new Set(
      [validateBranch(branch), ...refCandidates.slice(0, 6).map(validateBranch)].filter(Boolean),
    ),
  ];
  if (candidates.length === 0) candidates.push(repository.defaultBranch);

  let lastError = null;
  for (const ref of candidates) {
    try {
      const { items, truncated } = await loadTree(owner, repo, ref);
      return {
        repository: { ...repository, selectedBranch: ref },
        tree: items,
        truncated,
        stats: computeStats(items),
      };
    } catch (error) {
      lastError = error;
      if (error.message !== "Branch not found") throw error;
    }
  }
  throw lastError || new Error("Branch not found");
}

/* ----------------------------------------------------------------------------------------------
 * PDF report data
 * -------------------------------------------------------------------------------------------- */
const REPORT_FILE_LIMIT = 60;

function reportFileScore(path) {
  const name = path.split("/").pop().toLowerCase();
  let score = 0;
  if (
    /(route|controller|model|service)/i.test(name) ||
    /(^|\/)(routes|controllers|models|services|api)\//i.test(path)
  )
    score = 100;
  else if (/^(index|main|server|app|application|layout|page)\.[^.]+$/i.test(name)) score = 96;
  else if (name === "readme.md") score = 90;
  else if (isManifest(path)) score = 80;
  else if (REPORT_SOURCE_EXTENSIONS.test(name) && REPORT_SOURCE_DIRECTORIES.test(path)) score = 55;
  else if (REPORT_SOURCE_EXTENSIONS.test(name)) score = 48;
  else if (/\.(ipynb|csv|json|yaml|yml|xml|toml)$/i.test(name)) score = 30;
  else if (
    [
      "dockerfile",
      "tsconfig.json",
      "vite.config.ts",
      "vite.config.js",
      "next.config.js",
      "next.config.mjs",
      "angular.json",
      ".env.example",
    ].includes(name)
  )
    score = 35;
  // Shallow files describe a project better than deeply nested ones.
  return score ? score - Math.min(path.split("/").length - 1, 6) * 2 : 0;
}

function isReportFile(path) {
  if (NOISE_PATH.test(path) || NOISE_FILE.test(path)) return false;
  const name = path.split("/").pop().toLowerCase();
  const extension = name.split(".").pop();
  if (BINARY_EXTENSIONS.has(extension)) return false;
  return reportFileScore(path) > 0 || /^(readme|dockerfile|makefile)/i.test(name);
}

function selectReportPaths(tree) {
  const candidates = tree.filter(
    (item) =>
      item.type === "blob" &&
      isReportFile(item.path) &&
      (typeof item.size !== "number" || item.size <= MAX_TEXT_FILE_BYTES),
  );
  const ranked = [...candidates].sort(
    (left, right) =>
      reportFileScore(right.path) - reportFileScore(left.path) ||
      left.path.length - right.path.length ||
      left.path.localeCompare(right.path),
  );
  const selected = [];
  const selectedPaths = new Set();
  const extensions = new Set();
  const directories = new Set();
  const add = (item) => {
    if (selected.length >= REPORT_FILE_LIMIT || selectedPaths.has(item.path)) return false;
    selected.push(item);
    selectedPaths.add(item.path);
    extensions.add(item.path.split(".").pop().toLowerCase());
    directories.add(item.path.includes("/") ? item.path.split("/")[0] : ".");
    return true;
  };

  // Always keep project documentation and manifests when available (shallowest first).
  ranked
    .filter((item) =>
      /(^|\/)(readme(\.[a-z]+)?|package\.json|pyproject\.toml|requirements\.txt|pom\.xml|go\.mod|cargo\.toml|composer\.json|tsconfig\.json)$/i.test(
        item.path,
      ),
    )
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)
    .slice(0, 12)
    .forEach(add);
  // Prefer one representative per extension and top-level directory before filling by score.
  ranked.forEach((item) => {
    const extension = item.path.split(".").pop().toLowerCase();
    const directory = item.path.includes("/") ? item.path.split("/")[0] : ".";
    if (!extensions.has(extension) || !directories.has(directory)) add(item);
  });
  ranked.forEach(add);
  return { candidates, paths: selected.map((item) => item.path) };
}

async function getRepositoryReportData(owner, repo, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  const base = await getRepository(owner, repo);
  const ref = validateBranch(branch) || base.defaultBranch;
  const repository = { ...base, defaultBranch: ref };
  const { items: tree, truncated } = await loadTree(owner, repo, ref);
  const selection = selectReportPaths(tree);
  const files = await loadFiles(
    owner,
    repo,
    ref,
    selection.paths.map((path) => ({ path })),
  );
  const loadedPaths = new Set(files.map((file) => file.path));
  const failedPaths = selection.paths.filter((path) => !loadedPaths.has(path));
  const selectedPathSet = new Set(selection.paths);
  const skippedPaths = tree
    .filter(
      (item) =>
        item.type === "blob" &&
        (!selectedPathSet.has(item.path) || failedPaths.includes(item.path)),
    )
    .map((item) => item.path);
  return {
    repository,
    tree,
    files,
    truncated,
    stats: computeStats(tree),
    reportSelection: {
      inspected: files.map((file) => file.path),
      skipped: skippedPaths,
      candidateCount: selection.candidates.length,
      failed: failedPaths,
    },
  };
}

module.exports = {
  getRepository,
  getRepositoryTree,
  getRepositoryFile,
  searchRepository,
  getRepositoryContext,
  analyzeRepository,
  getRepositoryReportData,
  // exported for tests
  getQuestionTerms,
  extractIdentifiers,
  definitionLineNumbers,
  buildSegments,
  selectReportPaths,
  computeStats,
  clearCaches,
};
