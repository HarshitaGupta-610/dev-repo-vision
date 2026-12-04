/**
 * Repository insights: health checklist/score, composition, largest files and a technology summary.
 * Everything is derived from the repository's own file tree and manifests; nothing is repository-specific.
 */
const { getRepositoryReportData } = require("./github.service");
const {
  classifyFileRole,
  classifyRepositoryType,
  detectTechnologies,
  extractProjectEvidence,
} = require("./report-evidence.service");

const NOISE =
  /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.next|\.nuxt|\.output|\.git|\.venv|venv|__pycache__|target)\//i;
const ASSET_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "ico",
  "webp",
  "mp3",
  "mp4",
  "wav",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "pdf",
  "zip",
  "gz",
]);
const CODE_EXTENSIONS =
  /\.(c|cc|cpp|cxx|h|hpp|java|kt|kts|py|pyi|js|jsx|ts|tsx|mjs|cjs|go|rs|rb|php|cs|fs|swift|scala|dart|lua|sh|vue|svelte|html|css|scss|sql|ex|exs|hs|clj|jl|r)$/i;

const rootFiles = (paths) => paths.filter((path) => !path.includes("/"));
const anyPath = (paths, pattern) => paths.some((path) => pattern.test(path));

/** Each check: id, label, weight (sum = 100), pass(paths) and a hint shown when missing. */
const HEALTH_CHECKS = [
  {
    id: "readme",
    label: "README",
    weight: 15,
    hint: "Add a README that explains what the project does and how to run it.",
    pass: (p) => rootFiles(p).some((f) => /^readme(\.|$)/i.test(f)),
  },
  {
    id: "tests",
    label: "Automated tests",
    weight: 15,
    hint: "Add tests so changes can be verified automatically.",
    pass: (p) =>
      p.some(
        (path) => classifyFileRole({ path }) === "test-or-fixture" && CODE_EXTENSIONS.test(path),
      ),
  },
  {
    id: "license",
    label: "License",
    weight: 10,
    hint: "Add a LICENSE file so others know how they may use the code.",
    pass: (p) => rootFiles(p).some((f) => /^(licen[sc]e|copying|unlicense)(\.|$)/i.test(f)),
  },
  {
    id: "ci",
    label: "Continuous integration",
    weight: 10,
    hint: "Add a CI workflow (e.g. GitHub Actions) that runs lint and tests.",
    pass: (p) =>
      anyPath(p, /^\.github\/workflows\/.+\.ya?ml$/) ||
      anyPath(
        p,
        /^(\.gitlab-ci\.yml|\.circleci\/|azure-pipelines\.yml|Jenkinsfile|\.travis\.yml|bitbucket-pipelines\.yml)/,
      ),
  },
  {
    id: "lint",
    label: "Linter / formatter config",
    weight: 10,
    hint: "Add lint/format configuration to keep code style consistent.",
    pass: (p) =>
      anyPath(
        p,
        /(^|\/)(\.eslintrc[^/]*|eslint\.config\.[^/]+|\.prettierrc[^/]*|prettier\.config\.[^/]+|\.editorconfig|ruff\.toml|\.flake8|\.pylintrc|\.golangci\.[^/]+|rustfmt\.toml|\.rubocop\.yml|biome\.jsonc?|\.clang-format|checkstyle\.xml|phpcs\.xml[^/]*|\.scalafmt\.conf)$/,
      ),
  },
  {
    id: "docs",
    label: "Documentation beyond the README",
    weight: 5,
    hint: "Add a docs/ folder or additional guides.",
    pass: (p) =>
      anyPath(p, /^(docs?|documentation|wiki)\//i) ||
      p.filter(
        (path) => /\.(md|rst|adoc)$/i.test(path) && !/^readme/i.test(path.split("/").pop() || ""),
      ).length >= 3,
  },
  {
    id: "contributing",
    label: "Contribution guide",
    weight: 5,
    hint: "Add CONTRIBUTING.md to help new contributors.",
    pass: (p) => anyPath(p, /(^|\/)contributing(\.[a-z]+)?$/i),
  },
  {
    id: "security",
    label: "Security policy",
    weight: 5,
    hint: "Add SECURITY.md describing how to report vulnerabilities.",
    pass: (p) => anyPath(p, /(^|\/)security(\.[a-z]+)?$/i),
  },
  {
    id: "gitignore",
    label: ".gitignore",
    weight: 5,
    hint: "Add a .gitignore to keep build artefacts and secrets out of git.",
    pass: (p) => rootFiles(p).includes(".gitignore"),
  },
  {
    id: "lockfile",
    label: "Dependency lockfile",
    weight: 5,
    hint: "Commit a lockfile for reproducible installs.",
    pass: (p) =>
      anyPath(
        p,
        /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|Pipfile\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock|mix\.lock|pubspec\.lock|packages\.lock\.json)$/,
      ),
  },
  {
    id: "container",
    label: "Container / deployment setup",
    weight: 5,
    hint: "Add a Dockerfile or deployment configuration.",
    pass: (p) =>
      anyPath(
        p,
        /(^|\/)(dockerfile[^/]*|docker-compose[^/]*\.ya?ml|compose\.ya?ml|render\.yaml|fly\.toml|vercel\.json|netlify\.toml|app\.yaml|serverless\.ya?ml|procfile|helm\/|k8s\/|kubernetes\/)/i,
      ),
  },
  {
    id: "types",
    label: "Type checking",
    weight: 5,
    hint: "Add static type checking (TypeScript, mypy, ...).",
    pass: (p) =>
      anyPath(
        p,
        /(^|\/)(tsconfig[^/]*\.json|mypy\.ini|pyrightconfig\.json|py\.typed|jsconfig\.json)$/,
      ),
  },
  {
    id: "changelog",
    label: "Changelog",
    weight: 5,
    hint: "Keep a CHANGELOG to document releases.",
    pass: (p) => anyPath(p, /(^|\/)(changelog|changes|history|news|releases?)(\.[a-z]+)?$/i),
  },
];

function gradeFor(score) {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 50) return "C";
  if (score >= 30) return "D";
  return "E";
}

/** Pure function over a file tree: [{ path, type }]. */
function computeHealth(tree) {
  const paths = tree
    .filter((item) => item.type === "blob" && !NOISE.test(item.path))
    .map((item) => item.path);
  const checks = HEALTH_CHECKS.map((check) => ({
    id: check.id,
    label: check.label,
    weight: check.weight,
    passed: Boolean(check.pass(paths)),
    hint: check.hint,
  }));
  const score = checks.reduce((sum, check) => sum + (check.passed ? check.weight : 0), 0);
  return {
    score,
    grade: gradeFor(score),
    checks,
    note: "Heuristic based on the presence of standard project files; it does not measure code quality.",
  };
}

function computeComposition(tree) {
  const counts = { source: 0, tests: 0, docs: 0, config: 0, assets: 0, data: 0, other: 0 };
  for (const item of tree) {
    if (item.type !== "blob" || NOISE.test(item.path)) continue;
    const extension = (item.path.split(".").pop() || "").toLowerCase();
    const role = classifyFileRole({ path: item.path });
    if (ASSET_EXTENSIONS.has(extension)) counts.assets += 1;
    else if (role === "test-or-fixture") counts.tests += 1;
    else if (role === "documentation") counts.docs += 1;
    else if (role === "configuration" || role === "dependency") counts.config += 1;
    else if (role === "data") counts.data += 1;
    else if (CODE_EXTENSIONS.test(item.path)) counts.source += 1;
    else counts.other += 1;
  }
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0) || 1;
  return {
    counts,
    total,
    testToSourceRatio: counts.source
      ? Math.round((counts.tests / counts.source) * 100) / 100
      : null,
  };
}

function largestFiles(tree, limit = 8) {
  return tree
    .filter(
      (item) => item.type === "blob" && typeof item.size === "number" && !NOISE.test(item.path),
    )
    .sort((a, b) => b.size - a.size)
    .slice(0, limit)
    .map((item) => ({ path: item.path, size: item.size }));
}

const cache = new Map();
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 100;

async function buildInsights(owner, repo, branch) {
  const key = `${owner}/${repo}@${branch || ""}`.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const data = await getRepositoryReportData(owner, repo, branch || undefined);
  const technologies = detectTechnologies(data.files, data.tree);
  const evidence = extractProjectEvidence(data.files, data.tree);
  evidence.repositoryType = classifyRepositoryType(evidence);

  const value = {
    repository: {
      fullName: data.repository.fullName,
      description: data.repository.description || null,
      branch: data.repository.defaultBranch,
      stars: data.repository.stars,
      forks: data.repository.forks,
      license: data.repository.license || null,
      archived: Boolean(data.repository.isArchived),
      pushedAt: data.repository.pushedAt || data.repository.updatedAt || null,
      topics: data.repository.topics || [],
    },
    repositoryType: evidence.repositoryType,
    truncated: Boolean(data.truncated),
    stats: data.stats,
    health: computeHealth(data.tree),
    composition: computeComposition(data.tree),
    largestFiles: largestFiles(data.tree),
    technologies: [
      ...technologies.confirmed.map((tech) => ({ ...tech, confirmed: true })),
      ...technologies.inferred.map((tech) => ({ ...tech, confirmed: false })),
    ].slice(0, 24),
    howToRun: {
      commands: evidence.run.commands,
      scripts: evidence.run.scripts,
      entryPoints: evidence.run.entryPoints,
    },
    features: evidence.features
      .slice(0, 8)
      .map((feature) => ({ title: feature.title, status: feature.status })),
    summary: evidence.projectDescription,
  };

  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

function clearInsightsCache() {
  cache.clear();
}

module.exports = {
  buildInsights,
  computeHealth,
  computeComposition,
  largestFiles,
  clearInsightsCache,
  HEALTH_CHECKS,
};
