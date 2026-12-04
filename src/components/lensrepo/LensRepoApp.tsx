import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Github,
  ExternalLink,
  Check,
  Circle,
  Copy,
  Menu,
  X,
  Download,
  ChevronRight,
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  Search,
  PanelRightOpen,
  ArrowLeft,
  ArrowRight,
  TerminalSquare,
  Activity,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  analyzeRepository,
  askLensAgent,
  downloadRepositoryReport,
  getRepositoryFile,
  searchRepository,
  isLikelyGitHubRepository,
  fetchRepositoryInsights,
  type RepositoryInsights,
  getRecentRepositories,
  rememberRepository,
  forgetRecentRepositories,
  type RepositoryStats,
  type RepositoryTreeItem,
  type FileData,
  type AgentSource,
  type AgentHistoryMessage,
  type SearchResult,
} from "@/lib/lensrepo-data";

type Stage = "landing" | "analyzing" | "workspace";
type WorkspaceView = "explore" | "find" | "insights" | "report";
type TreeNode = {
  name: string;
  type: "folder" | "file";
  path?: string;
  children?: TreeNode[];
};

type GitHubTreeItem = RepositoryTreeItem;
/** One-click demos on the landing page: well-known public repositories in different ecosystems. */
const EXAMPLE_REPOSITORIES = ["expressjs/express", "pallets/flask", "vitejs/vite"];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function buildRepositoryTree(items: GitHubTreeItem[]): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeNode[]>([["", root]]);

  // Parents are created on demand, so ordering of the GitHub response does not matter.
  const ensureFolder = (path: string): TreeNode[] => {
    const existing = folders.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const parent = ensureFolder(slash === -1 ? "" : path.slice(0, slash));
    const node: TreeNode = { name: path.slice(slash + 1), type: "folder", children: [] };
    parent.push(node);
    folders.set(path, node.children!);
    return node.children!;
  };

  for (const item of items) {
    if (item.type === "tree") {
      ensureFolder(item.path);
      continue;
    }
    const slash = item.path.lastIndexOf("/");
    ensureFolder(slash === -1 ? "" : item.path.slice(0, slash)).push({
      name: item.path.slice(slash + 1),
      type: "file",
      path: item.path,
    });
  }

  // Folders first, then files, each alphabetical (case-insensitive), like most editors.
  const sort = (nodes: TreeNode[]) => {
    nodes.sort((a, b) =>
      a.type === b.type
        ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
        : a.type === "folder"
          ? -1
          : 1,
    );
    nodes.forEach((node) => node.children && sort(node.children));
  };
  sort(root);
  return root;
}

function Brand({ compact = false, onHome }: { compact?: boolean; onHome?: () => void }) {
  const content = (
    <>
      <span className="grid size-8 place-items-center border border-primary/50 bg-primary/10 text-primary">
        <Search size={17} strokeWidth={2.2} />
      </span>
      <span className={compact ? "text-sm font-semibold" : "text-base font-semibold"}>
        Lens<span className="text-primary">Repo</span>
      </span>
    </>
  );
  return onHome ? (
    <button
      type="button"
      onClick={onHome}
      aria-label="Return to LensRepo home"
      className="flex items-center gap-2.5 text-left"
    >
      {content}
    </button>
  ) : (
    <div className="flex items-center gap-2.5">{content}</div>
  );
}

function Landing({
  onAnalyze,
  error,
}: {
  onAnalyze: (url: string) => void;
  error?: string | null;
}) {
  const [url, setUrl] = useState("");
  const [focused, setFocused] = useState(false);
  const valid = isLikelyGitHubRepository(url);
  const [recent, setRecent] = useState<string[]>([]);
  // Read after mount so server-rendered and first client render match (localStorage is browser-only).
  useEffect(() => setRecent(getRecentRepositories()), []);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid) onAnalyze(url.trim());
  }
  return (
    <main className="technical-grid min-h-dvh overflow-hidden bg-background text-foreground">
      <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between border-b border-border/70 px-5 md:px-8">
        <Brand />
        <div className="flex items-center gap-1">
          <a href="https://github.com" target="_blank" rel="noreferrer" className="nav-link">
            <Github size={16} /> GitHub
          </a>
        </div>
      </nav>
      <section className="mx-auto grid min-h-[calc(100dvh-4rem)] max-w-6xl content-center px-5 pb-20 pt-14 md:px-8">
        <div className="mb-7 flex items-center gap-3 text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
          <span className="h-px w-8 bg-primary" /> Repository intelligence
        </div>
        <div className="grid items-end gap-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="max-w-3xl">
            <h1 className="text-4xl font-semibold tracking-normal text-foreground sm:text-5xl md:text-6xl">
              Explore any Repo!
            </h1>
            <p className="mt-5 max-w-xl text-base leading-7 text-muted-foreground md:text-lg">
              Understand the structure, code, and architecture of any GitHub repository from one
              place.
            </p>
            <form onSubmit={submit} className="mt-10 max-w-3xl">
              <label
                htmlFor="repo-url"
                className="mb-2 block text-xs font-medium uppercase tracking-[0.12em] text-muted-foreground"
              >
                GitHub repository URL
              </label>
              <div
                className={`repo-input grid grid-cols-[auto_minmax(0,1fr)_auto] items-center border bg-surface transition-all duration-200 ${focused ? "border-primary shadow-instrument" : "border-border"}`}
              >
                <Github
                  className={valid || focused ? "ml-4 text-primary" : "ml-4 text-muted-foreground"}
                  size={19}
                />
                <input
                  id="repo-url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  placeholder="https://github.com/username/repository"
                  className="min-w-0 bg-transparent px-3 py-4 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
                  aria-describedby="url-status"
                />
                <Button type="submit" disabled={!valid} className="group mr-1 h-11 px-5">
                  Analyze{" "}
                  <ArrowRight
                    size={16}
                    className="transition-transform group-hover:translate-x-0.5"
                  />
                </Button>
              </div>
              <div id="url-status" className="mt-2 min-h-5 font-mono text-xs">
                {error ? (
                  <span className="text-accent">{error}</span>
                ) : (
                  url && (
                    <span className={valid ? "text-primary" : "text-accent"}>
                      {valid
                        ? "Repository URL recognized"
                        : "Enter a github.com repository URL, e.g. https://github.com/owner/repo"}
                    </span>
                  )
                )}
              </div>
              {recent.length > 0 && (
                <div
                  className="mt-4 flex flex-wrap items-center gap-2"
                  aria-label="Recent repositories"
                >
                  <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                    Recent
                  </span>
                  {recent.map((entry) => (
                    <button
                      key={entry}
                      type="button"
                      onClick={() => onAnalyze(entry)}
                      className="recent-repo border border-border bg-surface px-2.5 py-1 font-mono text-xs text-foreground transition-colors hover:border-primary hover:text-primary"
                    >
                      {entry}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      forgetRecentRepositories();
                      setRecent([]);
                    }}
                    className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Clear
                  </button>
                </div>
              )}
              <div
                className="mt-3 flex flex-wrap items-center gap-2"
                aria-label="Example repositories"
              >
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                  Try
                </span>
                {EXAMPLE_REPOSITORIES.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    onClick={() => onAnalyze(entry)}
                    className="example-repo border border-dashed border-border px-2.5 py-1 font-mono text-xs text-muted-foreground transition-colors hover:border-primary hover:text-primary"
                  >
                    {entry}
                  </button>
                ))}
              </div>
            </form>
          </div>
          <div className="hidden border-l border-border pl-8 lg:block">
            <div
              className={`scope-visual relative mx-auto size-52 ${focused ? "is-active" : ""}`}
              aria-hidden="true"
            >
              <div className="absolute inset-0 grid place-items-center">
                <Search size={88} strokeWidth={1} className="text-primary" />
              </div>
              <span className="scope-line absolute left-0 right-0 top-1/2 h-px bg-primary/40" />
              <span className="absolute bottom-1 left-1/2 font-mono text-[10px] text-muted-foreground">
                LR / SCAN
              </span>
            </div>
          </div>
        </div>
        <div className="absolute bottom-6 left-1/2 hidden -translate-x-1/2 items-center gap-3 font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground md:flex">
          <span className="size-1.5 bg-primary" /> Index structure{" "}
          <span className="text-border">/</span> Trace code <span className="text-border">/</span>{" "}
          Explain systems
        </div>
      </section>
    </main>
  );
}

const analysisSteps = [
  "Repository connected",
  "Repository structure discovered",
  "Files indexed",
  "Code analyzed",
  "Building repository map",
  "Preparing Lens Agent",
];
function Analysis({
  repo,
  ready,
  onComplete,
  onBack,
}: {
  repo: string;
  ready: boolean;
  onComplete: () => void;
  onBack: () => void;
}) {
  const [step, setStep] = useState(0);
  const [animationDone, setAnimationDone] = useState(false);
  // The visual steps are paced for readability, but the workspace only opens once the real analysis has finished.
  useEffect(() => {
    let active = true;
    (async () => {
      for (let i = 1; i <= analysisSteps.length; i += 1) {
        await wait(i === 1 ? 450 : 520);
        if (!active) return;
        setStep(i);
      }
      await wait(450);
      if (active) setAnimationDone(true);
    })();
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (animationDone && ready) onComplete();
  }, [animationDone, ready, onComplete]);
  const waiting = animationDone && !ready;
  return (
    <main className="technical-grid flex min-h-dvh items-center justify-center bg-background px-5 text-foreground">
      <div className="w-full max-w-xl border border-border bg-surface">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-3">
            <Button
              variant="ghost"
              size="icon"
              onClick={onBack}
              aria-label="Back to repository URL"
            >
              <ArrowLeft size={16} />
            </Button>
            <Brand compact onHome={onBack} />
          </div>
          <span className="hidden font-mono text-[10px] uppercase tracking-[0.15em] text-primary sm:inline">
            Analysis session
          </span>
        </div>
        <div className="p-6 sm:p-9">
          <div className="flex items-center gap-4">
            <div className="scan-icon grid size-14 place-items-center border border-primary/60 bg-primary/10 text-primary">
              <Search size={26} />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.15em] text-primary">
                Analyzing repository
              </p>
              <p className="mt-1 truncate font-mono text-sm text-muted-foreground">{repo}</p>
            </div>
          </div>
          <div className="mt-8 border-t border-border">
            {analysisSteps.map((label, index) => {
              const complete = index < step;
              const current = index === step;
              return (
                <div
                  key={label}
                  className="grid grid-cols-[24px_1fr_auto] items-center gap-3 border-b border-border/70 py-3.5 text-sm"
                >
                  <span
                    className={
                      complete
                        ? "text-primary"
                        : current
                          ? "text-accent"
                          : "text-muted-foreground/50"
                    }
                  >
                    {complete ? <Check size={16} /> : <Circle size={12} />}
                  </span>
                  <span
                    className={complete || current ? "text-foreground" : "text-muted-foreground"}
                  >
                    {label}
                  </span>
                  <span className="font-mono text-[10px] uppercase text-muted-foreground">
                    {complete
                      ? waiting && index === analysisSteps.length - 1
                        ? "waiting"
                        : "done"
                      : current
                        ? "running"
                        : "queued"}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </main>
  );
}

function TreeItem({
  node,
  depth,
  selected,
  onSelect,
}: {
  node: TreeNode;
  depth: number;
  selected: string;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(depth === 0 && /^(src|lib|app|packages)$/i.test(node.name));
  const folder = node.type === "folder";
  return (
    <div>
      <Button
        variant="ghost"
        size="sm"
        className={`tree-row w-full justify-start border-0 px-2 font-normal ${selected === node.path ? "bg-primary/10 text-primary" : ""}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onClick={() => (folder ? setOpen(!open) : node.path && onSelect(node.path))}
      >
        {folder ? (
          <ChevronRight
            size={13}
            className={`shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
          />
        ) : (
          <span className="w-[13px]" />
        )}
        {folder ? (
          open ? (
            <FolderOpen size={15} className="text-primary" />
          ) : (
            <Folder size={15} className="text-muted-foreground" />
          )
        ) : node.name.endsWith(".md") ? (
          <FileText size={14} />
        ) : (
          <FileCode2 size={14} />
        )}
        <span className="truncate">{node.name}</span>
      </Button>
      {folder && open && (
        <div className="tree-children">
          {node.children?.map((child) => (
            <TreeItem
              key={`${node.name}-${child.name}`}
              node={child}
              depth={depth + 1}
              selected={selected}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function RepoTree({
  selected,
  onSelect,
  tree,
}: {
  selected: string;
  onSelect: (path: string) => void;
  tree: TreeNode[];
}) {
  return (
    <aside className="h-full overflow-y-auto bg-sidebar">
      <div className="flex h-10 items-center justify-between border-b border-border px-3">
        <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Project
        </span>
        <span className="font-mono text-[10px] text-muted-foreground">{tree.length} roots</span>
      </div>

      <div className="py-2">
        {tree.map((node) => (
          <TreeItem
            key={node.path || node.name}
            node={node}
            depth={0}
            selected={selected}
            onSelect={onSelect}
          />
        ))}
      </div>
    </aside>
  );
}

function CodeViewer({
  file,
  onCopy,
  repoUrl,
  branch,
}: {
  file: FileData;
  onCopy: () => void;
  repoUrl: string;
  branch: string;
}) {
  const lines = file.content.split("\n");
  const keywords = new Set([
    "import",
    "from",
    "export",
    "async",
    "function",
    "return",
    "if",
    "throw",
    "new",
    "await",
    "const",
    "type",
    "let",
    "var",
    "class",
    "def",
    "else",
    "for",
    "while",
    "try",
    "catch",
    "interface",
    "extends",
    "implements",
    "public",
    "private",
    "static",
    "package",
    "use",
    "fn",
    "func",
    "struct",
    "enum",
  ]);
  const types = new Set([
    "Promise",
    "Response",
    "string",
    "void",
    "number",
    "boolean",
    "int",
    "float",
    "str",
    "None",
    "null",
    "true",
    "false",
    "True",
    "False",
  ]);
  // Word-boundary tokenisation: "important" or "constant" must not be highlighted as keywords.
  const highlight = file.content.length < 200_000;
  const colorLine = (line: string) => {
    if (!highlight || line.length > 600) return line;
    return line.split(/(\b[A-Za-z_]+\b)/g).map((part, i) =>
      keywords.has(part) ? (
        <span key={i} className="text-syntax-keyword">
          {part}
        </span>
      ) : types.has(part) ? (
        <span key={i} className="text-syntax-type">
          {part}
        </span>
      ) : (
        part
      ),
    );
  };
  return (
    <section className="flex h-full min-w-0 flex-col bg-code">
      <header className="grid h-11 grid-cols-[minmax(0,1fr)_auto] items-center border-b border-border bg-surface px-3">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 size={14} className="shrink-0 text-primary" />
          <span className="truncate font-mono text-xs">{file.path}</span>
          <span className="hidden border-l border-border pl-2 font-mono text-[10px] text-muted-foreground sm:inline">
            {file.language}
          </span>
        </div>
        <div className="flex">
          <Button variant="ghost" size="icon" onClick={onCopy} title="Copy file">
            <Copy size={14} />
          </Button>
          <a
            href={`${repoUrl.replace(/\/$/, "")}/blob/${branch.split("/").map(encodeURIComponent).join("/")}/${file.path.split("/").map(encodeURIComponent).join("/")}`}
            target="_blank"
            rel="noreferrer"
            className="icon-link"
            title="Open file on GitHub"
          >
            <Github size={14} />
          </a>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4 font-mono text-[12px] leading-6 sm:p-5 sm:text-[13px]">
        {lines.map((line, index) => (
          <div
            key={index}
            className="grid grid-cols-[2rem_minmax(max-content,1fr)] text-code-foreground"
          >
            <span className="select-none pr-4 text-right text-muted-foreground/45">
              {index + 1}
            </span>
            <code className="whitespace-pre pr-8">{colorLine(line)}</code>
          </div>
        ))}
      </div>
      <footer className="flex h-7 items-center justify-end gap-4 border-t border-border px-3 font-mono text-[10px] text-muted-foreground">
        <span>UTF-8</span>
        <span>LF</span>
        <span>{file.language}</span>
      </footer>
    </section>
  );
}

function FilePlaceholder({ children }: { children: ReactNode }) {
  return (
    <section className="grid h-full place-items-center bg-code p-6 text-center">
      <p className="max-w-md text-sm leading-6 text-muted-foreground">{children}</p>
    </section>
  );
}

function SearchPanel({
  owner,
  repo,
  branch,
  onOpenFile,
}: {
  owner: string;
  repo: string;
  branch: string;
  onOpenFile: (path: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [partial, setPartial] = useState(false);
  const [searchedFiles, setSearchedFiles] = useState(0);
  const [totalFiles, setTotalFiles] = useState(0);
  const requestId = useRef(0);
  useEffect(() => {
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    const trimmedQuery = query.trim();
    if (!trimmedQuery) {
      setResults([]);
      setError(null);
      setPartial(false);
      setSearchedFiles(0);
      setTotalFiles(0);
      setLoading(false);
      return;
    }

    setResults([]);
    setPartial(false);
    setSearchedFiles(0);
    setTotalFiles(0);
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      void searchRepository(trimmedQuery, owner, repo, branch)
        .then((response) => {
          if (requestId.current !== currentRequest) return;
          setResults(response.results);
          setPartial(response.partial);
          setSearchedFiles(response.searchedFiles);
          setTotalFiles(response.totalFiles);
        })
        .catch((searchError: unknown) => {
          if (requestId.current !== currentRequest) return;
          setResults([]);
          setError(
            searchError instanceof Error ? searchError.message : "Failed to search repository",
          );
        })
        .finally(() => {
          if (requestId.current === currentRequest) setLoading(false);
        });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [branch, owner, query, repo]);

  return (
    <section className="h-full overflow-y-auto bg-code p-5 md:p-8">
      <div className="mx-auto max-w-3xl">
        <p className="section-label">Find in repository</p>
        <div className="mt-4 flex items-center border border-border bg-surface focus-within:border-primary focus-within:shadow-instrument">
          <Search size={16} className="ml-3 text-primary" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files, folders, or code"
            className="w-full bg-transparent px-3 py-3 font-mono text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>
        {loading ? (
          <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-primary">
            Searching repository...
          </p>
        ) : error ? (
          <p className="mt-3 text-xs text-accent">{error}</p>
        ) : query.trim() ? (
          <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            {results.length} matches
            {partial ? ` · searched ${searchedFiles} of ${totalFiles} files` : ""}
          </p>
        ) : (
          <p className="mt-3 font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
            Search paths and file contents in this repository
          </p>
        )}
        <div className="mt-5 border-t border-border">
          {!loading && !error && query.trim() && results.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              No files, folders, or code matched “{query.trim()}”.
            </p>
          ) : (
            results.map((result) => (
              <Button
                key={`${result.matchType}-${result.path}-${result.line || 0}`}
                variant="ghost"
                className="search-result h-auto w-full justify-start border-x-0 border-t-0 border-b border-border/70 px-3 py-4 text-left"
                disabled={result.type === "folder"}
                onClick={() => onOpenFile(result.path)}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 font-mono text-xs text-primary">
                    {result.type === "folder" ? <Folder size={14} /> : <FileCode2 size={14} />}
                    <span className="truncate">{result.path}</span>
                    {result.line !== null && (
                      <span className="text-muted-foreground">:{result.line}</span>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-[9px] uppercase tracking-[0.12em] text-muted-foreground">
                    {result.matchType === "content"
                      ? "Code match"
                      : result.type === "folder"
                        ? "Folder match"
                        : "Path match"}
                  </div>
                  <p className="mt-2 truncate font-mono text-xs font-normal text-muted-foreground">
                    {result.snippet}
                  </p>
                </div>
              </Button>
            ))
          )}
        </div>
      </div>
    </section>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const COMPOSITION_LABELS: Record<string, string> = {
  source: "Source code",
  tests: "Tests",
  docs: "Documentation",
  config: "Configuration",
  assets: "Assets",
  data: "Data",
  other: "Other",
};
const COMPOSITION_COLORS = [
  "bg-primary",
  "bg-chart-2",
  "bg-accent",
  "bg-chart-4",
  "bg-chart-5",
  "bg-chart-1",
  "bg-muted-foreground",
];

function InsightsPanel({
  owner,
  repo,
  branch,
  onOpenFile,
}: {
  owner: string;
  repo: string;
  branch: string;
  onOpenFile: (path: string) => void;
}) {
  const [insights, setInsights] = useState<RepositoryInsights | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setInsights(null);
    setError(null);
    fetchRepositoryInsights(owner, repo, branch)
      .then((result) => active && setInsights(result))
      .catch(
        (reason: unknown) =>
          active &&
          setError(reason instanceof Error ? reason.message : "Failed to compute insights"),
      );
    return () => {
      active = false;
    };
  }, [owner, repo, branch, attempt]);

  if (error) {
    return (
      <section className="insights-panel flex h-full flex-col items-center justify-center gap-3 bg-code p-8 text-center">
        <p className="max-w-md text-sm text-muted-foreground" role="alert">
          {error}
        </p>
        <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
          Try again
        </Button>
      </section>
    );
  }
  if (!insights) {
    return (
      <section className="insights-panel flex h-full items-center justify-center bg-code p-8">
        <p className="font-mono text-xs uppercase tracking-[0.12em] text-muted-foreground">
          Analyzing repository health...
        </p>
      </section>
    );
  }

  const { health, composition } = insights;
  const compositionEntries = Object.entries(composition.counts).filter(([, count]) => count > 0);
  const languageTotal =
    (insights.stats?.languages ?? []).reduce((sum, entry) => sum + entry.count, 0) || 1;
  const scoreColor =
    health.score >= 70 ? "text-primary" : health.score >= 50 ? "text-accent" : "text-destructive";

  return (
    <section className="insights-panel h-full overflow-y-auto bg-code p-5 md:p-8">
      <div className="mx-auto max-w-4xl space-y-8">
        <div className="border-b border-border pb-5">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-primary">
            Repository insights
          </p>
          <h2 className="mt-2 text-2xl font-semibold">{insights.repository.fullName}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            {insights.summary.slice(0, 280)}
          </p>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs text-muted-foreground">
            <span>{insights.repositoryType}</span>
            <span>{insights.repository.stars.toLocaleString()} stars</span>
            <span>{insights.repository.forks.toLocaleString()} forks</span>
            {insights.repository.license && <span>{insights.repository.license}</span>}
            {insights.repository.pushedAt && (
              <span>pushed {new Date(insights.repository.pushedAt).toLocaleDateString()}</span>
            )}
            {insights.repository.archived && <span className="text-accent">archived</span>}
          </div>
        </div>

        <div className="grid gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
          <div
            className="border border-border bg-surface p-5 text-center"
            data-testid="health-score"
          >
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Project health
            </p>
            <p className={`mt-3 text-6xl font-semibold ${scoreColor}`}>{health.score}</p>
            <p className="mt-1 font-mono text-xs text-muted-foreground">
              out of 100 - grade {health.grade}
            </p>
            <p className="mt-4 text-[11px] leading-5 text-muted-foreground">{health.note}</p>
          </div>
          <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2" aria-label="Health checklist">
            {health.checks.map((check) => (
              <li
                key={check.id}
                className="flex items-start gap-2 text-sm"
                title={check.passed ? undefined : check.hint}
              >
                {check.passed ? (
                  <Check size={15} className="mt-0.5 shrink-0 text-primary" aria-label="present" />
                ) : (
                  <X
                    size={15}
                    className="mt-0.5 shrink-0 text-muted-foreground"
                    aria-label="missing"
                  />
                )}
                <span className={check.passed ? "" : "text-muted-foreground"}>
                  {check.label}
                  {!check.passed && (
                    <span className="block text-[11px] leading-4 text-muted-foreground/80">
                      {check.hint}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
            Composition ({composition.total.toLocaleString()} files)
          </h3>
          <div
            className="mt-3 flex h-3 w-full overflow-hidden border border-border"
            role="img"
            aria-label="File composition"
          >
            {compositionEntries.map(([key, count], index) => (
              <div
                key={key}
                className={COMPOSITION_COLORS[index % COMPOSITION_COLORS.length]}
                style={{ width: `${(count / composition.total) * 100}%` }}
                title={`${COMPOSITION_LABELS[key] ?? key}: ${count}`}
              />
            ))}
          </div>
          <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            {compositionEntries.map(([key, count], index) => (
              <li key={key} className="flex items-center gap-1.5">
                <i
                  className={`inline-block size-2 ${COMPOSITION_COLORS[index % COMPOSITION_COLORS.length]}`}
                />
                {COMPOSITION_LABELS[key] ?? key} {count.toLocaleString()}
              </li>
            ))}
          </ul>
          {composition.testToSourceRatio !== null && (
            <p className="mt-2 text-xs text-muted-foreground">
              Test files per source file: {composition.testToSourceRatio}
            </p>
          )}
        </div>

        {(insights.stats?.languages.length ?? 0) > 0 && (
          <div>
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Languages
            </h3>
            <ul className="mt-3 space-y-2">
              {insights.stats!.languages.slice(0, 6).map((language) => (
                <li
                  key={language.name}
                  className="grid grid-cols-[7rem_minmax(0,1fr)_3rem] items-center gap-3 text-xs"
                >
                  <span>{language.name}</span>
                  <span className="h-2 bg-surface">
                    <span
                      className="block h-full bg-primary"
                      style={{ width: `${(language.count / languageTotal) * 100}%` }}
                    />
                  </span>
                  <span className="text-right text-muted-foreground">
                    {Math.round((language.count / languageTotal) * 100)}%
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {insights.technologies.length > 0 && (
          <div>
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Tech stack
            </h3>
            <ul className="mt-3 flex flex-wrap gap-2">
              {insights.technologies.map((tech) => (
                <li
                  key={tech.name}
                  title={tech.source}
                  className={`border px-2.5 py-1 font-mono text-xs ${tech.confirmed ? "border-primary/60 text-foreground" : "border-dashed border-border text-muted-foreground"}`}
                >
                  {tech.name}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Solid outline: confirmed in source. Dashed: declared as a dependency only.
            </p>
          </div>
        )}

        {(insights.howToRun.commands.length > 0 ||
          Object.keys(insights.howToRun.scripts).length > 0) && (
          <div>
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              How to run
            </h3>
            {insights.howToRun.commands.slice(0, 2).map((block, index) => (
              <pre
                key={index}
                className="mt-3 overflow-x-auto border border-border bg-surface p-3 font-mono text-xs"
              >
                {block.join("\n")}
              </pre>
            ))}
            {Object.entries(insights.howToRun.scripts).length > 0 && (
              <ul className="mt-3 space-y-1 font-mono text-xs text-muted-foreground">
                {Object.entries(insights.howToRun.scripts)
                  .slice(0, 6)
                  .map(([name, command]) => (
                    <li key={name}>
                      <span className="text-foreground">{name}</span> - {command}
                    </li>
                  ))}
              </ul>
            )}
          </div>
        )}

        {insights.largestFiles.length > 0 && (
          <div>
            <h3 className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              Largest files
            </h3>
            <ul className="mt-3 divide-y divide-border border border-border">
              {insights.largestFiles.map((file) => (
                <li key={file.path}>
                  <button
                    type="button"
                    onClick={() => onOpenFile(file.path)}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left font-mono text-xs transition-colors hover:bg-surface"
                  >
                    <span className="truncate">{file.path}</span>
                    <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {insights.truncated && (
          <p className="text-xs text-accent">
            GitHub truncated this very large repository's file listing; figures are lower bounds.
          </p>
        )}
      </div>
    </section>
  );
}

function ReportPanel({ owner, repo, branch }: { owner: string; repo: string; branch: string }) {
  const [state, setState] = useState<"idle" | "generating" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  async function create() {
    if (state === "generating") return;
    setState("generating");
    setError(null);
    try {
      const blob = await downloadRepositoryReport({ owner, name: repo, branch });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = `${repo}-lensrepo-report.pdf`;
      document.body.appendChild(link); // required by some browsers for the click to start a download
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000); // revoking immediately can cancel the download
      setState("ready");
    } catch (reportError: unknown) {
      setError(
        reportError instanceof Error ? reportError.message : "Failed to generate the PDF report",
      );
      setState("error");
    }
  }
  return (
    <section className="h-full overflow-y-auto bg-code p-5 md:p-8">
      <div className="mx-auto max-w-3xl">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-4 border-b border-border pb-5">
          <div>
            <p className="section-label">Engineering artifact</p>
            <h2 className="mt-2 text-xl font-semibold">Repository Report</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              A source-backed PDF generated from the analyzed GitHub repository.
            </p>
          </div>
          <Button onClick={() => void create()} disabled={state === "generating"}>
            <FileText size={15} />{" "}
            {state === "generating"
              ? "Generating…"
              : state === "ready"
                ? "Generate Again"
                : "Generate PDF"}
          </Button>
        </div>
        {error && (
          <p className="mt-4 border border-accent/50 bg-accent/5 p-3 text-xs text-accent">
            {error}
          </p>
        )}
        <div className="grid min-h-[22rem] place-items-center border-b border-border">
          <div className="max-w-sm text-center">
            <TerminalSquare className="mx-auto text-muted-foreground" size={28} />
            <p className="mt-4 text-sm text-foreground">
              {state === "generating"
                ? "Preparing your source-backed PDF…"
                : state === "ready"
                  ? "PDF downloaded successfully."
                  : "Generate a professional repository report."}
            </p>{" "}
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              The report includes repository metadata, detected technologies, structure, important
              files, statistics, and fact-based findings. Optional Groq analysis is constrained to
              repository evidence.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function AgentPanel({
  owner,
  repo,
  branch,
  onOpenFile,
  onClose,
}: {
  owner: string;
  repo: string;
  branch: string;
  onOpenFile: (path: string) => void;
  onClose?: () => void;
}) {
  const suggestions = [
    "What does this project do?",
    "Explain the project architecture.",
    "Where is the main entry point?",
  ];
  type AgentMessage = AgentHistoryMessage & {
    id: string;
    sources?: AgentSource[];
    error?: string;
    pending?: boolean;
    retryQuestion?: string;
  };
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [sessionId, setSessionId] = useState(() => crypto.randomUUID());
  const requestId = useRef(0);
  const inFlight = useRef(false);

  function newChat() {
    requestId.current += 1;
    setMessages([]);
    setInput("");
    setLoading(false);
    setSessionId(crypto.randomUUID());
  }

  async function ask(value: string, retryMessage?: AgentMessage) {
    const trimmed = value.trim();
    if (!trimmed || loading || inFlight.current) return;
    inFlight.current = true;
    const currentRequest = requestId.current + 1;
    requestId.current = currentRequest;
    const history = messages
      .filter((message) => !message.error && !message.pending)
      .slice(-8)
      .map(({ role, content }) => ({ role, content }))
      .filter(
        (message, index, list) =>
          index === 0 ||
          message.role !== list[index - 1]?.role ||
          message.content !== list[index - 1]?.content,
      );
    const userMessage: AgentMessage = {
      id: `${currentRequest}-user`,
      role: "user",
      content: trimmed,
    };
    const assistantMessage: AgentMessage = {
      id: `${currentRequest}-assistant`,
      role: "assistant",
      content: "",
      pending: true,
      retryQuestion: trimmed,
    };
    setMessages((current) =>
      retryMessage
        ? [
            ...current.filter((message) => message.id !== retryMessage.id),
            userMessage,
            assistantMessage,
          ]
        : [...current, userMessage, assistantMessage],
    );
    setInput("");
    setLoading(true);
    try {
      const next = await askLensAgent(trimmed, owner, repo, branch, sessionId, history);
      if (requestId.current !== currentRequest) return;
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantMessage.id
            ? { ...message, content: next.text, sources: next.sources, pending: false }
            : message,
        ),
      );
    } catch (askError: unknown) {
      if (requestId.current !== currentRequest) return;
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantMessage.id
            ? {
                ...message,
                pending: false,
                error:
                  askError instanceof Error
                    ? askError.message
                    : "Lens Agent could not generate an answer",
              }
            : message,
        ),
      );
    } finally {
      inFlight.current = false;
      if (requestId.current === currentRequest) setLoading(false);
    }
  }

  return (
    <aside className="flex h-full min-w-0 flex-col bg-sidebar">
      <header className="grid min-h-14 grid-cols-[minmax(0,1fr)_auto_auto] items-center border-b border-border px-4">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-primary">
            Lens Agent
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">Ask about this repository.</p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={newChat}
          title="New chat"
          aria-label="New chat"
        >
          <span className="text-lg">+</span>
        </Button>
        {onClose && (
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close Lens Agent">
            <X size={16} />
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {messages.length === 0 ? (
          <div className="space-y-2">
            <p className="mb-4 font-mono text-[10px] uppercase text-muted-foreground">
              Suggested queries
            </p>
            {suggestions.map((item) => (
              <Button
                key={item}
                variant="ghost"
                className="h-auto w-full justify-between border border-border px-3 py-3 text-left text-xs font-normal"
                disabled={loading}
                onClick={() => void ask(item)}
              >
                <span>{item}</span>
                <ChevronRight size={14} />
              </Button>
            ))}
          </div>
        ) : (
          <div className="space-y-5">
            {messages.map((message) => (
              <div
                key={message.id}
                className={
                  message.role === "user"
                    ? "border-l border-border pl-3"
                    : "agent-answer border-l-2 border-primary pl-3"
                }
              >
                <p className="mb-1 font-mono text-[9px] uppercase tracking-[0.15em] text-muted-foreground">
                  {message.role === "user" ? "You" : "Lens Agent"}
                </p>
                {message.pending ? (
                  <p className="font-mono text-xs text-primary">Inspecting repository sources…</p>
                ) : message.error ? (
                  <>
                    <p className="text-sm leading-6 text-accent">{message.error}</p>
                    {!message.error.toLowerCase().includes("daily") &&
                      !message.error.toLowerCase().includes("quota exhausted") && (
                        <Button
                          variant="ghost"
                          className="mt-1 h-7 px-1 text-xs text-primary"
                          disabled={loading}
                          onClick={() =>
                            void ask(message.retryQuestion || message.content, message)
                          }
                        >
                          Retry
                        </Button>
                      )}
                  </>
                ) : (
                  <>
                    <p className="whitespace-pre-wrap text-sm leading-6 text-foreground">
                      {message.content}
                    </p>
                    {message.sources && message.sources.length > 0 && (
                      <div className="mt-3">
                        {message.sources.map((source) => (
                          <Button
                            key={`${message.id}-${source.path}-${source.line || 0}`}
                            variant="ghost"
                            className="h-auto min-h-8 w-full justify-start border-0 px-1 py-1 font-mono text-[11px] text-primary"
                            onClick={() => onOpenFile(source.path)}
                          >
                            <FileCode2 size={13} />
                            <span className="truncate">
                              {source.path}
                              {source.line ? `:${source.line}` : ""}
                            </span>
                          </Button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <form
        className="border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center border border-border bg-code focus-within:border-primary">
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about this repository..."
            className="min-w-0 bg-transparent px-3 py-3 text-xs outline-none placeholder:text-muted-foreground/70"
          />
          <Button
            type="submit"
            size="icon"
            variant="ghost"
            disabled={!input.trim() || loading}
            aria-label="Ask Lens Agent"
          >
            <ArrowRight size={15} />
          </Button>
        </div>
      </form>
    </aside>
  );
}

function Workspace({
  owner,
  name,
  repoUrl,
  defaultBranch,
  repoTree,
  stats,
  language,
  truncated,
  onBack,
}: {
  owner: string;
  name: string;
  repoUrl: string;
  defaultBranch: string;
  repoTree: TreeNode[];
  stats: RepositoryStats | null;
  language: string | null;
  truncated: boolean;
  onBack: () => void;
}) {
  const [view, setView] = useState<WorkspaceView>("explore");
  const [selectedPath, setSelectedPath] = useState("");
  const [file, setFile] = useState<FileData | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const fileRequest = useRef(0);
  function openFile(path: string) {
    const requestId = fileRequest.current + 1;
    fileRequest.current = requestId;
    setSelectedPath(path);
    setView("explore");
    setTreeOpen(false);
    setFile(null);
    setFileLoading(true);
    setFileError(null);
    void getRepositoryFile(owner, name, path, defaultBranch)
      .then((next) => {
        if (fileRequest.current !== requestId) return;
        setFile(next);
      })
      .catch((error: unknown) => {
        if (fileRequest.current !== requestId) return;
        setFileError(error instanceof Error ? error.message : "Failed to fetch repository file");
      })
      .finally(() => {
        if (fileRequest.current === requestId) setFileLoading(false);
      });
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(file?.content || "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      setFileError("Copy failed: clipboard access was denied by the browser.");
    }
  }
  const main =
    view === "explore" ? (
      fileLoading ? (
        <FilePlaceholder>Loading {selectedPath}...</FilePlaceholder>
      ) : fileError ? (
        <FilePlaceholder>
          Unable to load {selectedPath}: {fileError}
        </FilePlaceholder>
      ) : file ? (
        <CodeViewer
          file={file}
          onCopy={() => void copy()}
          repoUrl={repoUrl}
          branch={defaultBranch}
        />
      ) : (
        <FilePlaceholder>
          Select a file from the repository tree to inspect its contents.
        </FilePlaceholder>
      )
    ) : view === "find" ? (
      <SearchPanel owner={owner} repo={name} branch={defaultBranch} onOpenFile={openFile} />
    ) : view === "insights" ? (
      <InsightsPanel owner={owner} repo={name} branch={defaultBranch} onOpenFile={openFile} />
    ) : (
      <ReportPanel owner={owner} repo={name} branch={defaultBranch} />
    );
  const tabs: Array<{ id: WorkspaceView | "agent"; label: string; icon: ReactNode }> = [
    { id: "explore", label: "Explore", icon: <FileCode2 size={15} /> },
    { id: "find", label: "Find", icon: <Search size={15} /> },
    { id: "insights", label: "Insights", icon: <Activity size={15} /> },
    { id: "report", label: "Report", icon: <FileText size={15} /> },
    { id: "agent", label: "Lens Agent", icon: <PanelRightOpen size={15} /> },
  ];
  return (
    <main className="flex h-dvh min-h-[42rem] flex-col overflow-hidden bg-background text-foreground">
      <header className="grid min-h-16 grid-cols-[minmax(0,1fr)_auto] items-center border-b border-border bg-surface px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Button
            variant="ghost"
            size="icon-lg"
            onClick={onBack}
            aria-label="Back to repository URL"
          >
            <ArrowLeft size={18} />
          </Button>
          <Brand compact onHome={onBack} />
          <span className="hidden h-5 w-px bg-border sm:block" />
          <div className="hidden min-w-0 sm:block">
            <p className="truncate text-sm font-medium">{name}</p>
            <p className="truncate font-mono text-[10px] text-muted-foreground">
              {owner} / {name}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <div className="hidden items-center gap-3 font-mono text-[11px] text-muted-foreground lg:flex">
            {(stats?.primaryLanguage || language) && (
              <span>
                <i className="mr-1 inline-block size-1.5 bg-chart-2" />
                {stats?.primaryLanguage || language}
              </span>
            )}
            {stats && <span>{stats.files.toLocaleString()} files</span>}
            <span
              title={
                truncated
                  ? "GitHub truncated the file listing of this very large repository"
                  : undefined
              }
              className={truncated ? "text-accent" : "text-primary"}
            >
              <Check size={12} className="inline" /> {truncated ? "Partially analyzed" : "Analyzed"}
            </span>
          </div>
          <a href={repoUrl} target="_blank" rel="noreferrer" className="open-github">
            <Github size={15} />
            <span className="hidden sm:inline">Open on GitHub</span>
            <ExternalLink size={13} />
          </a>
        </div>
      </header>
      <nav className="flex h-13 items-center border-b border-border bg-background px-2">
        <Button
          variant="ghost"
          size="icon-lg"
          className="md:hidden"
          onClick={() => setTreeOpen(true)}
          aria-label="Open repository tree"
        >
          <Menu size={18} />
        </Button>
        {tabs.map((tab) => (
          <Button
            key={tab.id}
            variant="ghost"
            className={`workspace-tab h-13 border-x-0 border-t-0 px-3 ${tab.id !== "agent" && view === tab.id ? "is-active" : ""} ${tab.id === "agent" ? "ml-auto xl:hidden" : ""}`}
            onClick={() => (tab.id === "agent" ? setAgentOpen(true) : setView(tab.id))}
          >
            {tab.icon}
            <span className={tab.id === "agent" ? "hidden sm:inline" : ""}>{tab.label}</span>
          </Button>
        ))}
      </nav>
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[14rem_minmax(0,1fr)] xl:grid-cols-[15rem_minmax(0,1fr)_19rem]">
        <div className="hidden min-h-0 border-r border-border md:block">
          <RepoTree tree={repoTree} selected={selectedPath} onSelect={openFile} />
        </div>
        <div className="min-h-0 min-w-0">{main}</div>
        <div className="hidden min-h-0 border-l border-border xl:block">
          <AgentPanel owner={owner} repo={name} branch={defaultBranch} onOpenFile={openFile} />
        </div>
      </div>
      {treeOpen && (
        <div className="fixed inset-0 z-40 bg-overlay md:hidden" onClick={() => setTreeOpen(false)}>
          <div
            className="h-full w-[82%] max-w-xs border-r border-border"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex h-12 items-center justify-between border-b border-border bg-sidebar px-3">
              <span className="text-xs font-semibold">Repository</span>
              <Button variant="ghost" size="icon" onClick={() => setTreeOpen(false)}>
                <X size={16} />
              </Button>
            </div>
            <RepoTree tree={repoTree} selected={selectedPath} onSelect={openFile} />
          </div>
        </div>
      )}
      {agentOpen && (
        <div className="fixed inset-0 z-50 xl:hidden">
          <AgentPanel
            owner={owner}
            repo={name}
            branch={defaultBranch}
            onOpenFile={(path) => {
              openFile(path);
              setAgentOpen(false);
            }}
            onClose={() => setAgentOpen(false)}
          />
        </div>
      )}
      {copied && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 border border-primary bg-surface px-3 py-2 font-mono text-xs text-primary">
          File copied
        </div>
      )}
    </main>
  );
}

type AnalyzedRepository = Awaited<ReturnType<typeof analyzeRepository>>;

export function LensRepoApp() {
  const [stage, setStage] = useState<Stage>("landing");
  const [url, setUrl] = useState("");
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [repo, setRepo] = useState<AnalyzedRepository | null>(null);
  const analysisId = useRef(0);
  const complete = useCallback(() => setStage("workspace"), []);
  const repoTree = useMemo(() => (repo ? buildRepositoryTree(repo.tree) : []), [repo]);

  async function start(value: string) {
    const currentAnalysis = analysisId.current + 1;
    analysisId.current = currentAnalysis;
    setUrl(value);
    setRepo(null);
    setAnalysisError(null);
    setStage("analyzing");
    try {
      const analyzed = await analyzeRepository(value);
      if (analysisId.current === currentAnalysis) {
        setRepo(analyzed);
        rememberRepository(analyzed.fullName);
        // Shareable link: /?repo=owner/name re-opens this analysis.
        window.history.replaceState(
          null,
          "",
          `?repo=${encodeURIComponent(analyzed.fullName).replace("%2F", "/")}`,
        );
      }
    } catch (error: unknown) {
      // Ignore results from an analysis the user has already navigated away from.
      if (analysisId.current !== currentAnalysis) return;
      setStage("landing");
      setAnalysisError(error instanceof Error ? error.message : "Failed to analyze repository");
    }
  }

  function backToLanding() {
    analysisId.current += 1;
    window.history.replaceState(null, "", window.location.pathname);
    setRepo(null);
    setStage("landing");
  }

  // Open ?repo=owner/name links (and links like ?repo=https://github.com/owner/name) automatically.
  useEffect(() => {
    const shared = new URLSearchParams(window.location.search).get("repo");
    if (shared && isLikelyGitHubRepository(shared)) void start(shared);
    // Runs once on first load only; `start` is intentionally not a dependency.
  }, []);

  if (stage === "landing" || (stage === "workspace" && !repo))
    return <Landing onAnalyze={(value) => void start(value)} error={analysisError} />;
  if (stage === "analyzing")
    return (
      <Analysis repo={url} ready={repo !== null} onComplete={complete} onBack={backToLanding} />
    );
  return (
    <Workspace
      owner={repo!.owner}
      name={repo!.name}
      repoUrl={repo!.url}
      defaultBranch={repo!.branch}
      repoTree={repoTree}
      stats={repo!.stats}
      language={repo!.language}
      truncated={repo!.truncated}
      onBack={backToLanding}
    />
  );
}
