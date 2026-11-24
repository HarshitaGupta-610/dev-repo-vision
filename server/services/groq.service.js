const { GroqError, requestGroq } = require("./groq-client.service");

const GROQ_PDF_MODEL = process.env.GROQ_PDF_MODEL || process.env.GROQ_MODEL || "openai/gpt-oss-20b";
const GROQ_PDF_TIMEOUT_MS = Number(process.env.GROQ_PDF_TIMEOUT_MS) || Number(process.env.GROQ_TIMEOUT_MS) || 45000;

function parseJson(text) {
  const candidates = [text];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) candidates.push(fenced[1].trim());

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // The response is rejected below when no valid JSON candidate exists.
    }
  }
  throw new GroqError("Groq returned malformed report analysis", { code: "MALFORMED_RESPONSE" });
}

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 1800) : fallback;
}

function list(value, limit = 12) {
  return Array.isArray(value)
    ? value.filter((item) => typeof item === "string" && item.trim()).slice(0, limit).map((item) => item.trim().slice(0, 600))
    : [];
}

function normalizeFeature(feature) {
  if (!feature || typeof feature !== "object") return null;
  const status = ["IMPLEMENTED", "PARTIALLY IMPLEMENTED", "PLANNED / DOCUMENTED ONLY", "UNVERIFIED"].includes(feature.status)
    ? feature.status
    : "UNVERIFIED";
  const evidence = list(feature.evidence, 6);
  return {
    name: text(feature.name, "Unnamed capability"),
    status,
    purpose: text(feature.purpose, "Purpose could not be verified from supplied evidence."),
    behavior: text(feature.behavior, "Behavior could not be verified from supplied evidence."),
    evidence,
    implementation: Array.isArray(feature.implementation)
      ? feature.implementation.filter((item) => item && typeof item === "object").slice(0, 6).map((item) => ({
        path: text(item.path, "Path not verified"),
        symbol: text(item.symbol, "Symbol not verified"),
        details: text(item.details, "Implementation details could not be verified.")
      }))
      : [],
    workflow: list(feature.workflow, 8)
  };
}

function normalizeAnalysis(value) {
  return {
    problemStatement: text(value.problemStatement, "The repository README did not provide a separately verifiable problem statement."),
    objectives: list(value.objectives),
    architecture: text(value.architecture, "Architecture explanation was not available from the supplied evidence."),
    communication: text(value.communication, "Component communication could not be verified from the supplied evidence."),
    features: Array.isArray(value.features) ? value.features.map(normalizeFeature).filter(Boolean).slice(0, 18) : [],
    workflows: list(value.workflows, 10),
    advancedFeatures: list(value.advancedFeatures, 10),
    technicalAnalysis: list(value.technicalAnalysis, 10),
    limitations: list(value.limitations, 10),
    futureScope: list(value.futureScope, 10),
    conclusion: text(value.conclusion, "The report is limited to the source evidence supplied for this repository.")
  };
}

async function analyzePdfEvidence({ repository, technologies, evidence, files }) {
  if (!process.env.GROQ_API_KEY) return null;

  const source = files.slice(0, 12).map((file) => ({
    path: file.path,
    content: file.content.slice(0, 450)
  }));
  const implementationEvidence = evidence.implementationEvidence.slice(0, 18).map((item) => ({
    path: item.path,
    endpoints: item.endpoints.slice(0, 5),
    functions: item.functions.slice(0, 6),
    sql: item.sql.slice(0, 4),
    auth: item.auth,
    uploads: item.uploads,
    validation: item.validation
  }));
  const prompt = [
    "Create source-grounded software documentation from the repository evidence below.",
    "Return JSON only. Never invent features, routes, databases, integrations, security behavior, uploads, authentication, validation, or SQL operations.",
    "A dependency, README statement, folder name, or filename is not implementation evidence. Claims require matching source content in the supplied evidence.",
    "Do not assume the repository is a web application. It may be a code collection, library, CLI, dataset, documentation project, script collection, notebook repository, or infrastructure repository.",
    "If a capability is only a dependency or documentation claim, classify it as PLANNED / DOCUMENTED ONLY or UNVERIFIED.",
    "Reconcile contradictions: source code overrides README and package manifests. Do not claim Cloudinary or Multer uploads unless upload code is supplied.",
    "Every feature must have one of: IMPLEMENTED, PARTIALLY IMPLEMENTED, PLANNED / DOCUMENTED ONLY, UNVERIFIED.",
    "Use exact supplied file paths in evidence. If evidence is insufficient, say so.",
    "Schema: {problemStatement:string, objectives:string[], architecture:string, communication:string, features:[{name,status,purpose,behavior,evidence:string[],implementation:[{path:string,symbol:string,details:string}],workflow:string[]}], workflows:string[], advancedFeatures:string[], technicalAnalysis:string[], limitations:string[], futureScope:string[], conclusion:string}",
    `Repository: ${JSON.stringify({ name: repository.name, fullName: repository.fullName, description: repository.description, branch: repository.defaultBranch })}`,
    `Detected technologies: ${JSON.stringify(technologies)}`,
    `Extracted source structure and deterministic evidence: ${JSON.stringify({ projectDescription: evidence.projectDescription, repositoryType: evidence.repositoryType, artifactCounts: evidence.artifactCounts, routeFiles: evidence.routeFiles.slice(0, 12), controllerFiles: evidence.controllerFiles.slice(0, 12), modelFiles: evidence.modelFiles.slice(0, 12), frontendFiles: evidence.frontendFiles.slice(0, 12), documentedFeatures: evidence.features.map((feature) => feature.title).slice(0, 12), planned: evidence.planned, implementationEvidence })}`,
    `Source files: ${JSON.stringify(source)}`
  ].join("\n\n");

  const content = await requestGroq({
    messages: [
      { role: "system", content: "You are a careful repository documentation analyst. Evidence outranks assumptions." },
      { role: "user", content: prompt }
    ],
    model: GROQ_PDF_MODEL,
    timeoutMs: GROQ_PDF_TIMEOUT_MS,
    temperature: 0.1,
    maxTokens: 2200,
    responseFormat: "json_object",
    feature: "PDF report analysis"
  });
  return normalizeAnalysis(parseJson(content));
}

module.exports = { analyzePdfEvidence, GroqError };
