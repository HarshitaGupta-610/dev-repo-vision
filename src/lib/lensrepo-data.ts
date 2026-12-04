export type FileData = { path: string; language: string; content: string };
export type SearchResult = {
  path: string;
  type: "file" | "folder";
  matchType: "path" | "content";
  line: number | null;
  snippet: string;
};
export type AgentSource = { path: string; line: number | null; snippet: string };
export type AgentResponse = { text: string; sources: AgentSource[] };
export type AgentHistoryMessage = { role: "user" | "assistant"; content: string };
export type RepositoryReportMetadata = {
  owner: string;
  name: string;
  branch: string;
};

/**
 * Backend origin.
 * - Production (single-container or any setup where /api is served from the same origin): leave VITE_API_BASE_URL
 *   unset or empty and the app calls relative URLs such as /api/github/analyze.
 * - Local development: defaults to http://localhost:5000. Set VITE_API_BASE_URL to point somewhere else
 *   (for example a separately hosted API).
 */
const configuredApiBase = import.meta.env["VITE_API_BASE_URL"] as string | undefined;
const API_BASE_URL = (
  configuredApiBase ?? (import.meta.env.DEV ? "http://localhost:5000" : "")
).replace(/\/+$/, "");

export type RepositoryStats = {
  files: number;
  folders: number;
  languages: { name: string; count: number }[];
  primaryLanguage: string | null;
};
export type RepositoryTreeItem = { path: string; type: "blob" | "tree"; size?: number | null };

async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new Error(
      API_BASE_URL
        ? `Unable to connect to the LensRepo backend at ${API_BASE_URL}. Make sure it is running.`
        : "Unable to reach the LensRepo backend. Check your connection and try again.",
    );
  }
}

export async function analyzeRepository(url: string) {
  const response = await apiFetch("/api/github/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "Failed to analyze repository");
  }

  if (!data?.repository || !Array.isArray(data.tree)) {
    throw new Error("The backend returned an invalid repository analysis");
  }

  return {
    owner: data.repository.owner as string,
    name: data.repository.name as string,
    fullName: data.repository.fullName as string,
    description: (data.repository.description ?? null) as string | null,
    url: data.repository.url as string,
    defaultBranch: data.repository.defaultBranch as string,
    branch: (data.repository.selectedBranch || data.repository.defaultBranch) as string,
    language: (data.repository.language ?? null) as string | null,
    stars: data.repository.stars as number,
    forks: data.repository.forks as number,
    isPrivate: Boolean(data.repository.isPrivate),
    tree: data.tree as RepositoryTreeItem[],
    truncated: Boolean(data.truncated),
    stats: (data.stats ?? null) as RepositoryStats | null,
  };
}

export async function searchRepository(
  query: string,
  owner: string,
  repo: string,
  branch: string,
): Promise<{
  results: SearchResult[];
  partial: boolean;
  searchedFiles: number;
  totalFiles: number;
}> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return { results: [], partial: false, searchedFiles: 0, totalFiles: 0 };

  const params = new URLSearchParams({ owner, repo, q: trimmedQuery, branch });
  const response = await apiFetch(`/api/github/search?${params.toString()}`);

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || "Failed to search repository");
  }
  if (!Array.isArray(data?.results)) {
    throw new Error("The backend returned an invalid search response");
  }

  return {
    results: data.results,
    partial: Boolean(data.partial),
    searchedFiles: Number(data.searchedFiles) || 0,
    totalFiles: Number(data.totalFiles) || 0,
  };
}

export async function getRepositoryFile(
  owner: string,
  repo: string,
  path: string,
  branch?: string,
): Promise<FileData> {
  const params = new URLSearchParams({ owner, repo, path });
  if (branch) params.set("branch", branch);

  const response = await apiFetch(`/api/github/file?${params.toString()}`);

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "Failed to fetch repository file");
  }

  if (!data?.file) throw new Error("The backend returned an invalid file response");
  return data.file;
}

export async function askLensAgent(
  question: string,
  owner: string,
  repo: string,
  branch: string,
  sessionId: string,
  history: AgentHistoryMessage[],
): Promise<AgentResponse> {
  const response = await apiFetch("/api/github/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ owner, repo, branch, question, sessionId, history }),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || "Lens Agent could not generate an answer");
  }
  if (typeof data?.answer !== "string" || !Array.isArray(data.sources)) {
    throw new Error("The backend returned an invalid Lens Agent response");
  }

  return {
    text: data.answer,
    sources: data.sources,
  };
}

export async function downloadRepositoryReport({
  owner,
  name,
  branch,
}: RepositoryReportMetadata): Promise<Blob> {
  const params = new URLSearchParams({ owner, repo: name, branch });
  const response = await apiFetch(`/api/github/report.pdf?${params.toString()}`);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || "Failed to generate the repository PDF report");
  }
  const blob = await response.blob();
  if (blob.type !== "application/pdf") {
    throw new Error("The backend returned an invalid PDF report");
  }
  return blob;
}

/**
 * Lightweight client-side mirror of the backend URL parser, used only to enable/disable the Analyze button.
 * The backend remains the source of truth. Accepts https://github.com/o/r, .git, /tree/<branch>, github.com/o/r, o/r.
 */
export function isLikelyGitHubRepository(input: string): boolean {
  const value = input.trim();
  if (!value) return false;
  if (/^[\w.-]+\/[\w.-]+$/.test(value)) return true;
  if (/^git@github\.com:[\w.-]+\/[\w.-]+?(\.git)?\/?$/i.test(value)) return true;
  return /^(https?:\/\/)?(www\.)?github\.com\/[\w.-]+\/[\w.-]+?(\.git)?(\/(tree|blob)\/\S+)?\/?$/i.test(
    value,
  );
}

const RECENT_KEY = "lensrepo:recent";
const RECENT_LIMIT = 5;

/** Recently analyzed repositories ("owner/name"), newest first. Stored only in this browser. */
export function getRecentRepositories(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string").slice(0, RECENT_LIMIT)
      : [];
  } catch {
    return []; // storage unavailable (private mode, blocked cookies) or corrupted: behave as if empty
  }
}

export function rememberRepository(fullName: string): void {
  try {
    const next = [
      fullName,
      ...getRecentRepositories().filter((entry) => entry.toLowerCase() !== fullName.toLowerCase()),
    ];
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next.slice(0, RECENT_LIMIT)));
  } catch {
    // Non-essential convenience; ignore storage failures.
  }
}

export function forgetRecentRepositories(): void {
  try {
    window.localStorage.removeItem(RECENT_KEY);
  } catch {
    // ignore
  }
}

export type HealthCheck = {
  id: string;
  label: string;
  weight: number;
  passed: boolean;
  hint: string;
};
export type RepositoryInsights = {
  repository: {
    fullName: string;
    description: string | null;
    branch: string;
    stars: number;
    forks: number;
    license: string | null;
    archived: boolean;
    pushedAt: string | null;
    topics: string[];
  };
  repositoryType: string;
  truncated: boolean;
  stats: RepositoryStats | null;
  health: { score: number; grade: string; checks: HealthCheck[]; note: string };
  composition: { counts: Record<string, number>; total: number; testToSourceRatio: number | null };
  largestFiles: { path: string; size: number }[];
  technologies: { name: string; source: string; category: string; confirmed: boolean }[];
  howToRun: { commands: string[][]; scripts: Record<string, string>; entryPoints: string[] };
  features: { title: string; status: string }[];
  summary: string;
};

export async function fetchRepositoryInsights(
  owner: string,
  repo: string,
  branch: string,
): Promise<RepositoryInsights> {
  const params = new URLSearchParams({ owner, repo, branch });
  const response = await apiFetch(`/api/github/insights?${params.toString()}`);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || "Failed to compute repository insights");
  if (!data?.insights?.health) throw new Error("The backend returned invalid insights");
  return data.insights as RepositoryInsights;
}
