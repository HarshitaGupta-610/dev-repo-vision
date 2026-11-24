const PDFDocument = require("pdfkit");
const { analyzePdfEvidence } = require("./groq.service");

const COLORS = {
  navy: "#0b1220",
  cyan: "#27d3e8",
  ink: "#e8f4ff",
  muted: "#b6cbe0",
  line: "#41627e",
  soft: "#153451"
};

const LANGUAGE_EXTENSIONS = {
  js: "JavaScript",
  jsx: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  py: "Python",
  java: "Java",
  go: "Go",
  rs: "Rust",
  rb: "Ruby",
  php: "PHP",
  c: "C",
  cpp: "C++",
  h: "C/C++",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  vue: "Vue",
  svelte: "Svelte"
};
const DOCUMENTATION_EXTENSIONS = new Set(["md", "mdx", "txt", "rst"]);

function safeText(value, fallback = "Not available") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function shortPath(path, max = 92) {
  if (path.length <= max) return path;
  return `${path.slice(0, max - 3)}...`;
}

function formatDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric"
  });
}

function collectLanguages(tree) {
  const counts = new Map();
  for (const item of tree) {
    if (item.type !== "blob") continue;
    const extension = item.path.split(".").pop().toLowerCase();
    const language = LANGUAGE_EXTENSIONS[extension];
    if (language) counts.set(language, (counts.get(language) || 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1]);
}

function detectTechnologies(files, tree) {
  const confirmed = new Map();
  const inferred = new Map();
  const add = (collection, name, source) => {
    if (!collection.has(name)) collection.set(name, source);
  };
  const confirm = (name, source) => {
    inferred.delete(name);
    add(confirmed, name, source);
  };
  const fileNames = new Set(tree.map((item) => item.path.split("/").pop().toLowerCase()));
  const packageFile = files.find((file) => file.path.split("/").pop().toLowerCase() === "package.json");
  if (packageFile) {
    try {
      const manifest = JSON.parse(packageFile.content);
      add(confirmed, "Node.js / npm", "package.json");
      const dependencies = {
        ...(manifest.dependencies || {}),
        ...(manifest.devDependencies || {})
      };
      const dependencyNames = Object.keys(dependencies);
      const dependencyLabels = [
        ["react", "React"], ["next", "Next.js"], ["vite", "Vite"],
        ["express", "Express"], ["@tanstack/react-router", "TanStack Router"],
        ["tailwindcss", "Tailwind CSS"], ["typescript", "TypeScript"],
        ["mysql2", "MySQL client"], ["cloudinary", "Cloudinary"],
        ["multer", "Multer"], ["bcrypt", "bcrypt"], ["cors", "CORS"]
      ];
      for (const [dependency, label] of dependencyLabels) {
        if (dependencyNames.includes(dependency)) add(inferred, label, `package.json dependency: ${dependency}; source usage not verified`);
      }
    } catch {
      add(inferred, "Node.js / npm", "package.json file present; manifest could not be parsed");
    }
  }
  if (fileNames.has("requirements.txt") || fileNames.has("pyproject.toml")) add(confirmed, "Python packaging", "Python dependency manifest");
  if (fileNames.has("pom.xml")) add(confirmed, "Maven", "pom.xml");
  if (fileNames.has("build.gradle") || fileNames.has("build.gradle.kts")) add(confirmed, "Gradle", "Gradle build file");
  if (fileNames.has("cargo.toml")) add(confirmed, "Cargo", "Cargo.toml");
  if (fileNames.has("go.mod")) add(confirmed, "Go modules", "go.mod");
  if (fileNames.has("dockerfile")) add(confirmed, "Docker", "Dockerfile");
  if (fileNames.has("tsconfig.json") && !confirmed.has("TypeScript")) add(inferred, "TypeScript", "tsconfig.json");
  if ((fileNames.has("vite.config.ts") || fileNames.has("vite.config.js")) && !confirmed.has("Vite")) add(inferred, "Vite", "Vite configuration file");
  const sourceImportLabels = [
    [/\bfrom\s+["']react["']|require\(["']react["']\)/, "React"],
    [/\bfrom\s+["']express["']|require\(["']express["']\)/, "Express"],
    [/\bfrom\s+["']mysql2["']|require\(["']mysql2["']\)/, "MySQL client"],
    [/\bfrom\s+["']cloudinary["']|require\(["']cloudinary["']\)/, "Cloudinary"]
  ];
  for (const file of files) {
    if (!/\.(js|jsx|ts|tsx|mjs|cjs)$/.test(file.path)) continue;
    for (const [pattern, name] of sourceImportLabels) {
      if (pattern.test(file.content)) confirm(name, `source import: ${file.path}`);
    }
  }
  return {
    confirmed: [...confirmed.entries()].map(([name, source]) => ({ name, source })),
    inferred: [...inferred.entries()].map(([name, source]) => ({ name, source }))
  };
}

function classifyImportantFile(file) {
  const path = file.path.toLowerCase();
  const name = path.split("/").pop();
  if (/readme/.test(name)) return ["Documentation", "Repository documentation and usage context."];
  if (/package\.json|requirements\.txt|pyproject\.toml|pom\.xml|build\.gradle|cargo\.toml|go\.mod/.test(name)) {
    return ["Dependencies", "Declares runtime or development dependencies."];
  }
  if (/dockerfile|tsconfig|vite\.config|next\.config|angular\.json|\.env\.example/.test(name)) {
    return ["Configuration", "Configures application tooling or deployment."];
  }
  if (/(frontend|client|web|public|ui)/.test(path)) return ["Frontend", "Frontend entry point or browser-facing code."];
  if (/(backend|server|api|route|controller|model)/.test(path)) return ["Backend/API", "Backend, API, route, or data-layer code."];
  return ["Application", "Selected application source file."];
}

function writeFooter(doc, url, pageNumber) {
  const bottomMargin = doc.page.margins.bottom;
  const y = doc.page.height - bottomMargin - 18;
  doc.save();
  doc.strokeColor(COLORS.line)
    .moveTo(doc.page.margins.left, y - 7)
    .lineTo(doc.page.width - doc.page.margins.right, y - 7)
    .stroke();
  doc.fillColor(COLORS.muted).fontSize(8).text("LensRepo", doc.page.margins.left, y, {
    width: 58,
    height: 10,
    lineBreak: false
  });
  doc.text(shortPath(url, 72), doc.page.margins.left + 68, y, {
    width: 340,
    height: 10,
    lineBreak: false,
    link: url
  });
  doc.text(`Page ${pageNumber}`, doc.page.width - doc.page.margins.right - 58, y, {
    width: 58,
    height: 10,
    align: "right",
    lineBreak: false
  });
  doc.restore();
}

function drawPageBackground(doc) {
  doc.save();
  doc.rect(0, 0, doc.page.width, doc.page.height).fill(COLORS.navy);
  doc.restore();
}

function prependPageBackgrounds(doc) {
  const background = [
    "q",
    "/DeviceRGB cs",
    "0.043137254901960784 0.07058823529411765 0.12549019607843137 scn",
    `0 0 ${doc.page.width} ${doc.page.height} re`,
    "f",
    "Q",
    ""
  ].join("\n");
  for (const page of doc._pageBuffer) {
    page.content.buffer.unshift(Buffer.from(`${background}\n`));
  }
}

function sectionTitle(doc, title, subtitle) {
  doc.fillColor(COLORS.navy).rect(52, 48, 490, 28).fill();
  doc.fillColor(COLORS.cyan).fontSize(9).font("Helvetica-Bold").text("LENSREPO REPORT", 64, 58, {
    width: 140,
    height: 12,
    lineBreak: false
  });
  doc.fillColor(COLORS.cyan).rect(52, 88, 490, 3).fill();
  doc.fillColor(COLORS.ink).fontSize(22).font("Helvetica-Bold").text(title, 52, 108, { width: 490 });
  if (subtitle) doc.fillColor(COLORS.muted).fontSize(10).font("Helvetica").text(subtitle, 52, 138, { width: 490 });
  doc.y = 168;
}

function keyValue(doc, label, value, y) {
  doc.fillColor(COLORS.muted).fontSize(9).font("Helvetica-Bold").text(label, 52, y, { width: 125 });
  doc.fillColor(COLORS.ink).fontSize(10).font("Helvetica").text(safeText(value == null ? "" : String(value)), 180, y, { width: 360 });
}

function tableHeader(doc, columns) {
  const y = doc.y;
  doc.fillColor("#163d5d").rect(52, y, 490, 22).fill();
  let x = 62;
  for (const column of columns) {
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(8).text(column.label, x, y + 7, {
      width: column.width,
      height: 10,
      lineBreak: false
    });
    x += column.width;
  }
  doc.y = y + 28;
}

function tableRow(doc, values, widths, alternate) {
  let y = doc.y;
  let height = Math.max(...values.map((value, index) =>
    doc.heightOfString(String(value), { width: widths[index] - 12, fontSize: 8.5 }) + 12
  ), 22);
  if (y + height > doc.page.height - doc.page.margins.bottom - 28) {
    doc.addPage();
    sectionTitle(doc, "Major project features", "Continuation of source-verified feature evidence.");
    y = doc.y;
    height = Math.max(...values.map((value, index) =>
      doc.heightOfString(String(value), { width: widths[index] - 12, fontSize: 8.5 }) + 12
    ), 22);
  }
  if (alternate) doc.fillColor(COLORS.soft).rect(52, y - 3, 490, height).fill();
  let x = 62;
  values.forEach((value, index) => {
    doc.fillColor(COLORS.ink).font("Helvetica").fontSize(8.5).text(String(value), x, y + 3, {
      width: widths[index] - 12,
      height: height - 6
    });
    x += widths[index];
  });
  doc.y = y + height;
}

function addList(doc, items, options = {}) {
  const max = options.max || items.length;
  items.slice(0, max).forEach((item) => {
    doc.fillColor(COLORS.cyan).fontSize(10).text("•", { continued: true, lineGap: 2 });
    doc.fillColor(COLORS.ink).fontSize(10).text(` ${item}`, { indent: 8, width: 470, lineGap: 2 });
  });
}

function extractSourceSignals(file) {
  const content = file.content;
  const endpoints = [
    ...[...content.matchAll(/\b(?:app|router)\.(get|post|put|patch|delete|use)\s*\(\s*["'`]([^"'`]+)["'`]/gi)].map((m) => `${m[1].toUpperCase()} ${m[2]}`),
    ...[...content.matchAll(/@\s*(?:Get|Post|Put|Patch|Delete|Request)Mapping\s*\(\s*(?:value\s*=\s*)?["'`]([^"'`]+)["'`]/gi)].map((m) => `MAPPED ${m[1]}`),
    ...[...content.matchAll(/@\s*(?:app|router)\.(?:route|api_route)\s*\(\s*["'`]([^"'`]+)["'`]/gi)].map((m) => `ROUTE ${m[1]}`),
    ...[...content.matchAll(/\b(?:fetch|axios\.(?:get|post|put|patch|delete)|requests\.(?:get|post|put|patch|delete))\s*\(\s*[`"']([^`"']+)[`"']/gi)].map((m) => `CLIENT ${m[1]}`)
  ];
  const functions = [
    ...[...content.matchAll(/\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
    ...[...content.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g)].map((m) => m[1]),
    ...[...content.matchAll(/\b(?:public|private|protected|static|async)?\s*([A-Za-z_$][\w$]*)\s*\([^)\n]*\)\s*\{/g)].map((m) => m[1])
  ];
  const executableContent = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^\s*#.*$/gm, "");
  const sql = [
    ...[...executableContent.matchAll(/(?:execute|query|raw\s*\()[\s\S]{0,80}?[`"']([\s\S]{0,320}?)[`"']/gi)]
      .map((m) => m[1])
      .filter((statement) => /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i.test(statement))
      .map((statement) => statement.replace(/\s+/g, " ").trim()),
    ...(/\.sql$/i.test(file.path)
      ? executableContent.split(/\r?\n/)
        .filter((line) => /^\s*(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i.test(line.trim()))
        .map((line) => line.trim().slice(0, 320).replace(/\s+/g, " "))
      : [])
  ];
  return {
    endpoints: [...new Set(endpoints)].slice(0, 12),
    functions: [...new Set(functions)].filter((name) => !["if", "for", "while", "switch", "catch"].includes(name)).slice(0, 16),
    sql: [...new Set(sql)].slice(0, 8),
    auth: /\b(login|register|signup|authenticate|authorization|bcrypt|password|token|session|jwt|oauth)\b/i.test(content),
    uploads: /\b(upload|multer|cloudinary|multipart|formdata|file input|presigned)\b/i.test(content),
    validation: /\b(validate|validation|required|joi|zod|schema|sanitize|pydantic|bean validation)\b/i.test(content),
    mock: /\b(mock|mocked|fixture|fake data|dummy data|sample data|placeholder|lorem ipsum)\b/i.test(content),
    externalCalls: /\b(fetch|axios|requests|http\.|https?\.|stripe|paypal|razorpay|cloudinary|firebase|supabase|openai|groq)\b/i.test(content)
  };
}

function cleanReadmeMarkdown(markdown) {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s*#{1,6}\s*/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[`*_>{}|]/g, " ")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function extractProjectDescription(readme, files) {
  if (readme) {
    const cleaned = cleanReadmeMarkdown(readme.content);
    const paragraphs = cleaned.split(/\n\s*\n/).map((part) =>
      part.replace(/\n/g, " ").replace(/\b(Build|CI|License|npm|Version)\s*:\s*/gi, "").trim()
    ).filter((part) => part.length >= 35 && !/\[[\w .-]+\]\(/.test(part));
    if (paragraphs[0]) return paragraphs[0].slice(0, 900);
  }
  for (const file of files) {
    const match = file.content.match(/(?:description|about|purpose)\s*[:=]\s*["'`]([^"'`]{35,400})["'`]/i);
    if (match) return match[1].trim();
  }
  return "A software project whose purpose could not be established from the inspected repository evidence.";
}

function classifyRepositoryType(evidence) {
  const { code, data, documentation, infrastructure } = evidence.artifactCounts;
  if (data > 0 && code === 0) return "Data or dataset repository";
  if (code > 0 && data > code) return "Code and data repository";
  if (code >= 2 && evidence.routeFiles.length === 0 && evidence.frontendFiles.length === 0) {
    return "Source-code collection, library, CLI, or utility repository";
  }
  if (evidence.frontendFiles.length && evidence.routeFiles.length) return "Full-stack application";
  if (evidence.frontendFiles.length) return "Frontend or client application";
  if (evidence.routeFiles.length) return "Backend, API, or service repository";
  if (documentation > code && documentation > infrastructure) return "Documentation repository";
  if (infrastructure > code && infrastructure > documentation) return "Configuration or infrastructure repository";
  return "General software repository";
}

function extensionOf(path) {
  return path.split(".").pop()?.toLowerCase() || "";
}

function artifactKind(file) {
  const extension = extensionOf(file.path);
  if (["csv", "tsv", "parquet", "jsonl", "jpg", "jpeg", "png", "gif", "svg", "mp3", "mp4", "wav"].includes(extension) ||
      /(^|\/)(data|datasets?|fixtures?|examples?|samples?|assets?)\//i.test(file.path)) return "data";
  if (["md", "mdx", "txt", "rst"].includes(extension) || /readme|docs?/i.test(file.path)) return "documentation";
  if (["yaml", "yml", "toml", "xml", "ini", "conf", "dockerfile", "env"].includes(extension) ||
      /(^|\/)(config|configs|configuration|\.github|docker|deploy|k8s|terraform)\//i.test(file.path) ||
      /dockerfile|eslint|prettier|tsconfig|vite\.config|next\.config|tailwind\.config/i.test(file.path)) return "infrastructure";
  return "code";
}

function classifyFileRole(file) {
  const path = file.path.toLowerCase();
  const name = path.split("/").pop() || "";
  if (/^test|^tests|(^|\/)(test|tests|__tests__|spec)(\/|$)|\.(test|spec)\.[^.]+$|_test\.[^.]+$/i.test(path) ||
      /(^|\/)(fixtures?|mocks?|examples?|samples?)\//i.test(path)) return "test-or-fixture";
  if (/(^|\/)(docs?|documentation|readme)(\/|$)|readme|\.md$|\.rst$|\.txt$/i.test(path)) return "documentation";
  if (/\.(json|ya?ml|toml|xml|ini|conf|lock)$|(^|\/)(config|configs|\.github|docker|k8s|terraform)(\/|$)|dockerfile/i.test(path)) return "configuration";
  if (/\.(csv|tsv|parquet|jsonl|jpg|jpeg|png|gif|svg|mp3|mp4|wav)$|(^|\/)(data|datasets?|assets?|public)(\/|$)/i.test(path)) return "data";
  if (name === "package.json" || name === "requirements.txt" || name === "pyproject.toml" || name === "pom.xml" ||
      name === "build.gradle" || name === "cargo.toml" || name === "go.mod") return "dependency";
  return "application";
}

function extractProjectEvidence(files, tree) {
  const readme = files.find((file) => /readme/i.test(file.path));
  const headings = readme?.content.match(/^#{2,4}\s+(.+)$/gm)?.map((line) => line.replace(/^#+\s+/, "").replace(/[^\w &/-]/g, "").trim()) || [];
  const applicationFiles = files.filter((file) => {
    const role = classifyFileRole(file);
    return role === "application";
  });
  const testFiles = files.filter((file) => classifyFileRole(file) === "test-or-fixture");
  const routeFiles = applicationFiles.filter((file) =>
    (!/\.(md|txt|json|ya?ml|toml|csv)$/i.test(file.path)) &&
    (/route|controller|endpoint/i.test(file.path) || extractSourceSignals(file).endpoints.length)
  );
  const controllerFiles = applicationFiles.filter((file) => /controller/i.test(file.path));
  const modelFiles = applicationFiles.filter((file) => /model|schema|entity|migration|database|db/i.test(file.path));
  const frontendFiles = applicationFiles.filter((file) =>
    /\.(html|css|scss|sass|less|js|jsx|ts|tsx|vue|svelte)$/i.test(file.path) &&
    (/frontend|public|client|src|app|components|pages|views|ui|templates/i.test(file.path) ||
     /\.(html|vue|svelte)$/i.test(file.path))
  );
  const pageFiles = frontendFiles.filter((file) =>
    /(^|\/)(page|layout)\.(html|js|jsx|ts|tsx)$/i.test(file.path) ||
    /(^|\/)pages?\//i.test(file.path)
  );
  const features = [];
  const seen = new Set();
  const addFeature = (title, evidence, detail, status = "UNVERIFIED") => {
    const key = title.toLowerCase();
    if (!title || seen.has(key)) return;
    seen.add(key);
  features.push({ title, evidence: evidence.slice(0, 4), detail, status });
  };
  for (const route of routeFiles) {
    const base = route.path.split("/").pop().replace(/routes?/i, "").replace(/\.[^.]+$/, "");
    const title = base.replace(/[-_]/g, " ").trim();
    const signals = extractSourceSignals(route);
    const controller = controllerFiles.find((file) => file.path.toLowerCase().includes(title.replace(/\s+/g, "")));
    addFeature(
      title || "API route group",
      [route.path, controller?.path].filter(Boolean),
      signals.endpoints.length
        ? `Source exposes ${signals.endpoints.slice(0, 5).join(", ")}${signals.mock ? " and contains mock or fixture indicators." : "."}`
        : "Route file was inspected, but no literal HTTP endpoint declaration was verified.",
      signals.endpoints.length ? (signals.mock ? "PARTIALLY IMPLEMENTED" : "IMPLEMENTED") : "UNVERIFIED"
    );
  }
  for (const page of frontendFiles.filter((file) => /\.html$/i.test(file.path))) {
    const name = page.path.split("/").pop().replace(/\.html$/i, "").replace(/[-_]/g, " ");
    addFeature(name, [page.path], "Browser-facing page source was inspected.", "IMPLEMENTED");
  }
  for (const page of pageFiles) {
    const segments = page.path.split("/");
    const pageSegment = segments.length > 1 ? segments[segments.length - 2] : segments[0];
    const name = pageSegment.replace(/^\[|\]$/g, "").replace(/[-_]/g, " ").trim();
    addFeature(name || "Application page", [page.path], "Application page source was inspected.", "IMPLEMENTED");
  }
  for (const heading of headings.filter((heading) => /feature|roommate|market|complaint|event|lost|find|report/i.test(heading))) {
    addFeature(heading, [readme?.path].filter(Boolean), "README documentation only; matching implementation was not established by this candidate.", "PLANNED / DOCUMENTED ONLY");
  }
  const planned = headings.filter((heading) => /future|planned|roadmap|coming soon|todo/i.test(heading));
  const implementationEvidence = files.map((file) => ({ path: file.path, ...extractSourceSignals(file) }))
    .filter((item) => item.endpoints.length || item.functions.length || item.sql.length || item.auth || item.uploads || item.validation || item.externalCalls);
  const codeFiles = files.filter((file) => artifactKind(file) === "code" && /\.(c|cc|cpp|cxx|h|hpp|java|kt|py|pyi|js|jsx|ts|tsx|go|rs|rb|php|cs|fs|swift)$/i.test(file.path));
  const dataFiles = files.filter((file) => artifactKind(file) === "data");
  const codeByExtension = new Map();
  codeFiles.forEach((file) => {
    const extension = extensionOf(file.path);
    if (!codeByExtension.has(extension)) codeByExtension.set(extension, []);
    codeByExtension.get(extension).push(file);
  });
  if (codeFiles.length >= 2 && !features.some((feature) => /solution collection|code collection/i.test(feature.title))) {
    for (const [extension, group] of codeByExtension) {
      if (group.length < 2) continue;
      const label = { cpp: "C++", cc: "C++", cxx: "C++", py: "Python", java: "Java", js: "JavaScript", ts: "TypeScript", go: "Go", rs: "Rust" }[extension] || extension.toUpperCase();
      addFeature(
        `${label} solution collection`,
        group.slice(0, 6).map((file) => file.path),
        `Implemented ${label} source collection with ${group.length} inspected files. Representative functions and source paths are documented; individual problem correctness is not inferred.`,
        "IMPLEMENTED"
      );
    }
  }
  if (dataFiles.length) {
    const dataEvidence = dataFiles.slice(0, 8).map((file) => {
      const preview = file.content.split(/\r?\n/).slice(0, 2).join(" | ").slice(0, 260);
      return `${file.path}${preview ? ` (${preview})` : ""}`;
    });
    addFeature(
      "Repository data assets",
      dataFiles.slice(0, 8).map((file) => file.path),
      `The repository contains ${dataFiles.length} inspected data file(s). Representative headers or rows: ${dataEvidence.join("; ")}. These are existing data assets, not planned application features.`,
      "IMPLEMENTED"
    );
  }
  return {
    readmePurpose: extractProjectDescription(readme, files),
    projectDescription: extractProjectDescription(readme, files),
    features: features.slice(0, 18),
    planned: planned.slice(0, 8),
    routeFiles: routeFiles.map((file) => file.path),
    controllerFiles: controllerFiles.map((file) => file.path),
    modelFiles: modelFiles.map((file) => file.path),
    frontendFiles: frontendFiles.map((file) => file.path),
    pageFiles: pageFiles.map((file) => file.path),
    artifactCounts: {
      code: codeFiles.length,
      data: dataFiles.length,
      documentation: files.filter((file) => artifactKind(file) === "documentation").length,
      infrastructure: files.filter((file) => artifactKind(file) === "infrastructure").length
    },
    repositoryType: null,
    implementationEvidence,
    architecture: {
      frontend: frontendFiles.length > 0,
      backend: routeFiles.length > 0 || controllerFiles.length > 0,
      database: modelFiles.length > 0 || files.some((file) => /db|database/i.test(file.path) && /mysql|sql|database|pool/i.test(file.content))
    }
  };
}

function constrainAnalysisToEvidence(analysis, evidence, files) {
  const validPaths = new Set(files.map((file) => file.path));
  const implementationPaths = new Set(evidence.implementationEvidence.map((item) => item.path));
  const isDocumentation = (path) => DOCUMENTATION_EXTENSIONS.has(path.split(".").pop()?.toLowerCase()) ||
    /readme|docs?/i.test(path);

  return {
    ...analysis,
    features: analysis.features.map((feature) => {
      const evidencePaths = feature.evidence.filter((path) => validPaths.has(path));
      const implementation = feature.implementation.filter((item) => validPaths.has(item.path));
      const hasSourceEvidence = evidencePaths.some((path) => !isDocumentation(path)) ||
        implementation.some((item) => implementationPaths.has(item.path));
      let status = feature.status;
      if (!hasSourceEvidence && status === "IMPLEMENTED") {
        status = evidencePaths.length ? "PLANNED / DOCUMENTED ONLY" : "UNVERIFIED";
      } else if (!hasSourceEvidence && status === "PARTIALLY IMPLEMENTED") {
        status = evidencePaths.length ? "PLANNED / DOCUMENTED ONLY" : "UNVERIFIED";
      }
      return {
        ...feature,
        status,
        evidence: evidencePaths,
        implementation,
        workflow: hasSourceEvidence ? feature.workflow : []
      };
    })
  };
}

function buildDeterministicAnalysis(evidence, technologies, fileCount, skippedCount) {
  const signals = evidence.implementationEvidence;
  const notes = [
    `The report inspected ${signals.length} files with extractable implementation signals.`,
    evidence.architecture.frontend
      ? "Client-facing source was found and reviewed."
      : "No client-facing source was verified in the bounded selection.",
    evidence.architecture.backend
      ? `${evidence.routeFiles.length} route or endpoint-bearing files were identified.`
      : "No backend route/controller architecture was verified.",
    evidence.architecture.database
      ? "Database, model, schema, or persistence evidence was found."
      : "No database or persistence implementation was verified."
  ];
  const advanced = [];
  if (signals.some((item) => item.externalCalls)) advanced.push("External service or HTTP call syntax was detected in source; the specific provider behavior is limited to the referenced files.");
  if (signals.some((item) => item.auth)) advanced.push("Authentication or session-related code was detected; authorization guarantees require review of the complete request path.");
  if (signals.some((item) => item.uploads)) advanced.push("Upload or media-handling syntax was detected in source.");
  if (signals.some((item) => item.mock)) advanced.push("Mock, fixture, sample, or placeholder data indicators were detected; affected flows are not treated as fully live integrations.");
  const limitations = [
    `The report inspected ${fileCount - skippedCount} selected files and skipped or could not load ${skippedCount} repository files.`,
    "Pattern-based evidence extraction may miss framework-specific conventions that are not represented by recognizable source syntax."
  ];
  if (!evidence.architecture.database) limitations.push("No database implementation was verified, so persistence claims are not made.");
  return {
    problemStatement: evidence.projectDescription,
    objectives: [],
    architecture: `${evidence.repositoryType || "General software repository"}: ${notes.join(" ")}`,
    communication: evidence.architecture.frontend && evidence.architecture.backend
      ? "Client and server boundaries are represented by the inspected frontend and route-bearing source files; exact request/response wiring is documented only where calls or endpoints were extracted."
      : "Component communication could not be fully established from the inspected source.",
    features: [],
    workflows: [],
    advancedFeatures: advanced,
    technicalAnalysis: notes,
    limitations,
    futureScope: skippedCount
      ? ["Review the skipped or unavailable source files before making completeness claims."]
      : [],
    conclusion: `The repository documentation is grounded in ${technologies.confirmed.length + technologies.inferred.length} detected technology signals and source evidence rather than filenames alone.`
  };
}

function reportPage(doc, title, subtitle) {
  doc.addPage();
  sectionTitle(doc, title, subtitle);
}

async function generatePdfReport(data) {
  const { repository, tree, files } = data;
  const url = safeText(repository.url, `https://github.com/${repository.fullName}`);
  const languages = collectLanguages(tree);
  const technologies = detectTechnologies(files, tree);
  const evidence = extractProjectEvidence(files, tree);
  evidence.repositoryType = classifyRepositoryType(evidence);
  const reportSelection = data.reportSelection || {
    inspected: files.map((file) => file.path),
    skipped: tree.filter((item) => item.type === "blob" && !files.some((file) => file.path === item.path)).map((item) => item.path),
    candidateCount: files.length,
    failed: []
  };
  const deterministicAnalysis = buildDeterministicAnalysis(
    evidence,
    technologies,
    tree.filter((item) => item.type === "blob").length,
    reportSelection.skipped.length
  );
  let groqAnalysis = null;
  if (process.env.GROQ_API_KEY) {
    try {
      groqAnalysis = constrainAnalysisToEvidence(
        await analyzePdfEvidence({ repository, technologies, evidence, files }),
        evidence,
        files
      );
      groqAnalysis = {
        ...deterministicAnalysis,
        ...groqAnalysis,
        advancedFeatures: groqAnalysis.advancedFeatures.length ? groqAnalysis.advancedFeatures : deterministicAnalysis.advancedFeatures,
        technicalAnalysis: groqAnalysis.technicalAnalysis.length ? groqAnalysis.technicalAnalysis : deterministicAnalysis.technicalAnalysis,
        limitations: [...new Set([...deterministicAnalysis.limitations, ...groqAnalysis.limitations])],
        futureScope: [...new Set([...deterministicAnalysis.futureScope, ...groqAnalysis.futureScope])]
      };
    } catch (error) {
      console.warn("Groq PDF analysis unavailable; using source-backed fallback:", {
        code: error.code || "UNKNOWN",
        message: error.message,
        providerMessage: error.providerMessage || null
      });
    }
  }
  if (!groqAnalysis) groqAnalysis = deterministicAnalysis;
  const analysisMode = groqAnalysis
    ? process.env.GROQ_API_KEY && groqAnalysis !== deterministicAnalysis
      ? "Groq-assisted analysis constrained to supplied source evidence."
      : "Source-backed deterministic analysis; no AI-generated explanations were used."
    : "Source-backed fallback: Groq analysis was unavailable, so no AI-generated explanations were used.";
  const folders = [...new Set(tree.filter((item) => item.type === "tree").map((item) => item.path))];
  const fileCount = tree.filter((item) => item.type === "blob").length;
  const topLevel = [...new Set(tree.map((item) => item.path.split("/")[0]))].sort();
  const importantFiles = files.map((file) => file.path);
  const generationDate = formatDate(new Date().toISOString());
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: 52, right: 52, bottom: 72, left: 52 },
    bufferPages: true,
    info: { Title: `${repository.name} repository report`, Author: "LensRepo" }
  });
  const chunks = [];
  doc.on("data", (chunk) => chunks.push(chunk));
  doc.on("pageAdded", () => drawPageBackground(doc));

  drawPageBackground(doc);
  doc.fillColor(COLORS.cyan).fontSize(14).font("Helvetica-Bold").text("LENSREPO", 58, 68);
  doc.fillColor("#ffffff").fontSize(38).font("Helvetica-Bold").text("Repository report", 58, 190, { width: 410 });
  doc.fillColor(COLORS.cyan).fontSize(20).text(safeText(repository.name), 58, 300, { width: 470 });
  doc.fillColor("#dbe7f4").fontSize(11).font("Helvetica").text(url, 58, 350, { width: 470, link: url });
  doc.fillColor("#9fb3ca").fontSize(10).text(`Generated ${generationDate}`, 58, 390);
  doc.fillColor("#9fb3ca").fontSize(9).text("Source-backed facts from the analyzed GitHub repository. Optional Groq explanations are evidence-constrained.", 58, 710, { width: 470 });

  reportPage(doc, "Project overview", "A source-backed software project documentation report.");
  keyValue(doc, "Repository", repository.fullName || repository.name, 145);
  keyValue(doc, "Owner", repository.owner, 170);
  keyValue(doc, "GitHub URL", url, 195);
  keyValue(doc, "Default branch", repository.defaultBranch, 220);
  keyValue(doc, "Description", repository.description || evidence.projectDescription, 245);
  keyValue(doc, "Repository form", evidence.repositoryType, 270);
  keyValue(doc, "Stars", Number.isFinite(repository.stars) ? repository.stars.toLocaleString() : "Not available", 295);
  keyValue(doc, "Forks", Number.isFinite(repository.forks) ? repository.forks.toLocaleString() : "Not available", 320);
  keyValue(doc, "Last updated", formatDate(repository.updatedAt), 345);
  keyValue(doc, "Report generated", generationDate, 370);
  doc.moveDown(5);
  doc.fillColor(COLORS.soft).rect(52, 390, 490, 65).fill();
  doc.fillColor(COLORS.ink).fontSize(10).font("Helvetica-Bold").text("Source note", 68, 408);
  doc.font("Helvetica").fontSize(9).text("The fields above are repository metadata. No inferred product claims are included.", 68, 426, { width: 450 });
  doc.moveDown(2);
  doc.font("Helvetica-Bold").fontSize(12).fillColor(COLORS.ink).text("Project purpose and objectives");
  doc.moveDown(0.35);
  doc.font("Helvetica").fontSize(10).text(evidence.readmePurpose, { width: 490 });
  if (groqAnalysis?.problemStatement) {
    doc.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text("Problem statement");
    doc.font("Helvetica").fontSize(10).text(groqAnalysis.problemStatement, { width: 490 });
  }
  if (groqAnalysis?.objectives.length) {
    doc.moveDown(0.4).font("Helvetica-Bold").fontSize(11).text("Objectives");
    addList(doc, groqAnalysis.objectives, { max: 6 });
  }
  doc.moveDown(0.6);
  doc.font("Helvetica-Bold").fontSize(11).text("Evidence");
  doc.font("Helvetica").fontSize(9).fillColor(COLORS.muted).text("Purpose is summarized from the inspected README and is constrained to repository evidence.");
  doc.moveDown(0.35).text(analysisMode);

  reportPage(doc, "Technology stack and architecture", "Dependencies, source evidence, and supported architectural observations.");
  doc.fillColor(COLORS.ink).fontSize(12).font("Helvetica-Bold").text("Languages");
  doc.moveDown(0.4);
  languages.length ? addList(doc, languages.map(([name, count]) => `${name} (${count} files)`), { max: 18 }) : doc.font("Helvetica").fontSize(10).text("No recognized language extensions were found.");
  doc.moveDown(1);
  doc.font("Helvetica-Bold").fontSize(12).text("Frameworks and technologies");
  doc.moveDown(0.4);
  if (technologies.confirmed.length) {
    addList(doc, technologies.confirmed.map((item) => `${item.name} — confirmed by ${item.source}`), { max: 18 });
  } else {
    doc.font("Helvetica").fontSize(10).text("No confirmed technologies were detected.");
  }
  if (technologies.inferred.length) {
    doc.moveDown(0.7).font("Helvetica-Bold").fontSize(11).text("Inferred from repository configuration");
    doc.moveDown(0.3);
    addList(doc, technologies.inferred.map((item) => `${item.name} — inferred from ${item.source}`), { max: 12 });
  }
  doc.moveDown(0.7);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(COLORS.ink).text("Architecture overview");
  doc.moveDown(0.3);
  const layers = [
    evidence.architecture.frontend ? "Frontend: browser-facing HTML/JavaScript files were inspected." : "Frontend: not verified in the bounded source set.",
    evidence.architecture.backend ? "Backend: route/controller files were inspected." : "Backend: not verified in the bounded source set.",
    evidence.architecture.database ? "Database: database/model evidence was found in inspected files." : "Database: no implementation evidence was found in inspected files."
  ];
  addList(doc, layers);
  if (groqAnalysis?.architecture) {
    doc.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text("Evidence-based architecture analysis");
    doc.font("Helvetica").fontSize(9).text(groqAnalysis.architecture, { width: 490 });
  }
  if (groqAnalysis?.communication) {
    doc.moveDown(0.35).font("Helvetica-Bold").fontSize(11).text("Component communication");
    doc.font("Helvetica").fontSize(9).text(groqAnalysis.communication, { width: 490 });
  }

  reportPage(doc, "Repository structure and technical details", "Relevant directories, entry points, dependencies, and configuration.");
  doc.font("Helvetica-Bold").fontSize(12).fillColor(COLORS.ink).text("Top-level entries");
  doc.moveDown(0.4);
  addList(doc, topLevel, { max: 30 });
  doc.moveDown(0.7);
  doc.font("Helvetica-Bold").fontSize(12).text("Important directories");
  doc.moveDown(0.4);
  folders.length ? addList(doc, folders, { max: 28 }) : doc.font("Helvetica").fontSize(10).text("No folders were returned by GitHub.");
  doc.moveDown(0.6);
  doc.font("Helvetica-Bold").fontSize(11).text("Application structure");
  addList(doc, [
    `Frontend evidence: ${evidence.frontendFiles.slice(0, 5).join(", ") || "not verified"}`,
    `Backend routes: ${evidence.routeFiles.slice(0, 5).join(", ") || "not verified"}`,
    `Controllers: ${evidence.controllerFiles.slice(0, 5).join(", ") || "not verified"}`,
    `Models/database files: ${evidence.modelFiles.slice(0, 5).join(", ") || "not verified"}`,
    `Artifact types: ${evidence.artifactCounts.code} code, ${evidence.artifactCounts.data} data, ${evidence.artifactCounts.documentation} documentation, ${evidence.artifactCounts.infrastructure} infrastructure files inspected.`
  ]);
  doc.moveDown(0.5);
  doc.font("Helvetica-Bold").fontSize(11).text("Inspection coverage");
  addList(doc, [
    `${reportSelection.inspected.length} source/config files inspected from ${fileCount} repository files.`,
    `${reportSelection.skipped.length} files were outside the bounded report selection or unavailable.`,
    reportSelection.failed.length
      ? `Unavailable files: ${reportSelection.failed.slice(0, 4).join(", ")}${reportSelection.failed.length > 4 ? ", ..." : ""}`
      : "No selected files failed to load."
  ]);
  doc.moveDown(0.5);
  doc.font("Helvetica-Bold").fontSize(11).text("Statistics");
  addList(doc, [`${fileCount} total files, ${folders.length} folders, ${tree.length} repository entries.`, `${files.length} important files inspected; source scan is bounded.`]);

  reportPage(doc, "Major project features", "Implemented capabilities identified from README, routes, controllers, models, pages, and scripts.");
  const reportFeatures = groqAnalysis?.features.length
    ? groqAnalysis.features.map((feature) => ({
      title: feature.name,
      planned: feature.status === "PLANNED / DOCUMENTED ONLY",
      status: feature.status,
      detail: `${feature.purpose} ${feature.behavior}`,
      evidence: feature.evidence
    }))
    : evidence.features.map((feature) => ({
      ...feature,
      status: feature.status || "UNVERIFIED"
    }));
  const implementationForFeature = (feature) => evidence.implementationEvidence.filter((item) =>
    feature.evidence.some((path) => path === item.path)
  );
  if (reportFeatures.length) {
    tableHeader(doc, [{ label: "Feature", width: 150 }, { label: "Status", width: 75 }, { label: "Evidence and purpose", width: 265 }]);
    reportFeatures.slice(0, 14).forEach((feature, index) => {
      tableRow(doc, [feature.title, feature.status, `${feature.detail} Evidence: ${feature.evidence.join(", ") || "not verified"}`], [150, 75, 265], index % 2 === 1);
    });
  } else {
    doc.font("Helvetica").fontSize(10).text("No feature could be verified from the bounded source inspection.");
  }
  if (evidence.planned.length) {
    doc.moveDown(0.7).font("Helvetica-Bold").fontSize(11).text("Documented future scope");
    addList(doc, evidence.planned);
  }

  reportPage(doc, "Feature implementation details", "Source paths and implementation boundaries for the identified capabilities.");
  if (groqAnalysis?.features.some((feature) => feature.implementation.length)) {
    groqAnalysis.features.slice(0, 8).forEach((feature, index) => {
      doc.fillColor(COLORS.cyan).font("Helvetica-Bold").fontSize(11).text(`${index + 1}. ${feature.name} — ${feature.status}`);
      doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9).text(`${feature.purpose} ${feature.behavior}`, { width: 490 });
      if (feature.implementation.length) {
        feature.implementation.forEach((item) => {
          doc.moveDown(0.2);
          doc.fillColor(COLORS.navy).font("Helvetica-Bold").fontSize(8.5).text(`${shortPath(item.path, 62)} :: ${item.symbol}`, { width: 490 });
          doc.fillColor(COLORS.ink).font("Helvetica").fontSize(8.5).text(item.details, { width: 490 });
        });
      } else {
        doc.fillColor(COLORS.muted).font("Helvetica-Oblique").fontSize(8.5).text("No implementation symbol was verified in the supplied source evidence.");
      }
      doc.moveDown(0.55);
    });
  } else if (reportFeatures.length) {
    reportFeatures.slice(0, 8).forEach((feature, index) => {
      const sourceEvidence = implementationForFeature(feature);
      doc.fillColor(COLORS.cyan).font("Helvetica-Bold").fontSize(11)
        .text(`${index + 1}. ${feature.title} — ${feature.status}`);
      doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9)
        .text(feature.detail, { width: 490 });
      if (sourceEvidence.length) {
        sourceEvidence.slice(0, 3).forEach((item) => {
          const details = [
            item.endpoints.length ? `Endpoints: ${item.endpoints.join(", ")}` : "",
            item.functions.length ? `Functions: ${item.functions.join(", ")}` : "",
            item.sql.length ? `SQL: ${item.sql.join(" | ")}` : "",
            item.auth ? "Authentication-related code detected." : "",
            item.uploads ? "Upload-related code detected." : "",
            item.validation ? "Validation-related code detected." : ""
          ].filter(Boolean);
          doc.moveDown(0.2).fillColor(COLORS.muted).fontSize(8.5)
            .text(`${shortPath(item.path, 72)}${details.length ? ` — ${details.join(" ")}` : " — no specific implementation symbol was extracted."}`, { width: 490 });
        });
      } else {
        doc.moveDown(0.2).fillColor(COLORS.muted).font("Helvetica-Oblique").fontSize(8.5)
          .text("No endpoint, function, SQL, authentication, upload, or validation evidence was extracted for this feature.", { width: 490 });
      }
      doc.moveDown(0.55);
    });
  } else {
    doc.font("Helvetica").fontSize(10).text("No recognized important files were found.");
  }

  reportPage(doc, "Feature workflows", "Evidence-based flows across frontend, backend, and persistence boundaries.");
  reportFeatures.slice(0, 8).forEach((feature, index) => {
    doc.font("Helvetica-Bold").fontSize(10).fillColor(COLORS.ink).text(`${index + 1}. ${feature.title}`);
    const analyzed = groqAnalysis?.features.find((item) => item.name.toLowerCase() === feature.title.toLowerCase());
    if (analyzed?.workflow.length) {
      addList(doc, analyzed.workflow.map((step, stepIndex) => `${stepIndex + 1}. ${step}`), { max: 8 });
    } else {
      const sourceEvidence = implementationForFeature(feature);
      const steps = sourceEvidence.flatMap((item) => [
        ...item.endpoints.map((endpoint) => `The inspected source declares endpoint ${endpoint} in ${item.path}.`),
        ...item.functions.slice(0, 3).map((name) => `The inspected source defines or assigns function ${name} in ${item.path}.`),
        ...item.sql.slice(0, 2).map((statement) => `The inspected source contains database statement ${statement} in ${item.path}.`)
      ]);
      if (steps.length) {
        addList(doc, steps.slice(0, 8));
      } else {
        doc.font("Helvetica").fontSize(9).text("No step-by-step workflow was verified from the inspected source for this feature.");
      }
    }
    doc.moveDown(0.35);
  });
  if (groqAnalysis?.workflows.length) {
    doc.moveDown(0.4).font("Helvetica-Bold").fontSize(11).text("Analyzed workflow notes");
    addList(doc, groqAnalysis.workflows, { max: 8 });
  }
  doc.moveDown(0.5);
  doc.font("Helvetica-Bold").fontSize(11).text("Language distribution");
  languages.length ? addList(doc, languages.map(([name, count]) => `${name}: ${count} files (${Math.round((count / Math.max(fileCount, 1)) * 100)}% of recognized files)`), { max: 12 }) : doc.font("Helvetica").fontSize(10).text("Not available.");

  reportPage(doc, "Advanced features and integrations", "Additional capabilities verified or marked uncertain from the bounded source evidence.");
  if (groqAnalysis?.advancedFeatures.length) addList(doc, groqAnalysis.advancedFeatures, { max: 10 });
  else addList(doc, ["No additional advanced feature was verified by the deterministic source scan."]);

  reportPage(doc, "Technical analysis", "Facts are separated from analytical observations and uncertainty.");
  if (groqAnalysis?.technicalAnalysis.length) addList(doc, groqAnalysis.technicalAnalysis, { max: 10 });
  else addList(doc, ["Technical analysis is limited to the verified files and repository metadata listed in this report."]);
  addList(doc, [
    `Verified source files inspected: ${files.length}.`,
    `Verified route/controller/model counts: ${evidence.routeFiles.length}/${evidence.controllerFiles.length}/${evidence.modelFiles.length}.`
  ]);

  reportPage(doc, "Limitations and future scope", "Unverified or documented-only capabilities are not presented as implemented.");
  addList(doc, groqAnalysis?.limitations.length
    ? groqAnalysis.limitations
    : ["The report uses a bounded source selection and may not verify every repository feature."]);
  if (groqAnalysis?.futureScope.length) {
    doc.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text("Future scope");
    addList(doc, groqAnalysis.futureScope, { max: 10 });
  } else if (evidence.planned.length) {
    doc.moveDown(0.5).font("Helvetica-Bold").fontSize(11).text("Documented future scope");
    addList(doc, evidence.planned, { max: 10 });
  }

  reportPage(doc, "Conclusion and project summary", "Source-backed project understanding.");
  addList(doc, [
    `Fact: GitHub returned ${fileCount} files and ${folders.length} folders in the analyzed tree.`,
    `Fact: The default branch is ${safeText(repository.defaultBranch)}.`,
    `Fact: ${evidence.features.length} feature candidates were identified from inspected source and documentation.`,
    `Observation: ${evidence.routeFiles.length} route files, ${evidence.controllerFiles.length} controllers, and ${evidence.modelFiles.length} models were inspected.`,
    "Observation: Technology labels and feature descriptions are source-backed; Groq explanations are constrained to the supplied evidence.",
    ...(groqAnalysis?.limitations.length ? [`Limitations: ${groqAnalysis.limitations.join(" ")}`] : ["Limitation: The report uses a bounded source selection and may not verify every repository feature."]),
    ...(groqAnalysis?.futureScope.length ? [`Future scope: ${groqAnalysis.futureScope.join(" ")}`] : []),
    groqAnalysis?.conclusion || "The report summarizes the repository using real metadata, tree data, and bounded source inspection."
  ], { max: 12 });

  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    writeFooter(doc, url, index + 1);
  }
  prependPageBackgrounds(doc);
  doc.end();
  return new Promise((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
}

module.exports = {
  generatePdfReport,
  cleanReadmeMarkdown,
  classifyFileRole,
  extractSourceSignals,
  extractProjectEvidence,
  classifyRepositoryType
};
