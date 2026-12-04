import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  analyzeRepository,
  forgetRecentRepositories,
  getRecentRepositories,
  isLikelyGitHubRepository,
  rememberRepository,
  askLensAgent,
  fetchRepositoryInsights,
} from "./lensrepo-data";

describe("isLikelyGitHubRepository", () => {
  it.each([
    "https://github.com/owner/repo",
    "https://github.com/owner/repo/",
    "https://github.com/owner/repo.git",
    "https://github.com/owner/repo/tree/main",
    "https://github.com/owner/repo/tree/feature/login/src",
    "https://github.com/owner/repo/blob/main/a.ts",
    "http://www.github.com/owner/repo",
    "github.com/owner/repo",
    "owner/repo",
    "git@github.com:owner/repo.git",
    "  owner/repo  ",
  ])("accepts %s", (value) => expect(isLikelyGitHubRepository(value)).toBe(true));

  it.each([
    "",
    "   ",
    "owner",
    "https://gitlab.com/owner/repo",
    "https://github.com/owner",
    "a b/c",
    "javascript:alert(1)",
  ])("rejects %j", (value) => expect(isLikelyGitHubRepository(value)).toBe(false));
});

describe("recent repositories", () => {
  beforeEach(() => window.localStorage.clear());

  it("keeps newest first, de-duplicates case-insensitively and caps the list", () => {
    ["a/one", "b/two", "c/three", "d/four", "e/five", "f/six"].forEach(rememberRepository);
    rememberRepository("C/Three");
    const recent = getRecentRepositories();
    expect(recent[0]).toBe("C/Three");
    expect(recent).toHaveLength(5);
    expect(recent.filter((entry) => entry.toLowerCase() === "c/three")).toHaveLength(1);
  });

  it("clears, and tolerates corrupted or unavailable storage", () => {
    rememberRepository("a/one");
    forgetRecentRepositories();
    expect(getRecentRepositories()).toEqual([]);
    window.localStorage.setItem("lensrepo:recent", "{not json");
    expect(getRecentRepositories()).toEqual([]);
    window.localStorage.setItem("lensrepo:recent", JSON.stringify([1, "ok/repo", null]));
    expect(getRecentRepositories()).toEqual(["ok/repo"]);
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(() => rememberRepository("x/y")).not.toThrow();
    spy.mockRestore();
  });
});

describe("backend calls", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("surfaces backend error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Repository not found" }), { status: 404 }),
      ),
    );
    await expect(analyzeRepository("o/missing")).rejects.toThrow("Repository not found");
  });

  it("explains when the backend is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await expect(analyzeRepository("o/r")).rejects.toThrow(/backend/i);
  });

  it("rejects malformed analysis responses instead of crashing the UI", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    await expect(analyzeRepository("o/r")).rejects.toThrow(/invalid repository analysis/i);
  });

  it("returns normalized analysis data", async () => {
    const body = {
      success: true,
      repository: {
        owner: "o",
        name: "r",
        fullName: "o/r",
        url: "https://github.com/o/r",
        defaultBranch: "main",
        selectedBranch: "dev",
        stars: 1,
        forks: 2,
      },
      tree: [{ path: "a.ts", type: "blob" }],
      truncated: true,
      stats: { files: 1, folders: 0, languages: [], primaryLanguage: "TypeScript" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
    );
    const result = await analyzeRepository("o/r");
    expect(result).toMatchObject({
      fullName: "o/r",
      branch: "dev",
      truncated: true,
      language: null,
    });
    expect(result.stats?.primaryLanguage).toBe("TypeScript");
  });

  it("sends Lens questions with session and history", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, answer: "hi", sources: [] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await askLensAgent("How?", "o", "r", "main", "session-12345", [
      { role: "user", content: "Hi" },
    ]);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({
      owner: "o",
      repo: "r",
      branch: "main",
      question: "How?",
      sessionId: "session-12345",
    });
  });

  it("loads repository insights and rejects malformed or failed responses", async () => {
    const insights = {
      health: { score: 70, grade: "B", checks: [], note: "" },
      repository: { fullName: "o/r" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true, insights }), { status: 200 })),
    );
    expect((await fetchRepositoryInsights("o", "r", "main")).health.score).toBe(70);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    await expect(fetchRepositoryInsights("o", "r", "main")).rejects.toThrow(/invalid insights/i);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Repository not found" }), { status: 404 }),
      ),
    );
    await expect(fetchRepositoryInsights("o", "r", "main")).rejects.toThrow("Repository not found");
  });
});
