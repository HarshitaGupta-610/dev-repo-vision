function parseGitHubUrl(url) {
  try {
    const parsedUrl = new URL(url);

    if (
      parsedUrl.protocol !== "https:" ||
      parsedUrl.hostname !== "github.com"
    ) {
      return null;
    }

    const parts = parsedUrl.pathname
      .split("/")
      .filter(Boolean);

    if (parts.length !== 2) {
      return null;
    }

    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/, "");

    if (
      !owner ||
      !repo ||
      !/^[A-Za-z0-9._-]+$/.test(owner) ||
      !/^[A-Za-z0-9._-]+$/.test(repo) ||
      owner === "." ||
      owner === ".." ||
      repo === "." ||
      repo === ".."
    ) {
      return null;
    }

    return {
      owner,
      repo
    };
  } catch {
    return null;
  }
}

module.exports = {
  parseGitHubUrl
};