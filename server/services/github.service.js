const GITHUB_API = "https://api.github.com";
const MAX_TEXT_FILE_BYTES = 1024 * 1024;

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
    isPrivate: data.private
  };
}

async function getRepositoryTree(owner, repo, branch) {
  const encodedBranch = encodeURIComponent(branch);
  const data = await githubRequest(
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodedBranch}?recursive=1`
  );

  return data.tree.map((item) => ({
    path: item.path,
    type: item.type,
    sha: item.sha,
    size: item.size || null,
    url: item.url
  }));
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

  return { path, language: getLanguage(path), content };
}

async function analyzeRepository(owner, repo) {
  const repository = await getRepository(owner, repo);
  const tree = await getRepositoryTree(owner, repo, repository.defaultBranch);
  return { repository, tree };
}

module.exports = {
  getRepository,
  getRepositoryTree,
  getRepositoryFile,
  analyzeRepository
};
