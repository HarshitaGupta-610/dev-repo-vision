const PDFDocument = require("pdfkit");
const { analyzePdfEvidence } = require("./groq.service");
const evidenceApi = require("./report-evidence.service");
const { computeHealth } = require("./insights.service");

const {
  cleanReadmeMarkdown,
  classifyFileRole,
  extractSourceSignals,
  extractProjectEvidence,
  classifyRepositoryType,
  detectTechnologies,
  constrainAnalysisToEvidence,
  buildDeterministicAnalysis,
  safeText,
} = evidenceApi;

const COLORS = {
  navy: "#0b1220",
  cyan: "#27d3e8",
  ink: "#e8f4ff",
  muted: "#b6cbe0",
  line: "#41627e",
  soft: "#153451",
  head: "#163d5d",
};
const STATUS_COLORS = {
  IMPLEMENTED: "#5eead4",
  "PARTIALLY IMPLEMENTED": "#fbbf24",
  "PLANNED / DOCUMENTED ONLY": "#93c5fd",
  UNVERIFIED: "#cbd5e1",
};
const LEFT = 52;
const WIDTH = 490;
const FOOTER_RESERVE = 30;

const LANGUAGE_EXTENSIONS = {
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  py: "Python",
  java: "Java",
  kt: "Kotlin",
  go: "Go",
  rs: "Rust",
  rb: "Ruby",
  php: "PHP",
  c: "C",
  cpp: "C++",
  cc: "C++",
  h: "C/C++",
  hpp: "C++",
  cs: "C#",
  swift: "Swift",
  scala: "Scala",
  dart: "Dart",
  sh: "Shell",
  css: "CSS",
  scss: "SCSS",
  html: "HTML",
  vue: "Vue",
  svelte: "Svelte",
  sql: "SQL",
};

/** PDFKit's built-in fonts only cover Latin-1/WinAnsi; map common punctuation and drop what cannot be drawn. */
function pdfSafe(value) {
  return String(value ?? "")
    .replace(/[\u2018\u2019\u201A]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u2192\u21D2]/g, "->")
    .replace(/[\u2190]/g, "<-")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/[\u2022\u25CF\u25AA]/g, "*")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[\uD800-\uDFFF]/g, "")
    .replace(/[^\n\t\u0020-\u007E\u00A1-\u00FF]/g, "?")
    .replace(/\?{3,}/g, "?");
}

function shortPath(path, max = 92) {
  const text = pdfSafe(path);
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

function formatDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function collectLanguages(tree) {
  const counts = new Map();
  for (const item of tree) {
    if (item.type !== "blob") continue;
    const language = LANGUAGE_EXTENSIONS[item.path.split(".").pop().toLowerCase()];
    if (language) counts.set(language, (counts.get(language) || 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1]);
}

/* ------------------------------------------------------------------------------------------- drawing helpers */

const bottomLimit = (doc) => doc.page.height - doc.page.margins.bottom - FOOTER_RESERVE;

function ensureSpace(doc, height) {
  if (doc.y + height > bottomLimit(doc)) doc.addPage();
}

function drawPageBackground(doc) {
  doc.save();
  doc.rect(0, 0, doc.page.width, doc.page.height).fill(COLORS.navy);
  doc.restore();
}

function sectionTitle(doc, title, subtitle) {
  doc.rect(LEFT, 48, WIDTH, 28).fill(COLORS.navy);
  doc
    .fillColor(COLORS.cyan)
    .fontSize(9)
    .font("Helvetica-Bold")
    .text("LENSREPO REPORT", 64, 58, { width: 140, height: 12, lineBreak: false });
  doc.fillColor(COLORS.cyan).rect(LEFT, 88, WIDTH, 3).fill();
  doc
    .fillColor(COLORS.ink)
    .fontSize(22)
    .font("Helvetica-Bold")
    .text(pdfSafe(title), LEFT, 108, { width: WIDTH });
  let y = doc.y + 4;
  if (subtitle) {
    doc
      .fillColor(COLORS.muted)
      .fontSize(10)
      .font("Helvetica")
      .text(pdfSafe(subtitle), LEFT, y, { width: WIDTH });
    y = doc.y + 4;
  }
  doc.x = LEFT;
  doc.y = y + 14;
}

function continuationHeader(doc, title) {
  doc
    .fillColor(COLORS.cyan)
    .fontSize(8)
    .font("Helvetica-Bold")
    .text(`LENSREPO REPORT  |  ${pdfSafe(title).toUpperCase()} (CONTINUED)`, LEFT, 40, {
      width: WIDTH,
      lineBreak: false,
    });
  doc.fillColor(COLORS.cyan).rect(LEFT, 54, WIDTH, 1.5).fill();
  doc.x = LEFT;
  doc.y = 72;
}

function heading(doc, text, size = 12) {
  ensureSpace(doc, size + 30);
  doc.moveDown(0.5);
  doc
    .fillColor(COLORS.ink)
    .font("Helvetica-Bold")
    .fontSize(size)
    .text(pdfSafe(text), LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.3);
}

function paragraph(doc, text, { size = 10, color = COLORS.ink, italic = false } = {}) {
  const safe = pdfSafe(text);
  doc.font(italic ? "Helvetica-Oblique" : "Helvetica").fontSize(size);
  ensureSpace(doc, Math.min(doc.heightOfString(safe, { width: WIDTH }), 120) + 4);
  doc.fillColor(color).text(safe, LEFT, doc.y, { width: WIDTH, lineGap: 2 });
  doc.moveDown(0.3);
}

function bullets(doc, items, { max = items.length, size = 10 } = {}) {
  doc.font("Helvetica").fontSize(size);
  for (const item of items.slice(0, max)) {
    const text = pdfSafe(item);
    doc.font("Helvetica").fontSize(size);
    const height = doc.heightOfString(text, { width: WIDTH - 14, lineGap: 2 });
    ensureSpace(doc, Math.min(height, 60) + 4);
    const y = doc.y;
    doc.fillColor(COLORS.cyan).text("*", LEFT, y, { width: 10, lineBreak: false });
    doc.fillColor(COLORS.ink).text(text, LEFT + 14, y, { width: WIDTH - 14, lineGap: 2 });
    doc.moveDown(0.15);
  }
  doc.x = LEFT;
}

function keyValue(doc, label, value) {
  const text = pdfSafe(safeText(value == null ? "" : String(value), "Not available"));
  doc.font("Helvetica").fontSize(10);
  const height = Math.max(doc.heightOfString(text, { width: 360 }), 12);
  ensureSpace(doc, height + 6);
  const y = doc.y;
  doc
    .fillColor(COLORS.muted)
    .fontSize(9)
    .font("Helvetica-Bold")
    .text(label, LEFT, y, { width: 125, lineBreak: false });
  doc.fillColor(COLORS.ink).fontSize(10).font("Helvetica").text(text, 180, y, { width: 360 });
  doc.x = LEFT;
  doc.y = y + height + 7;
}

function tableHeader(doc, columns) {
  const y = doc.y;
  doc.fillColor(COLORS.head).rect(LEFT, y, WIDTH, 22).fill();
  let x = LEFT + 10;
  for (const column of columns) {
    doc
      .fillColor("#ffffff")
      .font("Helvetica-Bold")
      .fontSize(8)
      .text(column.label, x, y + 7, { width: column.width - 10, height: 10, lineBreak: false });
    x += column.width;
  }
  doc.x = LEFT;
  doc.y = y + 28;
}

function tableRow(doc, columns, values, alternate, statusColumn = -1) {
  const measure = () =>
    Math.max(
      ...values.map((value, index) => {
        doc.font(index === 0 ? "Helvetica-Bold" : "Helvetica").fontSize(8.5);
        return doc.heightOfString(pdfSafe(value), { width: columns[index].width - 14 }) + 12;
      }),
      22,
    );
  let height = Math.min(measure(), bottomLimit(doc) - 120);
  if (doc.y + height > bottomLimit(doc)) {
    doc.addPage();
    tableHeader(doc, columns);
    height = Math.min(measure(), bottomLimit(doc) - doc.y);
  }
  const y = doc.y;
  if (alternate)
    doc
      .fillColor(COLORS.soft)
      .rect(LEFT, y - 3, WIDTH, height)
      .fill();
  let x = LEFT + 10;
  values.forEach((value, index) => {
    doc
      .fillColor(index === statusColumn ? STATUS_COLORS[value] || COLORS.ink : COLORS.ink)
      .font(index === 0 || index === statusColumn ? "Helvetica-Bold" : "Helvetica")
      .fontSize(8.5)
      .text(pdfSafe(value), x, y + 3, { width: columns[index].width - 14, height: height - 6 });
    x += columns[index].width;
  });
  doc.x = LEFT;
  doc.y = y + height;
}

function writeFooters(doc, url) {
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const saved = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // allow drawing inside the bottom margin without triggering a new page
    const y = doc.page.height - 40;
    doc.save();
    doc
      .strokeColor(COLORS.line)
      .lineWidth(0.5)
      .moveTo(LEFT, y - 8)
      .lineTo(LEFT + WIDTH, y - 8)
      .stroke();
    doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8);
    doc.text("LensRepo", LEFT, y, { width: 58, height: 10, lineBreak: false });
    doc.text(shortPath(url, 72), LEFT + 68, y, {
      width: 340,
      height: 10,
      lineBreak: false,
      link: url,
    });
    doc.text(`Page ${index + 1} of ${range.count}`, LEFT + WIDTH - 80, y, {
      width: 80,
      height: 10,
      align: "right",
      lineBreak: false,
    });
    doc.restore();
    doc.page.margins.bottom = saved;
  }
}

function codeBlock(doc, lines) {
  const text = lines.map((line) => pdfSafe(line)).join("\n");
  doc.font("Courier").fontSize(8.5);
  const height = doc.heightOfString(text, { width: WIDTH - 20 }) + 14;
  ensureSpace(doc, height + 6);
  const y = doc.y;
  doc.fillColor(COLORS.soft).rect(LEFT, y, WIDTH, height).fill();
  doc.fillColor(COLORS.cyan).rect(LEFT, y, 3, height).fill();
  doc
    .fillColor(COLORS.ink)
    .font("Courier")
    .fontSize(8.5)
    .text(text, LEFT + 12, y + 7, { width: WIDTH - 20 });
  doc.x = LEFT;
  doc.y = y + height + 8;
}

function languageBars(doc, languages, max) {
  const total = languages.reduce((sum, [, count]) => sum + count, 0) || 1;
  for (const [name, count] of languages.slice(0, max)) {
    ensureSpace(doc, 18);
    const y = doc.y;
    const share = count / total;
    doc
      .fillColor(COLORS.ink)
      .font("Helvetica")
      .fontSize(9)
      .text(pdfSafe(name), LEFT, y, { width: 110, lineBreak: false });
    doc
      .fillColor(COLORS.soft)
      .rect(LEFT + 120, y + 1, 270, 9)
      .fill();
    doc
      .fillColor(COLORS.cyan)
      .rect(LEFT + 120, y + 1, Math.max(2, 270 * share), 9)
      .fill();
    doc
      .fillColor(COLORS.muted)
      .fontSize(8.5)
      .text(`${Math.round(share * 100)}%  (${count} files)`, LEFT + 400, y + 1, {
        width: 90,
        lineBreak: false,
      });
    doc.x = LEFT;
    doc.y = y + 17;
  }
}

function firstSentence(text, max = 150) {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  const sentence = clean.match(/^(.+?[.!?])(\s|$)/)?.[1] || clean;
  return sentence.length > max ? `${sentence.slice(0, max - 3)}...` : sentence;
}

/* ------------------------------------------------------------------------------------------- report */

function mergeAnalysis(deterministic, ai) {
  return {
    ...deterministic,
    ...ai,
    problemStatement: ai.problemStatement || deterministic.problemStatement,
    objectives: ai.objectives.length ? ai.objectives : deterministic.objectives,
    advancedFeatures: ai.advancedFeatures.length
      ? ai.advancedFeatures
      : deterministic.advancedFeatures,
    technicalAnalysis: ai.technicalAnalysis.length
      ? ai.technicalAnalysis
      : deterministic.technicalAnalysis,
    limitations: [...new Set([...deterministic.limitations, ...ai.limitations])],
    futureScope: [...new Set([...deterministic.futureScope, ...ai.futureScope])],
  };
}

async function generatePdfReport(data) {
  const { repository, tree, files } = data;
  const url = safeText(repository.url, `https://github.com/${repository.fullName}`);
  const languages = data.stats?.languages?.length
    ? data.stats.languages
        .filter(
          (entry) =>
            !["JSON", "YAML", "TOML", "XML", "Markdown"].includes(entry.name) ||
            data.stats.languages.length <= 3,
        )
        .map((entry) => [entry.name, entry.count])
    : collectLanguages(tree);
  const technologies = detectTechnologies(files, tree);
  const evidence = extractProjectEvidence(files, tree);
  evidence.repositoryType = classifyRepositoryType(evidence);
  const fileCount = tree.filter((item) => item.type === "blob").length;
  const reportSelection = data.reportSelection || {
    inspected: files.map((file) => file.path),
    skipped: tree
      .filter((item) => item.type === "blob" && !files.some((file) => file.path === item.path))
      .map((item) => item.path),
    candidateCount: files.length,
    failed: [],
  };
  const deterministicAnalysis = buildDeterministicAnalysis(
    evidence,
    technologies,
    fileCount,
    reportSelection.skipped.length,
  );

  let analysis = deterministicAnalysis;
  let analysisMode =
    "Source-backed deterministic analysis; no AI-generated explanations were used.";
  if (process.env.GROQ_API_KEY) {
    try {
      const ai = await analyzePdfEvidence({ repository, technologies, evidence, files });
      if (ai) {
        analysis = mergeAnalysis(
          deterministicAnalysis,
          constrainAnalysisToEvidence(ai, evidence, files),
        );
        analysisMode = "Groq-assisted analysis constrained to supplied source evidence.";
      }
    } catch (error) {
      analysisMode =
        "Groq analysis was unavailable for this report, so only source-backed deterministic analysis is shown.";
      console.warn("Groq PDF analysis unavailable; using source-backed fallback:", {
        code: error.code || "UNKNOWN",
        message: error.message,
      });
    }
  }

  const folders = [
    ...new Set(tree.filter((item) => item.type === "tree").map((item) => item.path)),
  ];
  const topLevelCounts = new Map();
  for (const item of tree) {
    if (item.type !== "blob") continue;
    const [first, ...rest] = item.path.split("/");
    const entry = topLevelCounts.get(first) || { files: 0, dir: rest.length > 0 };
    entry.files += 1;
    topLevelCounts.set(first, entry);
  }
  const topLevel = [...topLevelCounts.entries()].sort(
    (a, b) =>
      Number(b[1].dir) - Number(a[1].dir) || b[1].files - a[1].files || a[0].localeCompare(b[0]),
  );
  const generationDate = formatDate(new Date().toISOString());

  const aiFeatures = analysis.features || [];
  const aiMapped = aiFeatures.map((feature) => ({
    title: feature.name,
    status: feature.status,
    detail: `${feature.purpose} ${feature.behavior}`.trim(),
    evidence: feature.evidence,
  }));
  const aiTitles = new Set(aiMapped.map((feature) => feature.title.toLowerCase()));
  // Source-derived features always remain: model output can add to them but never erase them.
  const reportFeatures = [
    ...aiMapped,
    ...evidence.features
      .filter((feature) => !aiTitles.has(feature.title.toLowerCase()))
      .map((feature) => ({ ...feature, status: feature.status || "UNVERIFIED" })),
  ].slice(0, 16);
  const implementationFor = (feature) =>
    evidence.implementationEvidence.filter((item) => feature.evidence.includes(item.path));

  const workflowItems = [];
  aiFeatures
    .slice(0, 8)
    .forEach(
      (feature) => feature.workflow.length && workflowItems.push([feature.name, feature.workflow]),
    );
  if (!workflowItems.length) {
    reportFeatures.slice(0, 8).forEach((feature) => {
      const steps = implementationFor(feature).flatMap((item) => [
        ...item.endpoints
          .filter((endpoint) => !endpoint.startsWith("CLIENT"))
          .slice(0, 4)
          .map((endpoint) => `${shortPath(item.path, 40)} handles ${endpoint}`),
        ...item.sql
          .slice(0, 2)
          .map((statement) => `${shortPath(item.path, 40)} runs SQL: ${statement.slice(0, 80)}`),
      ]);
      if (steps.length) workflowItems.push([feature.title, steps.slice(0, 6)]);
    });
  }

  const allTech = [
    ...technologies.confirmed,
    ...technologies.inferred.map((tech) => ({ ...tech, inferred: true })),
  ];

  function render(scale) {
    const cap = (count) => Math.max(2, Math.round(count * scale));
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: 52, right: 52, bottom: 72, left: 52 },
      bufferPages: true,
      info: { Title: pdfSafe(`${repository.name} repository report`), Author: "LensRepo" },
    });
    const chunks = [];
    const finished = new Promise((resolve, reject) => {
      doc.on("data", (chunk) => chunks.push(chunk));
      doc.on("end", () => resolve(Buffer.concat(chunks)));
      doc.on("error", reject);
    });
    let currentSection = "";
    let manualPage = false;
    doc.on("pageAdded", () => {
      drawPageBackground(doc);
      if (!manualPage && currentSection) continuationHeader(doc, currentSection);
    });
    const reportPage = (title, subtitle) => {
      currentSection = title;
      manualPage = true;
      doc.addPage();
      manualPage = false;
      sectionTitle(doc, title, subtitle);
    };

    // 1. Cover
    drawPageBackground(doc);
    doc.fillColor(COLORS.cyan).fontSize(14).font("Helvetica-Bold").text("LENSREPO", 58, 68);
    doc
      .fillColor("#ffffff")
      .fontSize(38)
      .font("Helvetica-Bold")
      .text("Repository report", 58, 190, { width: 410 });
    doc
      .fillColor(COLORS.cyan)
      .fontSize(20)
      .text(pdfSafe(safeText(repository.name, "Repository")), 58, 280, { width: 470 });
    doc
      .fillColor("#dbe7f4")
      .fontSize(11)
      .font("Helvetica")
      .text(pdfSafe(url), 58, doc.y + 10, { width: 470, link: url });
    doc
      .fillColor("#9fb3ca")
      .fontSize(10)
      .text(`Generated ${generationDate}`, 58, doc.y + 10);
    doc
      .fillColor(COLORS.ink)
      .fontSize(10.5)
      .font("Helvetica")
      .text(
        pdfSafe(firstSentence(repository.description || evidence.projectDescription, 220)),
        58,
        doc.y + 28,
        { width: 440 },
      );
    doc
      .fillColor("#9fb3ca")
      .fontSize(9)
      .text(
        "What the project is, which technologies it uses, and how it works - grounded in the repository's own source.",
        58,
        700,
        { width: 470 },
      );

    // 2. About
    reportPage("About the project", "What this project is and what it is for.");
    keyValue(doc, "Repository", repository.fullName || repository.name);
    keyValue(doc, "Type", evidence.repositoryType);
    keyValue(
      doc,
      "Primary language",
      data.stats?.primaryLanguage || repository.language || languages[0]?.[0],
    );
    keyValue(doc, "Branch analyzed", repository.defaultBranch);
    keyValue(doc, "Size", `${fileCount} files in ${folders.length} folders`);
    keyValue(
      doc,
      "Stars / forks",
      `${Number.isFinite(repository.stars) ? repository.stars.toLocaleString("en-US") : "n/a"} / ${Number.isFinite(repository.forks) ? repository.forks.toLocaleString("en-US") : "n/a"}${repository.license ? `   |   License: ${repository.license}` : ""}`,
    );
    keyValue(doc, "Last updated", formatDate(repository.updatedAt));
    if (data.truncated)
      paragraph(
        doc,
        "GitHub truncated this repository's file listing because it is very large; counts are lower bounds.",
        { size: 9, color: "#fbbf24" },
      );
    heading(doc, "What the project does");
    paragraph(doc, evidence.readmePurpose.slice(0, Math.round(900 * Math.max(scale, 0.6))));
    if (analysis.problemStatement && analysis.problemStatement !== evidence.readmePurpose) {
      heading(doc, "Problem it addresses", 11);
      paragraph(doc, analysis.problemStatement.slice(0, 500));
    }
    if (analysis.objectives.length) {
      heading(doc, "Objectives", 11);
      bullets(doc, analysis.objectives, { max: cap(5), size: 9.5 });
    }
    if (reportFeatures.length) {
      heading(doc, "Main capabilities", 11);
      bullets(
        doc,
        reportFeatures.slice(0, cap(6)).map((feature) => {
          // Prefer the README's own wording; fall back to a one-line source-derived summary.
          const description =
            feature.summary ||
            (/^Declared in the README/.test(feature.detail)
              ? ""
              : firstSentence(feature.detail, 110));
          return description ? `${feature.title} - ${description}` : feature.title;
        }),
        { size: 9.5 },
      );
    }
    paragraph(doc, analysisMode, { size: 8.5, color: COLORS.muted, italic: true });

    // 3. Technology stack
    reportPage(
      "Technology stack",
      "The languages, frameworks and tools the project is built with.",
    );
    heading(doc, "Languages");
    languages.length
      ? languageBars(doc, languages, cap(6))
      : paragraph(doc, "No recognized language extensions were found.");
    heading(doc, "Frameworks, libraries and tooling");
    if (allTech.length) {
      const columns = [
        { label: "Area", width: 105 },
        { label: "Technology", width: 135 },
        { label: "How it was detected", width: 250 },
      ];
      tableHeader(doc, columns);
      [...allTech]
        .sort(
          (a, b) =>
            Number(Boolean(a.inferred)) - Number(Boolean(b.inferred)) ||
            a.category.localeCompare(b.category),
        )
        .slice(0, cap(16))
        .forEach((tech, index) =>
          tableRow(
            doc,
            columns,
            [
              tech.category,
              tech.name,
              tech.inferred
                ? `Declared (${firstSentence(tech.source, 70)})`
                : `Confirmed: ${firstSentence(tech.source, 80)}`,
            ],
            index % 2 === 1,
          ),
        );
      if (allTech.length > cap(16))
        paragraph(doc, `... and ${allTech.length - cap(16)} more technologies.`, {
          size: 8.5,
          color: COLORS.muted,
        });
    } else {
      paragraph(
        doc,
        "No framework or library could be confirmed from the inspected manifests and source.",
      );
    }

    // 4. Architecture
    reportPage("Architecture", "How the project is organized and how its parts relate.");
    paragraph(doc, analysis.architecture || evidence.repositoryType);
    heading(doc, "Layers", 11);
    const isApplication =
      evidence.architecture.frontend ||
      evidence.architecture.backend ||
      evidence.architecture.database;
    bullets(
      doc,
      isApplication
        ? [
            evidence.architecture.frontend
              ? `Frontend: ${evidence.pageFiles.length || evidence.frontendFiles.length} page/UI source files (e.g. ${evidence.frontendFiles
                  .slice(0, 2)
                  .map((path) => shortPath(path, 40))
                  .join(", ")}).`
              : "Frontend: no browser-facing source was verified.",
            evidence.architecture.backend
              ? `Backend: ${evidence.routeFiles.length} file(s) declare HTTP endpoints (e.g. ${
                  evidence.routeFiles
                    .slice(0, 2)
                    .map((path) => shortPath(path, 40))
                    .join(", ") || "n/a"
                }).`
              : "Backend: no server endpoint declarations were verified.",
            evidence.architecture.database
              ? "Data: models, schema, or database-client usage found in the inspected source."
              : "Data: no persistence implementation was found.",
          ]
        : [
            "This is not a client/server application: it is organized as modules that call each other directly.",
          ],
      { size: 9.5 },
    );
    if (analysis.communication) {
      heading(doc, "How the parts communicate", 11);
      paragraph(doc, analysis.communication, { size: 9.5 });
    }
    if (evidence.modules.length) {
      heading(doc, "Main modules", 11);
      bullets(
        doc,
        evidence.modules.slice(0, cap(7)).map(
          (module) =>
            `${module.name === "(root)" ? "Root files" : module.name}: ${module.files.length} source file(s), e.g. ${module.files
              .slice(0, 2)
              .map((path) => shortPath(path, 44))
              .join(", ")}`,
        ),
        { size: 9.5 },
      );
    }

    // 5. How it works
    reportPage(
      "How it works",
      "Entry points, how to run the project, and the flows found in source.",
    );
    if (evidence.run.entryPoints.length) {
      heading(doc, "Entry points", 11);
      bullets(doc, evidence.run.entryPoints.slice(0, cap(5)), { size: 9.5 });
    }
    if (evidence.run.commands.length) {
      heading(doc, "Getting it running (from the README)", 11);
      evidence.run.commands.slice(0, Math.max(1, cap(3))).forEach((block) => codeBlock(doc, block));
    }
    const scriptEntries = Object.entries(evidence.run.scripts);
    if (scriptEntries.length) {
      heading(doc, "Project scripts", 11);
      bullets(
        doc,
        scriptEntries.slice(0, cap(7)).map(([name, command]) => `${name}: ${command}`),
        { size: 9 },
      );
    }
    if (workflowItems.length) {
      heading(doc, "Request and data flow found in source", 11);
      workflowItems.slice(0, cap(4)).forEach(([title, steps]) => {
        doc.fillColor(COLORS.cyan).font("Helvetica-Bold").fontSize(9.5);
        ensureSpace(doc, 30);
        doc.text(pdfSafe(title), LEFT, doc.y, { width: WIDTH });
        bullets(doc, steps, { max: cap(5), size: 9 });
      });
    } else if (
      !evidence.run.entryPoints.length &&
      !evidence.run.commands.length &&
      !scriptEntries.length
    ) {
      paragraph(
        doc,
        "No run instructions, scripts, entry points or request flows could be verified from the inspected files.",
      );
    } else if (!isApplication) {
      paragraph(
        doc,
        "No request flow applies: this project is used by importing or invoking its modules rather than by running a server.",
        { size: 9, color: COLORS.muted, italic: true },
      );
    }
    if (analysis.workflows.length) {
      heading(doc, "Additional flow notes", 11);
      bullets(doc, analysis.workflows, { max: cap(4), size: 9 });
    }

    // 6. Structure
    reportPage(
      "Repository structure",
      "What lives where, and how much of it this report inspected.",
    );
    heading(doc, "Top-level layout");
    bullets(
      doc,
      topLevel
        .slice(0, cap(16))
        .map(
          ([name, info]) =>
            `${name}${info.dir ? "/" : ""} - ${info.dir ? `${info.files} file${info.files === 1 ? "" : "s"}` : "file"}`,
        ),
      { size: 9.5 },
    );
    if (topLevel.length > cap(16))
      paragraph(doc, `... and ${topLevel.length - cap(16)} more entries.`, {
        size: 9,
        color: COLORS.muted,
      });
    heading(doc, "Composition", 11);
    bullets(
      doc,
      [
        `${evidence.artifactCounts.code} code, ${evidence.artifactCounts.data} data, ${evidence.artifactCounts.documentation} documentation and ${evidence.artifactCounts.infrastructure} configuration files were inspected.`,
        `${evidence.testFiles.length} test file(s) found.`,
        `${reportSelection.inspected.length} of ${fileCount} repository files were read for this report${reportSelection.failed.length ? `; ${reportSelection.failed.length} could not be loaded` : ""}.`,
      ],
      { size: 9.5 },
    );

    // Project health: derived from standard project files in the tree
    {
      const health = computeHealth(tree);
      heading(doc, `Project health: ${health.score}/100 (grade ${health.grade})`, 11);
      const present = health.checks.filter((check) => check.passed).map((check) => check.label);
      const missing = health.checks.filter((check) => !check.passed);
      bullets(
        doc,
        [
          `Present: ${present.length ? present.join(", ") : "none of the standard project files"}.`,
          ...(missing.length
            ? [
                `Missing: ${missing
                  .slice(0, cap(6))
                  .map((check) => check.label)
                  .join(", ")}${missing.length > cap(6) ? ", ..." : ""}.`,
              ]
            : []),
          health.note,
        ],
        { size: 9.5 },
      );
    }

    // 7. Features
    reportPage(
      "Key features",
      "Capabilities identified from the README, endpoints, pages, modules and tests.",
    );
    if (reportFeatures.length) {
      const columns = [
        { label: "Feature", width: 135 },
        { label: "Status", width: 95 },
        { label: "What the evidence shows", width: 260 },
      ];
      tableHeader(doc, columns);
      reportFeatures.slice(0, cap(12)).forEach((feature, index) => {
        tableRow(
          doc,
          columns,
          [
            feature.title,
            feature.status,
            `${firstSentence(feature.detail, 170)}${
              feature.evidence.length
                ? ` [${feature.evidence
                    .slice(0, 2)
                    .map((path) => shortPath(path, 34))
                    .join(", ")}]`
                : ""
            }`,
          ],
          index % 2 === 1,
          1,
        );
      });
    } else {
      paragraph(doc, "No feature could be verified from the bounded source inspection.");
    }
    if (evidence.planned.length) {
      heading(doc, "Documented future scope", 11);
      bullets(doc, evidence.planned, { max: cap(5), size: 9.5 });
    }

    // 8. Implementation details
    reportPage("Implementation details", "Where the main capabilities live in source.");
    if (aiFeatures.some((feature) => feature.implementation.length)) {
      aiFeatures.slice(0, cap(6)).forEach((feature, index) => {
        ensureSpace(doc, 60);
        doc
          .fillColor(COLORS.cyan)
          .font("Helvetica-Bold")
          .fontSize(10.5)
          .text(pdfSafe(`${index + 1}. ${feature.name} - ${feature.status}`), LEFT, doc.y, {
            width: WIDTH,
          });
        paragraph(doc, firstSentence(`${feature.purpose} ${feature.behavior}`, 220), { size: 9 });
        feature.implementation
          .slice(0, 3)
          .forEach((item) =>
            paragraph(
              doc,
              `${shortPath(item.path, 60)} :: ${item.symbol} - ${firstSentence(item.details, 120)}`,
              { size: 8.5, color: COLORS.muted },
            ),
          );
      });
    } else if (reportFeatures.length) {
      reportFeatures.slice(0, cap(7)).forEach((feature, index) => {
        ensureSpace(doc, 60);
        doc
          .fillColor(COLORS.cyan)
          .font("Helvetica-Bold")
          .fontSize(10.5)
          .text(pdfSafe(`${index + 1}. ${feature.title}`), LEFT, doc.y, { width: WIDTH });
        implementationFor(feature)
          .slice(0, 2)
          .forEach((item) => {
            const details = [
              item.endpoints.filter((endpoint) => !endpoint.startsWith("CLIENT")).length
                ? `endpoints ${item.endpoints
                    .filter((endpoint) => !endpoint.startsWith("CLIENT"))
                    .slice(0, 3)
                    .join(", ")}`
                : "",
              item.classes.length ? `types ${item.classes.slice(0, 4).join(", ")}` : "",
              item.functions.length ? `functions ${item.functions.slice(0, 4).join(", ")}` : "",
              item.sql.length ? "SQL statements" : "",
              item.auth ? "auth-related code" : "",
            ].filter(Boolean);
            paragraph(
              doc,
              `${shortPath(item.path, 56)}${details.length ? ` - ${details.join("; ")}` : ""}`,
              { size: 8.5, color: COLORS.muted },
            );
          });
        if (!implementationFor(feature).length)
          paragraph(doc, firstSentence(feature.detail, 160), { size: 8.5, color: COLORS.muted });
      });
    } else {
      paragraph(doc, "No recognized important files were found.");
    }

    // 9. Technical analysis and limitations
    reportPage(
      "Technical analysis and limitations",
      "Observations, notable integrations, and what could not be verified.",
    );
    heading(doc, "Observations");
    bullets(
      doc,
      analysis.technicalAnalysis.length
        ? analysis.technicalAnalysis
        : ["Analysis is limited to the verified files and metadata in this report."],
      { max: cap(5), size: 9.5 },
    );
    if (analysis.advancedFeatures.length) {
      heading(doc, "Integrations and advanced behavior", 11);
      bullets(doc, analysis.advancedFeatures, { max: cap(4), size: 9.5 });
    }
    heading(doc, "Limitations", 11);
    bullets(
      doc,
      analysis.limitations.length
        ? analysis.limitations
        : [
            "The report uses a bounded source selection and may not verify every repository feature.",
          ],
      { max: cap(5), size: 9.5 },
    );

    // 10. Conclusion
    reportPage("Conclusion", "The project in short.");
    bullets(
      doc,
      [
        `${repository.name} is a ${evidence.repositoryType.toLowerCase()}${data.stats?.primaryLanguage ? ` written mainly in ${data.stats.primaryLanguage}` : ""}.`,
        `It uses ${
          allTech
            .slice(0, 5)
            .map((tech) => tech.name)
            .join(", ") || "no frameworks that could be confirmed"
        }.`,
        `${evidence.features.length} capabilit${evidence.features.length === 1 ? "y was" : "ies were"} identified; ${evidence.routeFiles.length} file(s) declare HTTP endpoints and ${evidence.testFiles.length} test file(s) were found.`,
        ...(analysis.conclusion ? [analysis.conclusion] : []),
      ],
      { max: cap(6) },
    );
    const future = [...analysis.futureScope, ...evidence.planned].slice(0, cap(6));
    if (future.length) {
      heading(doc, "Future scope", 11);
      bullets(doc, future, { size: 9.5 });
    }

    const pages = doc.bufferedPageRange().count;
    writeFooters(doc, url);
    doc.end();
    return finished.then((buffer) => ({ buffer, pages }));
  }

  // Auto-fit: aim for a 10-page report. Long repositories are rendered with progressively tighter caps.
  const TARGET_PAGES = 10;
  let result = null;
  for (const scale of [1, 0.75, 0.55, 0.4, 0.3]) {
    result = await render(scale);
    if (result.pages <= TARGET_PAGES) break;
  }
  return result.buffer;
}

module.exports = {
  generatePdfReport,
  pdfSafe,
  cleanReadmeMarkdown,
  classifyFileRole,
  extractSourceSignals,
  extractProjectEvidence,
  classifyRepositoryType,
};
