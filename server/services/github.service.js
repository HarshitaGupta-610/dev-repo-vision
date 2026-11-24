const GITHUB_API = "https://api.github.com";
const MAX_TEXT_FILE_BYTES = 1024 * 1024;
const MAX_SEARCH_RESULTS = 20;
const MAX_SEARCH_FILES = 80;
const SEARCH_CONCURRENCY = 6;
const repositoryTreeCache = new Map();
const fileContentCache = new Map();
const SEARCH_STOP_WORDS = new Set([
  "a", "an", "and", "are", "does", "find", "for", "from", "how",
  "implementation", "is", "of", "on", "the", "to", "what", "where",
  "which", "with", "work", "works"
]);
const SEARCH_CONCEPTS = {
  complaint: ["complaint", "complaints", "grievance", "issue", "issues"],
  board: ["board", "boards", "post", "posts"],
  submit: ["submit", "submitted", "create", "add", "post", "send"],
  view: ["view", "views", "list", "get", "fetch", "display", "load"],
  report: ["report", "reports", "problem", "problems"]
};
const IMPLEMENTATION_PATH_WEIGHTS = [
  ["/controller", 18],
  ["/controllers/", 18],
  ["/route", 16],
  ["/routes/", 16],
  ["/model", 14],
  ["/models/", 14],
  ["/service", 12],
  ["/services/", 12],
  ["/component", 12],
  ["/components/", 12],
  ["/js/", 10],
  ["/frontend/", 8]
];
const DOCUMENTATION_EXTENSIONS = new Set(["md", "mdx", "txt", "rst"]);
const REPORT_SOURCE_EXTENSIONS = /\.(html|css|scss|js|jsx|ts|tsx|mjs|cjs|py|pyi|java|kt|kts|go|rs|rb|php|cs|fs|swift|c|h|cpp|hpp|sql)$/i;
const REPORT_SOURCE_DIRECTORIES = /(^|\/)(frontend|public|client|src|app|server|backend|lib|components|pages|api|services|hooks|utils|views|templates|cmd|pkg|internal)\//i;

function getHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "LensRepo"
  };

  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = "Bearer " + process.env.GITHUB_TOKEN;
  }

  return headers;
}

async function githubRequest(endpoint, notFoundMessage = "Repository not found") {
  let response;
  try {
    response = await fetch(`${GITHUB_API}${endpoint}`, {
      headers: getHeaders()
    });
  } catch {
    throw new Error("Unable to reach GitHub");
  }

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(notFoundMessage);
    }

    if (
      response.status === 429 ||
      (response.status === 403 &&
        response.headers.get("x-ratelimit-remaining") === "0")
    ) {
      throw new Error("GitHub API rate limit exceeded");
    }

    if (response.status === 403) {
      throw new Error("Repository is inaccessible");
    }

    const errorData = await response.json().catch(() => null);
    throw new Error(errorData?.message || `GitHub API error: ${response.status}`);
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

async function getRepository(owner, repo) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");

  const data = await githubRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
  );

  return {
    name: data.name,
    fullName: data.full_name,
    owner: data.owner.login,
    description: data.description,
    url: data.html_url,
    defaultBranch: data.default_branch,
    language: data.language,
    stars: data.stargazers_count,
    forks: data.forks_count,
    isPrivate: data.private,
    updatedAt: data.updated_at,
    pushedAt: data.pushed_at
  };
}

async function getRepositoryTree(owner, repo, branch) {
  const cacheKey = `${owner}/${repo}@${branch}`;
  const cachedTree = repositoryTreeCache.get(cacheKey);
  if (cachedTree) return cachedTree;

  const encodedBranch = encodeURIComponent(branch);
  const data = await githubRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodedBranch}?recursive=1`
  );

  const tree = data.tree.map((item) => ({
    path: item.path,
    type: item.type,
    sha: item.sha,
    size: item.size || null,
    url: item.url
  }));
  repositoryTreeCache.set(cacheKey, tree);
  return tree;
}

function getLanguage(path) {
  const extension = path.split(".").pop()?.toLowerCase();
  const languages = {
    js: "JavaScript",
    jsx: "JavaScript",
    ts: "TypeScript",
    tsx: "TypeScript",
    py: "Python",
    java: "Java",
    go: "Go",
    rs: "Rust",
    rb: "Ruby",
    md: "Markdown",
    json: "JSON",
    css: "CSS",
    html: "HTML"
  };

  return languages[extension] || "Text";
}

async function getRepositoryFile(owner, repo, path, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  validateFilePath(path);

  if (branch !== undefined && (typeof branch !== "string" || branch.length > 255)) {
    throw new Error("Invalid branch");
  }

  const repository = branch
    ? { defaultBranch: branch }
    : await getRepository(owner, repo);
  const cacheKey = `${owner}/${repo}@${repository.defaultBranch}:${path}`;
  const cachedFile = fileContentCache.get(cacheKey);
  if (cachedFile) return cachedFile;

  const encodedPath = path
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");

  const data = await githubRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(repository.defaultBranch)}`,
    "File not found"
  );

  if (Array.isArray(data)) {
    throw new Error("Path is a directory");
  }
  if (data.type !== "file") {
    throw new Error("Unsupported GitHub content type");
  }
  if (typeof data.size === "number" && data.size > MAX_TEXT_FILE_BYTES) {
    throw new Error("File is too large to display");
  }
  if (data.encoding !== "base64" || !data.content) {
    throw new Error("File content is unavailable because the file is binary or unsupported");
  }

  const decoded = Buffer.from(data.content.replace(/\s/g, ""), "base64");
  const content = decoded.toString("utf8");
  if (decoded.includes(0) || content.includes("\uFFFD")) {
    throw new Error("File content is unavailable because the file is binary or unsupported");
  }

  const file = { path, language: getLanguage(path), content };
  fileContentCache.set(cacheKey, file);
  return file;
}

function isSearchableFile(item) {
  const binaryExtensions = new Set([
    "7z", "avi", "bmp", "class", "dll", "doc", "docx", "eot", "gif",
    "ico", "jpeg", "jpg", "mp3", "mp4", "pdf", "png", "pyc", "so",
    "svg", "tar", "ttf", "webp", "woff", "woff2", "zip"
  ]);
  const extension = item.path.split(".").pop()?.toLowerCase();
  return item.type === "blob" &&
    (typeof item.size !== "number" || item.size <= MAX_TEXT_FILE_BYTES) &&
    !binaryExtensions.has(extension);
}

function getQuestionTerms(question) {
  const baseTerms = question
    .toLowerCase()
    .replace(/[^a-z0-9_./-]+/g, " ")
    .split(/\s+/)
    .map((term) => term.replace(/^[./-]+|[./-]+$/g, ""))
    .filter((term) => term.length >= 3 && !SEARCH_STOP_WORDS.has(term));
  const expandedTerms = new Set(baseTerms);

  for (const term of baseTerms) {
    for (const conceptTerms of Object.values(SEARCH_CONCEPTS)) {
      if (conceptTerms.includes(term)) {
        conceptTerms.forEach((value) => expandedTerms.add(value));
      }
    }
  }

  return {
    original: [...new Set(baseTerms)],
    expanded: [...expandedTerms].slice(0, 24)
  };
}

function getPathRoleWeight(path) {
  const normalizedPath = `/${path.toLowerCase()}/`;
  return IMPLEMENTATION_PATH_WEIGHTS.reduce(
    (weight, [marker, value]) => normalizedPath.includes(marker) ? Math.max(weight, value) : weight,
    0
  );
}

function getFileEvidence(path) {
  const extension = path.split(".").pop()?.toLowerCase();
  return DOCUMENTATION_EXTENSIONS.has(extension) || /readme|docs?/i.test(path)
    ? "documentation"
    : "implementation";
}

function scorePath(path, terms) {
  const normalizedPath = path.toLowerCase();
  const basename = normalizedPath.split("/").pop() || normalizedPath;
  let score = getPathRoleWeight(path);
  for (const term of terms.original) {
    if (basename === term || basename.includes(term)) score += basename === term ? 45 : 24;
    if (normalizedPath.includes(term)) score += 16;
  }
  for (const concept of Object.values(SEARCH_CONCEPTS)) {
    if (concept.some((term) => terms.original.includes(term)) &&
        concept.some((term) => normalizedPath.includes(term))) {
      score += 20;
    }
  }
  return score;
}

function scoreContent(path, content, terms) {
  const lowerContent = content.toLowerCase();
  const exactPhrase = terms.original.length > 1 &&
    lowerContent.includes(terms.original.join(" "));
  const matchingTerms = terms.expanded.filter((term) => lowerContent.includes(term));
  let score = scorePath(path, terms) + matchingTerms.length * 5;
  if (exactPhrase) score += 60;
  if (matchingTerms.length >= 2) score += 20;
  return score;
}

async function searchRepository(owner, repo, query, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  if (typeof query !== "string" || !query.trim() || query.length > 200) {
    throw new Error("Invalid search query");
  }

  const repository = branch
    ? { defaultBranch: branch }
    : await getRepository(owner, repo);
  if (branch !== undefined && (typeof branch !== "string" || branch.length > 255)) {
    throw new Error("Invalid branch");
  }

  const tree = await getRepositoryTree(owner, repo, repository.defaultBranch);
  const terms = getQuestionTerms(query);
  const results = [];
  const pathResults = tree
    .map((item) => ({
      item,
      score: scorePath(item.path, terms)
    }))
    .filter(({ score }) => score > getPathRoleWeight("") + 10)
    .sort((left, right) => right.score - left.score)
    .slice(0, 10)
    .map(({ item, score }) => ({
      path: item.path,
      type: item.type === "tree" ? "folder" : "file",
      matchType: "path",
      line: null,
      snippet: item.type === "tree" ? `Folder: ${item.path}` : `File: ${item.path}`,
      score
    }));

  const searchableFiles = tree
    .filter(isSearchableFile)
    .sort((left, right) => scorePath(right.path, terms) - scorePath(left.path, terms))
    .slice(0, MAX_SEARCH_FILES);
  let nextIndex = 0;
  const searchFile = async () => {
    while (nextIndex < searchableFiles.length) {
      const item = searchableFiles[nextIndex++];
      let file;
      try {
        file = await getRepositoryFile(owner, repo, item.path, repository.defaultBranch);
      } catch (error) {
        if (
          error.message === "File is too large to display" ||
          error.message.includes("binary or unsupported") ||
          error.message === "File not found"
        ) {
          continue;
        }
        throw error;
      }

      const fileScore = scoreContent(file.path, file.content, terms);
      if (fileScore > getPathRoleWeight("") + terms.expanded.length * 2) {
        file.content.split("\n").forEach((line, index) => {
          if (terms.expanded.some((term) => line.toLowerCase().includes(term))) {
            results.push({
            path: file.path,
            type: "file",
            matchType: "content",
            line: index + 1,
            snippet: line.trim().slice(0, 240) || "(matching blank line)",
            score: fileScore
          });
          }
        });
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(SEARCH_CONCURRENCY, searchableFiles.length) },
      () => searchFile()
    )
  );

  const combined = [...pathResults, ...results]
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_SEARCH_RESULTS)
    .map(({ score, ...result }) => result);

  return {
    results: combined,
    partial: searchableFiles.length < tree.filter((item) => item.type === "blob").length ||
      tree.filter((item) => item.type === "blob").length > MAX_SEARCH_FILES,
    searchedFiles: searchableFiles.length,
    totalFiles: tree.filter((item) => item.type === "blob").length
  };
}

async function getRepositoryContext(owner, repo, question, branch, history = []) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  if (typeof question !== "string" || question.trim().length < 3 || question.length > 1000) {
    throw new Error("Invalid question");
  }
  if (branch !== undefined && (typeof branch !== "string" || branch.length > 255)) {
    throw new Error("Invalid branch");
  }

  const currentTerms = getQuestionTerms(question);
  const historyQuestion = history
    .filter((message) => message?.role === "user" && typeof message.content === "string")
    .map((message) => message.content)
    .join(" ");
  const historyTerms = getQuestionTerms(historyQuestion);
  if (currentTerms.original.length === 0) {
    return { files: [], terms: [], coverage: "incomplete", implementationFound: false };
  }

  const repository = branch
    ? { defaultBranch: branch }
    : await getRepository(owner, repo);
  const matches = new Map();
  const tree = await getRepositoryTree(owner, repo, repository.defaultBranch);
  const pathScoreForItem = (item) =>
    scorePath(item.path, currentTerms) * 4 + scorePath(item.path, historyTerms);

  for (const item of tree) {
    const pathScore = pathScoreForItem(item);
    if (pathScore > getPathRoleWeight("") + 10 && item.type === "blob") {
      matches.set(item.path, {
        path: item.path,
        score: pathScore,
        lines: new Set(),
        evidence: getFileEvidence(item.path)
      });
    }
  }

  const allFiles = tree.filter((item) => item.type === "blob");
  const rankedSearchableFiles = tree
    .filter(isSearchableFile)
    .sort((left, right) => pathScoreForItem(right) - pathScoreForItem(left));
  const initialSearchFiles = rankedSearchableFiles.slice(0, MAX_SEARCH_FILES);
  const targetedFiles = rankedSearchableFiles.filter(
    (item) => scorePath(item.path, currentTerms) > getPathRoleWeight("") + 10
  );
  const searchableFiles = [...new Map(
    [...targetedFiles, ...initialSearchFiles].map((item) => [item.path, item])
  ).values()];
  let nextIndex = 0;
  const inspectFile = async () => {
    while (nextIndex < searchableFiles.length) {
      const item = searchableFiles[nextIndex++];
      let file;
      try {
        file = await getRepositoryFile(owner, repo, item.path, repository.defaultBranch);
      } catch (error) {
        if (
          error.message === "File is too large to display" ||
          error.message.includes("binary or unsupported") ||
          error.message === "File not found"
        ) {
          continue;
        }
        throw error;
      }

      const matchingLines = [];
      file.content.split("\n").forEach((line, index) => {
        const lowerLine = line.toLowerCase();
        if (
          currentTerms.expanded.some((term) => lowerLine.includes(term)) ||
          historyTerms.expanded.some((term) => lowerLine.includes(term))
        ) {
          matchingLines.push(index + 1);
        }
      });
      if (matchingLines.length > 0) {
        const existing = matches.get(file.path);
        matches.set(file.path, {
          path: file.path,
          score: (existing?.score || 0) +
            scoreContent(file.path, file.content, currentTerms) * 4 +
            scoreContent(file.path, file.content, historyTerms) +
            Math.min(matchingLines.length, 20) * 2,
          lines: new Set([...(existing?.lines || []), ...matchingLines]),
          evidence: getFileEvidence(file.path)
        });
      }
    }
  };

  await Promise.all(
    Array.from(
      { length: Math.min(SEARCH_CONCURRENCY, searchableFiles.length) },
      () => inspectFile()
    )
  );

  const candidates = [...matches.values()]
    .sort((left, right) => right.score - left.score)
    .slice(0, 6);
  const files = [];
  let totalCharacters = 0;

  for (const candidate of candidates) {
    if (totalCharacters >= 48000) break;
    try {
      const file = await getRepositoryFile(owner, repo, candidate.path, repository.defaultBranch);
      const remaining = 48000 - totalCharacters;
      const content = file.content.slice(0, Math.min(12000, remaining));
      files.push({
        path: file.path,
        content,
        lines: [...candidate.lines].sort((a, b) => a - b),
        evidence: candidate.evidence
      });
      totalCharacters += content.length;
    } catch (error) {
      if (
        error.message !== "File is too large to display" &&
        !error.message.includes("binary or unsupported") &&
        error.message !== "File not found"
      ) {
        throw error;
      }
    }
  }

  const implementationFound = files.some((file) => file.evidence === "implementation");
  const documentationFound = files.some((file) => file.evidence === "documentation");
  return {
    files,
    terms: currentTerms.original,
    coverage: searchableFiles.length < allFiles.length ? "partial" : "complete",
    implementationFound,
    documentationFound,
    searchLimit: searchableFiles.length < allFiles.length,
    targetedFiles: targetedFiles.length
  };
}

async function analyzeRepository(owner, repo) {
  const repository = await getRepository(owner, repo);
  const tree = await getRepositoryTree(owner, repo, repository.defaultBranch);
  return { repository, tree };
}

const REPORT_FILE_LIMIT = 60;

function reportFileScore(path) {
  const name = path.split("/").pop().toLowerCase();
  if (/(route|controller|model|service)/i.test(name) || /(^|\/)(routes|controllers|models|services|api)\//i.test(path)) return 100;
  if (/^(index|main|server|app|application|layout|page)\.[^.]+$/i.test(name)) return 96;
  if (REPORT_SOURCE_EXTENSIONS.test(name) && REPORT_SOURCE_DIRECTORIES.test(path)) return 55;
  if (REPORT_SOURCE_EXTENSIONS.test(name)) return 48;
  if (/\.(ipynb|csv|json|yaml|yml|xml|toml)$/i.test(name)) return 42;
  if (name === "readme.md") return 45;
  if (["package.json", "requirements.txt", "pyproject.toml", "pom.xml", "build.gradle", "build.gradle.kts", "cargo.toml", "go.mod", "pnpm-workspace.yaml"].includes(name)) return 40;
  if (["dockerfile", "tsconfig.json", "vite.config.ts", "vite.config.js", "next.config.js", "next.config.mjs", "angular.json", "postcss.config.mjs"].includes(name)) return 35;
  return 0;
}

function selectReportPaths(tree) {
  const candidates = tree.filter((item) => item.type === "blob" && isReportFile(item.path));
  const ranked = candidates.sort((left, right) =>
    reportFileScore(right.path) - reportFileScore(left.path) ||
    left.path.length - right.path.length ||
    left.path.localeCompare(right.path)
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

  // Always keep project documentation and manifests when available.
  ranked.filter((item) => /(^|\/)(readme|package\.json|pyproject\.toml|requirements\.txt|pom\.xml|go\.mod|cargo\.toml|tsconfig\.json)$/i.test(item.path)).forEach(add);
  // Prefer one representative per extension and top-level directory before filling by score.
  ranked.forEach((item) => {
    const extension = item.path.split(".").pop().toLowerCase();
    const directory = item.path.includes("/") ? item.path.split("/")[0] : ".";
    if (!extensions.has(extension) || !directories.has(directory)) add(item);
  });
  ranked.forEach(add);
  return { candidates, paths: selected.map((item) => item.path) };
}

function isReportFile(path) {
  const name = path.split("/").pop().toLowerCase();
  return name === "readme.md" ||
    name === "package.json" ||
    name === "requirements.txt" ||
    name === "pyproject.toml" ||
    name === "pom.xml" ||
    name === "build.gradle" ||
    name === "build.gradle.kts" ||
    name === "cargo.toml" ||
    name === "go.mod" ||
    name === "pnpm-workspace.yaml" ||
    name === "dockerfile" ||
    name === "vite.config.ts" ||
    name === "vite.config.js" ||
    name === "next.config.js" ||
    name === "next.config.mjs" ||
    name === "postcss.config.mjs" ||
    name === "tsconfig.json" ||
    name === ".env.example" ||
    /(route|controller|model)/i.test(name) ||
    /(^|\/)(routes|controllers|models)\//i.test(path) ||
    /(^|\/)(src|app|server|backend|frontend|lib)\/(index|main|server|app|application)\.[^.]+$/i.test(path) ||
    /(^|\/)(index|main|server|app|application)\.[^.]+$/i.test(path) ||
    REPORT_SOURCE_EXTENSIONS.test(name) ||
    /\.(ipynb|csv|json|yaml|yml|xml|toml)$/i.test(name);
}

async function getRepositoryReportData(owner, repo, branch) {
  validateRepositoryPart(owner, "owner");
  validateRepositoryPart(repo, "repository");
  const repository = branch ? {
    ...(await getRepository(owner, repo)),
    defaultBranch: branch
  } : await getRepository(owner, repo);
  const tree = await getRepositoryTree(owner, repo, repository.defaultBranch);
  const selection = selectReportPaths(tree);
  const reportPaths = selection.paths;
  const files = [];
  const failedPaths = [];
  for (const path of reportPaths) {
    try {
      files.push(await getRepositoryFile(owner, repo, path, repository.defaultBranch));
    } catch (error) {
      if (error.message !== "File is too large to display" &&
        !error.message.includes("binary or unsupported") &&
        error.message !== "File not found") {
        throw error;
      }
      failedPaths.push(path);
    }
  }
  const selectedPathSet = new Set(reportPaths);
  const skippedPaths = tree
    .filter((item) => item.type === "blob" && (!selectedPathSet.has(item.path) || failedPaths.includes(item.path)))
    .map((item) => item.path);
  return {
    repository,
    tree,
    files,
    reportSelection: {
      inspected: files.map((file) => file.path),
      skipped: skippedPaths,
      candidateCount: selection.candidates.length,
      failed: failedPaths
    }
  };
}

module.exports = {
  getRepository,
  getRepositoryTree,
  getRepositoryFile,
  searchRepository,
  getRepositoryContext,
  analyzeRepository,
  getRepositoryReportData
};
