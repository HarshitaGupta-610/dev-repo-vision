const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const RESERVED_NAMES = new Set([".", ".."]);

function isValidName(value) {
  return typeof value === "string" && NAME_PATTERN.test(value) && !RESERVED_NAMES.has(value);
}

/**
 * Parses any reasonable way of pointing at a GitHub repository:
 *   https://github.com/owner/repo
 *   https://github.com/owner/repo.git
 *   https://github.com/owner/repo/tree/main[/sub/dir]
 *   https://github.com/owner/repo/blob/main/path/file.js
 *   http(s)://www.github.com/owner/repo/
 *   github.com/owner/repo
 *   git@github.com:owner/repo.git
 *   owner/repo
 *
 * Returns { owner, repo, branch? } or null. A branch is only reported when it
 * can be taken unambiguously from a /tree/<branch> or /blob/<branch> URL
 * (branch names containing "/" are ambiguous in URLs and are left to the default branch).
 */
function parseGitHubUrl(input) {
  if (typeof input !== "string") return null;
  let value = input.trim();
  if (!value || value.length > 500) return null;

  const ssh = value.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (ssh) {
    return isValidName(ssh[1]) && isValidName(ssh[2]) ? { owner: ssh[1], repo: ssh[2] } : null;
  }

  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(value)) {
    value = `https://github.com/${value}`;
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `https://${value}`;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(value);
  } catch {
    return null;
  }

  if (!["https:", "http:"].includes(parsedUrl.protocol)) return null;
  const host = parsedUrl.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") return null;

  const parts = parsedUrl.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return null;

  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!isValidName(owner) || !isValidName(repo)) return null;

  const result = { owner, repo };
  if ((parts[2] === "tree" || parts[2] === "blob") && parts.length >= 4 && parts[3]) {
    try {
      const branch = decodeURIComponent(parts[3]);
      if (branch.length <= 255 && !branch.includes("..")) result.branch = branch;
      // Every prefix of the path after /tree/ could be the branch name ("feature/login/src" -> feature, feature/login, ...).
      // For /blob/ URLs the final segment is a file name, never part of the branch.
      const refParts = parts.slice(3, parts[2] === "blob" ? -1 : undefined);
      const segments = refParts.map((segment) => decodeURIComponent(segment)).slice(0, 6);
      if (segments.length > 1)
        result.refCandidates = segments.map((_, index) => segments.slice(0, index + 1).join("/"));
    } catch {
      // Ignore malformed branch segments and fall back to the default branch.
    }
  }
  return result;
}

module.exports = { parseGitHubUrl, isValidName };
