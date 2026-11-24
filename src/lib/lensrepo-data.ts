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

export const repositoryFiles: [FileData, ...FileData[]] = [
  {
    path: "src/auth/login.ts",
    language: "TypeScript",
    content: `import { authClient } from "../services/auth-client";
import type { Credentials, Session } from "./types";

export async function login(credentials: Credentials): Promise<Session> {
  const result = await authClient.signIn({
    email: credentials.email,
    password: credentials.password,
  });

  if (!result.session) {
    throw new Error("Authentication failed");
  }

  return result.session;
}

export async function logout(): Promise<void> {
  await authClient.signOut();
}`,
  },
  {
    path: "src/middleware/auth.ts",
    language: "TypeScript",
    content: `import type { RequestContext } from "../types";
import { verifySession } from "../services/auth-client";

export async function requireAuth(context: RequestContext) {
  const token = context.headers.get("authorization");
  const session = await verifySession(token);

  if (!session) {
    return new Response("Unauthorized", { status: 401 });
  }

  return { userId: session.user.id };
}`,
  },
  {
    path: "src/routes/auth.ts",
    language: "TypeScript",
    content: `import { login } from "../auth/login";
import { validateCredentials } from "../auth/schema";

export async function POST(request: Request) {
  const payload = await request.json();
  const credentials = validateCredentials(payload);
  const session = await login(credentials);

  return Response.json({ user: session.user });
}`,
  },
  {
    path: "src/services/api-client.ts",
    language: "TypeScript",
    content: `const API_BASE_URL = "/api";

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API_BASE_URL + path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });

  if (!response.ok) throw new Error("API request failed");
  return response.json() as Promise<T>;
}`,
  },
  {
    path: "src/db/connection.ts",
    language: "TypeScript",
    content: `import { createPool } from "@vercel/postgres";

export const database = createPool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
});

export async function checkConnection() {
  return database.sql\`SELECT 1 as healthy\`;
}`,
  },
  {
    path: "README.md",
    language: "Markdown",
    content: `# LensRepo\n\nRepository intelligence for engineering teams.\n\n## Development\n\nInstall dependencies and run the local development server.`,
  },
  {
    path: "package.json",
    language: "JSON",
    content: `{
  "name": "lensrepo",
  "version": "1.0.0",
  "scripts": { "dev": "next dev", "build": "next build" },
  "dependencies": { "next": "latest", "react": "latest", "typescript": "latest" }
}`,
  },
];

export const tree = [
  { name: "src", type: "folder", children: [
    { name: "auth", type: "folder", children: [{ name: "login.ts", type: "file", path: "src/auth/login.ts" }] },
    { name: "db", type: "folder", children: [{ name: "connection.ts", type: "file", path: "src/db/connection.ts" }] },
    { name: "middleware", type: "folder", children: [{ name: "auth.ts", type: "file", path: "src/middleware/auth.ts" }] },
    { name: "routes", type: "folder", children: [{ name: "auth.ts", type: "file", path: "src/routes/auth.ts" }] },
    { name: "services", type: "folder", children: [{ name: "api-client.ts", type: "file", path: "src/services/api-client.ts" }] },
  ]},
  { name: "public", type: "folder", children: [] },
  { name: "README.md", type: "file", path: "README.md" },
  { name: "package.json", type: "file", path: "package.json" },
  { name: "tsconfig.json", type: "file", path: "tsconfig.json" },
] as const;

export async function analyzeRepository(url: string) {
  let response: Response;
  try {
    response = await fetch("http://localhost:5000/api/github/analyze", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ url }),
    });
  } catch {
    throw new Error("Unable to connect to the LensRepo backend");
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "Failed to analyze repository");
  }

  if (!data?.repository || !Array.isArray(data.tree)) {
    throw new Error("The backend returned an invalid repository analysis");
  }

  return {
    owner: data.repository.owner,
    name: data.repository.name,
    fullName: data.repository.fullName,
    description: data.repository.description,
    url: data.repository.url,
    defaultBranch: data.repository.defaultBranch,
    language: data.repository.language,
    stars: data.repository.stars,
    forks: data.repository.forks,
    isPrivate: data.repository.isPrivate,
    tree: data.tree,
  };
}

export async function searchRepository(query: string, owner: string, repo: string, branch: string): Promise<{ results: SearchResult[]; partial: boolean; searchedFiles: number; totalFiles: number }> {
  const trimmedQuery = query.trim();
  if (!trimmedQuery) return { results: [], partial: false, searchedFiles: 0, totalFiles: 0 };

  const params = new URLSearchParams({ owner, repo, q: trimmedQuery, branch });
  let response: Response;
  try {
    response = await fetch(`http://localhost:5000/api/github/search?${params.toString()}`);
  } catch {
    throw new Error("Unable to connect to the LensRepo backend");
  }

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
    totalFiles: Number(data.totalFiles) || 0
  };
}

export async function getRepositoryFile(owner: string, repo: string, path: string, branch?: string): Promise<FileData> {
  const params = new URLSearchParams({ owner, repo, path });
  if (branch) params.set("branch", branch);

  let response: Response;
  try {
    response = await fetch(`http://localhost:5000/api/github/file?${params.toString()}`);
  } catch {
    throw new Error("Unable to connect to the LensRepo backend");
  }

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(data?.error || "Failed to fetch repository file");
  }

  if (!data?.file) throw new Error("The backend returned an invalid file response");
  return data.file;
}

export async function askLensAgent(question: string, owner: string, repo: string, branch: string, sessionId: string, history: AgentHistoryMessage[]): Promise<AgentResponse> {
  let response: Response;
  try {
    response = await fetch("http://localhost:5000/api/github/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ owner, repo, branch, question, sessionId, history })
    });
  } catch {
    throw new Error("Unable to connect to the LensRepo backend");
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || "Lens Agent could not generate an answer");
  }
  if (typeof data?.answer !== "string" || !Array.isArray(data.sources)) {
    throw new Error("The backend returned an invalid Lens Agent response");
  }

  return {
    text: data.answer,
    sources: data.sources
  };
}

export async function downloadRepositoryReport({ owner, name, branch }: RepositoryReportMetadata): Promise<Blob> {
  const params = new URLSearchParams({ owner, repo: name, branch });
  let response: Response;
  try {
    response = await fetch(`http://localhost:5000/api/github/report.pdf?${params.toString()}`);
  } catch {
    throw new Error("Unable to connect to the LensRepo backend");
  }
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
