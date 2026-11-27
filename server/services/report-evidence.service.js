/**
 * Deterministic, source-grounded evidence extraction for repository reports.
 * Nothing in here is specific to one repository: all detection is table-driven or pattern-based and works
 * across common ecosystems (JS/TS, Python, Go, Java/Kotlin, Rust, Ruby, PHP, C/C++, notebooks, data repos).
 */

const DOCUMENTATION_EXTENSIONS = new Set(["md", "mdx", "txt", "rst", "adoc"]);
const CODE_EXTENSION =
  /\.(c|cc|cpp|cxx|h|hpp|java|kt|kts|py|pyi|js|jsx|ts|tsx|mjs|cjs|go|rs|rb|php|cs|fs|swift|scala|dart|lua|sh|vue|svelte)$/i;
const FRONTEND_EXTENSION = /\.(html|css|scss|sass|less|vue|svelte|jsx|tsx)$/i;
const FRONTEND_DIRECTORY =
  /(^|\/)(frontend|client|web|public|components|pages|views|templates|ui|static|assets\/js|app\/(?!api))(\/|$)/i;
const DB_IMPORT =
  /\b(mysql2?|pg|postgres|psycopg2?|sqlite3?|better-sqlite3|mongodb|mongoose|sequelize|prisma|typeorm|drizzle|knex|sqlalchemy|peewee|asyncpg|redis|ioredis|gorm|sqlx|diesel|hibernate|jdbc|activerecord|eloquent|firebase|supabase|dynamodb)\b/i;

function extensionOf(path) {
  return path.split(".").pop()?.toLowerCase() || "";
}

function basename(path) {
  return path.split("/").pop() || path;
}

function safeText(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

/* ---------------------------------------------------------------------------------------------- README */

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
    // Work on raw blocks so that tables of contents, badge rows and link lists are skipped as a whole.
    const blocks = readme.content
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .split(/\r?\n\s*\r?\n/);
    const paragraphs = [];
    for (const block of blocks) {
      const rawLines = block.split(/\r?\n/).filter((line) => line.trim());
      if (!rawLines.length || (/^\s*#{1,6}\s/.test(rawLines[0]) && rawLines.length === 1)) continue;
      const listLike = rawLines.filter(
        (line) => /^\s*([-*+]|\d+[.)])\s/.test(line) || /^\s*\|/.test(line),
      ).length;
      if (rawLines.length >= 2 && listLike / rawLines.length >= 0.5) continue;
      if (rawLines.length === 1 && /^\s*([-*+]|\d+[.)])\s/.test(rawLines[0])) continue;
      const text = cleanReadmeMarkdown(block).replace(/\s+/g, " ").trim();
      if (
        text.length < 35 ||
        !/[a-z]{3}/.test(text) ||
        /^(table of contents|contents)\b/i.test(text)
      )
        continue;
      paragraphs.push(text);
    }
    if (paragraphs[0]) {
      const text = paragraphs[0];
      if (text.length <= 700) return text;
      const cut = text.slice(0, 700);
      return `${cut.slice(0, Math.max(cut.lastIndexOf(". ") + 1, cut.lastIndexOf(" ")))}...`;
    }
  }
  // Fall back to the description a package manifest declares about itself, never to arbitrary source text.
  for (const file of files) {
    const name = basename(file.path).toLowerCase();
    if (file.path.split("/").length > 2) continue;
    let description = "";
    if (name === "package.json" || name === "composer.json") {
      try {
        description = JSON.parse(file.content).description || "";
      } catch {
        description = "";
      }
    } else if (name === "pyproject.toml" || name === "cargo.toml" || name === "setup.cfg") {
      description =
        file.content.match(/^\s*description\s*[=:]\s*["']?([^"'\n]{20,400})/m)?.[1] || "";
    }
    if (typeof description === "string" && description.trim().length >= 20)
      return description.trim();
  }
  return "A software project whose purpose could not be established from the inspected repository evidence.";
}

/** Items listed under a README section such as "Features" / "Key Features" / "What it does". */
function extractReadmeFeatures(readme) {
  if (!readme) return { features: [], planned: [] };
  const lines = readme.content.replace(/```[\s\S]*?```/g, "").split(/\r?\n/);
  const features = [];
  const planned = [];
  let mode = null;
  let level = 0;
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const title = heading[2].replace(/[^\w &/'-]/g, "").trim();
      if (mode && heading[1].length <= level) mode = null;
      if (!mode) {
        if (
          /\b(features?|capabilit|highlights|what (it|this) (does|offers)|key functionality|functionality)\b/i.test(
            title,
          )
        ) {
          mode = "features";
          level = heading[1].length;
        } else if (
          /\b(roadmap|future|planned|upcoming|todo|coming soon|next steps)\b/i.test(title)
        ) {
          mode = "planned";
          level = heading[1].length;
        }
      } else if (mode === "features" && heading[1].length > level) {
        // Sub-headings inside a features section are themselves features.
        if (title.length >= 3) features.push({ title: title.slice(0, 80), detail: "" });
      }
      continue;
    }
    if (!mode) continue;
    const item = line.match(
      /^\s*(?:[-*+]|\d+\.)\s+(?:\*\*|__)?(.+?)(?:\*\*|__)?\s*(?:[:\u2013\u2014-]\s+(.+))?$/,
    );
    if (!item) continue;
    const title = cleanReadmeMarkdown(item[1]).replace(/\s+/g, " ").trim();
    if (title.length < 3) continue;
    const entry = {
      title: title.slice(0, 90),
      detail: cleanReadmeMarkdown(item[2] || "").slice(0, 200),
    };
    (mode === "features" ? features : planned).push(entry);
  }
  return { features: features.slice(0, 12), planned: planned.slice(0, 8) };
}

/* ---------------------------------------------------------------------------------------------- Source signals */

const ENDPOINT_RECEIVER =
  "(?:app|router|[A-Za-z_]*[Rr]outer|routes?|server|fastify|bp|blueprint|api|mux|r|e|g|group|v\\d+|[A-Za-z_]*[Aa]pp)";
const NOT_CALLABLE = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "else",
  "function",
  "synchronized",
  "with",
  "elif",
  "def",
  "class",
  "typeof",
  "await",
  "yield",
  "new",
  "super",
  "constructor",
  "import",
  "from",
]);

function extractSourceSignals(file) {
  const content = file.content;
  // Definitions are extracted from code only: words inside comments and docstrings are not symbols.
  const code = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/("""|''')[\s\S]*?\1/g, "")
    .replace(/^\s*(?:\/\/|#(?!\[)|\*).*$/gm, "");
  const endpoints = [
    ...[
      ...content.matchAll(
        new RegExp(
          `\\b${ENDPOINT_RECEIVER}\\.(get|post|put|patch|delete|use|all|head|options|GET|POST|PUT|PATCH|DELETE|Handle|HandleFunc)\\s*\\(\\s*["'\`](/[^"'\`]*|\\*)["'\`]`,
          "g",
        ),
      ),
    ].map((m) => `${m[1].toUpperCase()} ${m[2]}`),
    ...[
      ...content.matchAll(/\bapp\.(get|post|put|patch|delete|use)\s*\(\s*["'`]([^"'`]+)["'`]/gi),
    ].map((m) => `${m[1].toUpperCase()} ${m[2]}`),
    ...[
      ...content.matchAll(
        /@\s*(?:Get|Post|Put|Patch|Delete|Request)Mapping\s*\(\s*(?:value\s*=\s*)?["'`]([^"'`]+)["'`]/gi,
      ),
    ].map((m) => `MAPPED ${m[1]}`),
    ...[
      ...content.matchAll(
        /@\s*[A-Za-z_]+\.(?:route|api_route|get|post|put|patch|delete)\s*\(\s*["'`]([^"'`]+)["'`]/gi,
      ),
    ].map((m) => `ROUTE ${m[1]}`),
    ...[
      ...content.matchAll(
        /\bRoute::(get|post|put|patch|delete|any|resource)\s*\(\s*["'`]([^"'`]+)["'`]/gi,
      ),
    ].map((m) => `${m[1].toUpperCase()} ${m[2]}`),
    ...[...content.matchAll(/\b(?:path|re_path|url)\s*\(\s*r?["'`]([^"'`]*)["'`]\s*,/g)]
      .filter(() => /\.py$/.test(file.path) && /urlpatterns|django/i.test(content))
      .map((m) => `PATH /${m[1]}`),
    ...[...content.matchAll(/^\s*(get|post|put|patch|delete)\s+["']([^"']+)["']/gim)]
      .filter(() => /\.rb$/.test(file.path))
      .map((m) => `${m[1].toUpperCase()} ${m[2]}`),
    ...[
      ...content.matchAll(
        /\b(?:fetch|axios\.(?:get|post|put|patch|delete)|requests\.(?:get|post|put|patch|delete)|http\.(?:Get|Post))\s*\(\s*[`"']([^`"']+)[`"']/gi,
      ),
    ].map((m) => `CLIENT ${m[1]}`),
  ];
  const functions = [
    ...[...code.matchAll(/\b(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
    ...[
      ...code.matchAll(
        /\b(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/g,
      ),
    ].map((m) => m[1]),
    ...[...code.matchAll(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm)].map((m) => m[1]),
    ...[...code.matchAll(/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm)].map((m) => m[1]),
    ...[...code.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/gm)].map(
      (m) => m[1],
    ),
    ...[
      ...code.matchAll(
        /\b(?:public|private|protected|static|async)\s+(?:[\w<>[\],.?]+\s+)+([A-Za-z_$][\w$]*)\s*\([^)\n]*\)\s*(?:throws\s+[\w.,\s]+)?\{/g,
      ),
    ].map((m) => m[1]),
  ];
  const classes = [
    ...[
      ...code.matchAll(
        /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:public\s+|final\s+|sealed\s+)*(?:class|interface|enum|struct|trait|object)\s+([A-Za-z_$][\w$]*)/gm,
      ),
    ].map((m) => m[1]),
    ...[...code.matchAll(/^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)\b/gm)].map((m) => m[1]),
  ];
  const executableContent = content
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^\s*#.*$/gm, "");
  const sql = [
    ...[
      ...executableContent.matchAll(
        /(?:execute|query|raw\s*\()[\s\S]{0,80}?[`"']([\s\S]{0,320}?)[`"']/gi,
      ),
    ]
      .map((m) => m[1])
      .filter((statement) =>
        /\b(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i.test(
          statement,
        ),
      )
      .map((statement) => statement.replace(/\s+/g, " ").trim()),
    ...(/\.sql$/i.test(file.path)
      ? executableContent
          .split(/\r?\n/)
          .filter((line) =>
            /^\s*(SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE)\b/i.test(
              line.trim(),
            ),
          )
          .map((line) => line.trim().slice(0, 320).replace(/\s+/g, " "))
      : []),
  ];
  return {
    endpoints: [...new Set(endpoints)].slice(0, 12),
    functions: [...new Set(functions)].filter((name) => !NOT_CALLABLE.has(name)).slice(0, 16),
    classes: [...new Set(classes)].slice(0, 12),
    sql: [...new Set(sql)].slice(0, 8),
    auth: /\b(login|register|signup|authenticate|authorization|bcrypt|password|token|session|jwt|oauth)\b/i.test(
      content,
    ),
    uploads: /\b(upload|multer|cloudinary|multipart|formdata|file input|presigned)\b/i.test(
      content,
    ),
    validation:
      /\b(validate|validation|required|joi|zod|schema|sanitize|pydantic|bean validation)\b/i.test(
        content,
      ),
    mock: /\b(mock|mocked|fixture|fake data|dummy data|sample data|placeholder|lorem ipsum)\b/i.test(
      content,
    ),
    externalCalls:
      /\b(fetch|axios|requests|http\.|https?\.|stripe|paypal|razorpay|cloudinary|firebase|supabase|openai|groq)\b/i.test(
        content,
      ),
    clientRoutes:
      /\b(createFileRoute|createRootRoute|createBrowserRouter|createRoutesFromElements|createRouter|<Route\b|<Routes\b|getServerSideProps|getStaticProps|useRoutes)\b/.test(
        content,
      ),
  };
}

/* ---------------------------------------------------------------------------------------------- Classification */

function artifactKind(file) {
  const extension = extensionOf(file.path);
  if (
    [
      "csv",
      "tsv",
      "parquet",
      "jsonl",
      "jpg",
      "jpeg",
      "png",
      "gif",
      "svg",
      "mp3",
      "mp4",
      "wav",
      "ndjson",
      "xlsx",
    ].includes(extension) ||
    /(^|\/)(data|datasets?)\//i.test(file.path)
  ) {
    return /\.(js|jsx|ts|tsx|py|java|go|rs|rb|php|c|cpp|h|cs)$/i.test(file.path) ? "code" : "data";
  }
  if (DOCUMENTATION_EXTENSIONS.has(extension) || /(^|\/)(readme|docs?)(\/|\.|$)/i.test(file.path))
    return "documentation";
  if (
    ["yaml", "yml", "toml", "xml", "ini", "conf", "dockerfile", "env"].includes(extension) ||
    /(^|\/)(config|configs|configuration|\.github|docker|deploy|k8s|terraform)\//i.test(
      file.path,
    ) ||
    /dockerfile|eslint|prettier|tsconfig|vite\.config|next\.config|tailwind\.config/i.test(
      file.path,
    )
  ) {
    return "infrastructure";
  }
  return "code";
}

function classifyFileRole(file) {
  const path = file.path.toLowerCase();
  const name = path.split("/").pop() || "";
  if (
    /^test|^tests|(^|\/)(test|tests|__tests__|spec|e2e)(\/|$)|\.(test|spec)\.[^.]+$|_test\.[^.]+$|(^|\/)test_[^/]+$/i.test(
      path,
    ) ||
    /(^|\/)(fixtures?|mocks?|__mocks__)\//i.test(path)
  ) {
    return "test-or-fixture";
  }
  if (/(^|\/)(examples?|samples?|demos?)\//i.test(path)) return "example";
  if (/(^|\/)(docs?|documentation|readme)(\/|$)|readme|\.md$|\.rst$|\.txt$/i.test(path))
    return "documentation";
  if (
    name === "package.json" ||
    name === "requirements.txt" ||
    name === "pyproject.toml" ||
    name === "pom.xml" ||
    name === "build.gradle" ||
    name === "cargo.toml" ||
    name === "go.mod"
  )
    return "dependency";
  if (
    /\.(json|ya?ml|toml|xml|ini|conf|lock)$|(^|\/)(config|configs|\.github|docker|k8s|terraform)(\/|$)|dockerfile/i.test(
      path,
    )
  )
    return "configuration";
  if (
    /\.(csv|tsv|parquet|jsonl|jpg|jpeg|png|gif|svg|mp3|mp4|wav)$|(^|\/)(data|datasets?|assets?)(\/|$)/i.test(
      path,
    )
  )
    return "data";
  return "application";
}

function classifyRepositoryType(evidence) {
  const { code, data, documentation, infrastructure } = evidence.artifactCounts;
  if (data > 0 && code === 0) return "Data or dataset repository";
  if (code > 0 && data > code) return "Code and data repository";
  if (evidence.frontendFiles.length && evidence.routeFiles.length) return "Full-stack application";
  if (evidence.frontendFiles.length) return "Frontend or client application";
  if (evidence.routeFiles.length) return "Backend, API, or service repository";
  if (code >= 2) return "Source-code collection, library, CLI, or utility repository";
  if (documentation > code && documentation > infrastructure) return "Documentation repository";
  if (infrastructure > code && infrastructure > documentation)
    return "Configuration or infrastructure repository";
  return "General software repository";
}

/* ---------------------------------------------------------------------------------------------- Technologies */

const JS_LABELS = {
  react: "React",
  "react-dom": "React DOM",
  next: "Next.js",
  vue: "Vue",
  nuxt: "Nuxt",
  svelte: "Svelte",
  "@sveltejs/kit": "SvelteKit",
  "@angular/core": "Angular",
  solid: "Solid",
  "solid-js": "Solid",
  astro: "Astro",
  remix: "Remix",
  "@remix-run/react": "Remix",
  vite: "Vite",
  webpack: "Webpack",
  rollup: "Rollup",
  esbuild: "esbuild",
  express: "Express",
  fastify: "Fastify",
  koa: "Koa",
  hono: "Hono",
  "@nestjs/core": "NestJS",
  "@tanstack/react-router": "TanStack Router",
  "@tanstack/react-start": "TanStack Start",
  "@tanstack/react-query": "TanStack Query",
  "react-router-dom": "React Router",
  "react-router": "React Router",
  redux: "Redux",
  "@reduxjs/toolkit": "Redux Toolkit",
  zustand: "Zustand",
  tailwindcss: "Tailwind CSS",
  "styled-components": "styled-components",
  "@mui/material": "Material UI",
  "@radix-ui/react-dialog": "Radix UI",
  zod: "Zod",
  typescript: "TypeScript",
  mysql2: "MySQL client",
  mysql: "MySQL client",
  pg: "PostgreSQL client",
  mongodb: "MongoDB driver",
  mongoose: "Mongoose",
  sequelize: "Sequelize",
  prisma: "Prisma",
  "@prisma/client": "Prisma",
  typeorm: "TypeORM",
  "drizzle-orm": "Drizzle ORM",
  knex: "Knex",
  redis: "Redis client",
  ioredis: "Redis client",
  "socket.io": "Socket.IO",
  ws: "WebSocket (ws)",
  graphql: "GraphQL",
  "apollo-server": "Apollo Server",
  "@apollo/client": "Apollo Client",
  axios: "Axios",
  cors: "CORS",
  dotenv: "dotenv",
  jsonwebtoken: "JSON Web Tokens",
  bcrypt: "bcrypt",
  bcryptjs: "bcrypt",
  passport: "Passport",
  multer: "Multer",
  cloudinary: "Cloudinary",
  stripe: "Stripe",
  firebase: "Firebase",
  "@supabase/supabase-js": "Supabase",
  openai: "OpenAI SDK",
  "groq-sdk": "Groq SDK",
  "@anthropic-ai/sdk": "Anthropic SDK",
  langchain: "LangChain",
  pdfkit: "PDFKit",
  jest: "Jest",
  vitest: "Vitest",
  mocha: "Mocha",
  cypress: "Cypress",
  playwright: "Playwright",
  "@playwright/test": "Playwright",
  eslint: "ESLint",
  prettier: "Prettier",
  electron: "Electron",
  "react-native": "React Native",
  expo: "Expo",
  three: "three.js",
  d3: "D3",
  recharts: "Recharts",
  "chart.js": "Chart.js",
};
const PY_LABELS = {
  django: "Django",
  flask: "Flask",
  fastapi: "FastAPI",
  starlette: "Starlette",
  tornado: "Tornado",
  aiohttp: "aiohttp",
  sanic: "Sanic",
  click: "Click",
  typer: "Typer",
  argparse: "argparse",
  numpy: "NumPy",
  pandas: "pandas",
  scipy: "SciPy",
  matplotlib: "Matplotlib",
  seaborn: "seaborn",
  plotly: "Plotly",
  sklearn: "scikit-learn",
  "scikit-learn": "scikit-learn",
  torch: "PyTorch",
  tensorflow: "TensorFlow",
  keras: "Keras",
  transformers: "Hugging Face Transformers",
  jax: "JAX",
  xgboost: "XGBoost",
  opencv: "OpenCV",
  "opencv-python": "OpenCV",
  sqlalchemy: "SQLAlchemy",
  alembic: "Alembic",
  psycopg2: "psycopg2",
  "psycopg2-binary": "psycopg2",
  pymongo: "PyMongo",
  redis: "Redis client",
  celery: "Celery",
  requests: "Requests",
  httpx: "HTTPX",
  pydantic: "Pydantic",
  pytest: "pytest",
  unittest: "unittest",
  tox: "tox",
  nox: "nox",
  sphinx: "Sphinx",
  mkdocs: "MkDocs",
  streamlit: "Streamlit",
  gradio: "Gradio",
  jupyter: "Jupyter",
  beautifulsoup4: "Beautiful Soup",
  bs4: "Beautiful Soup",
  scrapy: "Scrapy",
  selenium: "Selenium",
  openai: "OpenAI SDK",
  langchain: "LangChain",
  flit_core: "Flit",
  setuptools: "setuptools",
  poetry: "Poetry",
  hatchling: "Hatch",
  black: "Black",
  ruff: "Ruff",
  mypy: "mypy",
};
const GO_LABELS = {
  "gin-gonic/gin": "Gin",
  "labstack/echo": "Echo",
  "gofiber/fiber": "Fiber",
  "gorilla/mux": "gorilla/mux",
  "go-chi/chi": "chi",
  "spf13/cobra": "Cobra",
  "spf13/viper": "Viper",
  "gorm.io/gorm": "GORM",
  "stretchr/testify": "testify",
  grpc: "gRPC",
  "jackc/pgx": "pgx",
  "sirupsen/logrus": "logrus",
  "uber.org/zap": "zap",
};
const TEXT_MANIFEST_LABELS = [
  [/spring-boot|org\.springframework/i, "Spring"],
  [/hibernate/i, "Hibernate"],
  [/junit/i, "JUnit"],
  [/\blombok\b/i, "Lombok"],
  [/ktor/i, "Ktor"],
  [/\brails\b/i, "Ruby on Rails"],
  [/\bsinatra\b/i, "Sinatra"],
  [/\brspec\b/i, "RSpec"],
  [/laravel\/framework/i, "Laravel"],
  [/symfony\//i, "Symfony"],
  [/phpunit/i, "PHPUnit"],
  [/\btokio\b/i, "Tokio"],
  [/actix-web/i, "Actix Web"],
  [/\baxum\b/i, "Axum"],
  [/\bserde\b/i, "Serde"],
  [/\brocket\b/i, "Rocket"],
  [/\bclap\b/i, "clap"],
];

function parseDependencyNames(file) {
  const name = basename(file.path).toLowerCase();
  const names = new Set();
  try {
    if (name === "package.json" || name === "composer.json") {
      const manifest = JSON.parse(file.content);
      ["dependencies", "devDependencies", "peerDependencies", "require", "require-dev"].forEach(
        (key) => Object.keys(manifest[key] || {}).forEach((dep) => names.add(dep.toLowerCase())),
      );
    } else if (name === "requirements.txt" || /^requirements.*\.txt$/.test(name)) {
      file.content.split(/\r?\n/).forEach((line) => {
        const match = line.trim().match(/^([A-Za-z0-9_.-]+)/);
        if (match && !line.trim().startsWith("#") && !line.trim().startsWith("-"))
          names.add(match[1].toLowerCase());
      });
    } else if (
      name === "pyproject.toml" ||
      name === "pipfile" ||
      name === "setup.py" ||
      name === "setup.cfg"
    ) {
      for (const match of file.content.matchAll(
        /["']?([A-Za-z][A-Za-z0-9_.-]{1,40})["']?\s*(?:[<>=!~]=?|=\s*["{])/g,
      ))
        names.add(match[1].toLowerCase());
      for (const match of file.content.matchAll(
        /["']([A-Za-z][A-Za-z0-9_.-]{1,40})(?:\[[^\]]*\])?\s*(?:[<>=!~;]|["'])/g,
      ))
        names.add(match[1].toLowerCase());
      for (const match of file.content.matchAll(/build-backend\s*=\s*["']([\w.]+)/g))
        names.add(match[1].split(".")[0].toLowerCase());
    } else if (name === "go.mod") {
      for (const match of file.content.matchAll(
        /^\s*(?:require\s+)?([\w.-]+\.[\w.-]+\/[\w./-]+)\s+v/gm,
      ))
        names.add(match[1].toLowerCase());
    }
  } catch {
    // Unparseable manifests still count as present; they just contribute no dependency names.
  }
  return names;
}

const CATEGORY_RULES = [
  ["Language / runtime", /^(typescript|node\.js|python|go modules|cargo|maven|gradle)/i],
  [
    "Frontend",
    /react|vue|svelte|angular|next|nuxt|solid|astro|remix|tailwind|router|query|redux|zustand|radix|material|styled|css|html|vite|webpack|rollup|esbuild|three|d3|chart|recharts|electron|expo|native/i,
  ],
  [
    "Backend",
    /express|fastify|koa|hono|nest|flask|django|fastapi|starlette|tornado|aiohttp|sanic|spring|rails|sinatra|laravel|symfony|gin|echo|fiber|actix|axum|rocket|tokio|cors|socket|graphql|apollo|passport|jsonwebtoken|bcrypt|multer|dotenv/i,
  ],
  [
    "Data",
    /mysql|postgres|sqlite|mongo|redis|prisma|sequelize|typeorm|drizzle|knex|sqlalchemy|alembic|psycopg|pymongo|firebase|supabase|numpy|pandas|scipy|torch|tensorflow|keras|sklearn|scikit/i,
  ],
  ["AI / services", /openai|groq|anthropic|langchain|transformers|stripe|cloudinary|pdfkit/i],
  [
    "Testing / quality",
    /jest|vitest|mocha|cypress|playwright|pytest|unittest|tox|nox|eslint|prettier|black|ruff|mypy|junit|rspec|phpunit|testify/i,
  ],
  [
    "Build / DevOps",
    /docker|make|github actions|terraform|bundler|composer|poetry|hatch|flit|setuptools|sphinx|mkdocs|packaging|jupyter/i,
  ],
];
function categorize(name) {
  return (CATEGORY_RULES.find(([, pattern]) => pattern.test(name)) || ["Other", null])[0];
}

function importedInSource(dependency, sourceFiles) {
  const escaped = dependency.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const jsPattern = new RegExp(
    `(?:from\\s+|require\\(\\s*|import\\s+|import\\(\\s*)["']${escaped}(?:/[^"']*)?["']`,
  );
  const pyPattern = new RegExp(`^\\s*(?:from|import)\\s+${escaped.replace(/-/g, "_")}\\b`, "m");
  const goPattern = new RegExp(`"${escaped}[^"]*"`);
  return sourceFiles.find(
    (file) =>
      jsPattern.test(file.content) || pyPattern.test(file.content) || goPattern.test(file.content),
  );
}

function detectTechnologies(files, tree) {
  const confirmed = new Map();
  const inferred = new Map();
  const fileNames = new Set(tree.map((item) => basename(item.path).toLowerCase()));
  const treePaths = tree.map((item) => item.path);
  const sourceFiles = files.filter((file) => CODE_EXTENSION.test(file.path));
  const confirm = (name, source) => {
    inferred.delete(name);
    if (!confirmed.has(name)) confirmed.set(name, source);
  };
  const infer = (name, source) => {
    if (!confirmed.has(name) && !inferred.has(name)) inferred.set(name, source);
  };

  for (const file of files) {
    const name = basename(file.path).toLowerCase();
    if (name === "package.json") confirm("Node.js / npm", file.path);
    const dependencies = parseDependencyNames(file);
    const isJs = name === "package.json" || name === "composer.json";
    const isGo = name === "go.mod";
    const labels = isGo ? GO_LABELS : isJs ? JS_LABELS : PY_LABELS;
    for (const dependency of dependencies) {
      const label = isGo
        ? Object.entries(labels).find(([key]) => dependency.includes(key))?.[1]
        : labels[dependency];
      if (!label) continue;
      const usage = importedInSource(dependency, sourceFiles);
      if (usage) confirm(label, `declared in ${file.path} and imported in ${usage.path}`);
      else infer(label, `${file.path} dependency: ${dependency}; source usage not verified`);
    }
    if (
      /^(pom\.xml|build\.gradle|build\.gradle\.kts|gemfile|cargo\.toml|composer\.json|mix\.exs)$/.test(
        name,
      )
    ) {
      for (const [pattern, label] of TEXT_MANIFEST_LABELS)
        if (pattern.test(file.content))
          infer(label, `${file.path} declares it; source usage not verified`);
    }
  }

  if (
    fileNames.has("requirements.txt") ||
    fileNames.has("pyproject.toml") ||
    fileNames.has("setup.py") ||
    fileNames.has("pipfile")
  )
    confirm("Python packaging", "Python dependency manifest");
  if (fileNames.has("pom.xml")) confirm("Maven", "pom.xml");
  if (fileNames.has("build.gradle") || fileNames.has("build.gradle.kts"))
    confirm("Gradle", "Gradle build file");
  if (fileNames.has("cargo.toml")) confirm("Cargo", "Cargo.toml");
  if (fileNames.has("go.mod")) confirm("Go modules", "go.mod");
  if (fileNames.has("gemfile")) confirm("Bundler (Ruby)", "Gemfile");
  if (fileNames.has("composer.json")) confirm("Composer (PHP)", "composer.json");
  if (
    fileNames.has("dockerfile") ||
    fileNames.has("docker-compose.yml") ||
    fileNames.has("docker-compose.yaml")
  )
    confirm("Docker", "Dockerfile / docker-compose");
  if (fileNames.has("makefile")) confirm("Make", "Makefile");
  if (fileNames.has("tox.ini")) confirm("tox", "tox.ini");
  if (treePaths.some((path) => /^\.github\/workflows\/.+\.ya?ml$/.test(path)))
    confirm("GitHub Actions", ".github/workflows");
  if (treePaths.some((path) => /\.tf$/.test(path))) confirm("Terraform", "*.tf files");
  if (treePaths.some((path) => /\.ipynb$/.test(path)))
    confirm("Jupyter notebooks", "*.ipynb files");
  if (fileNames.has("tsconfig.json")) infer("TypeScript", "tsconfig.json");
  if (fileNames.has("vite.config.ts") || fileNames.has("vite.config.js"))
    infer("Vite", "Vite configuration file");
  if (fileNames.has("pytest.ini") || fileNames.has("conftest.py"))
    infer("pytest", "pytest configuration file");

  return {
    confirmed: [...confirmed.entries()].map(([name, source]) => ({
      name,
      source,
      category: categorize(name),
    })),
    inferred: [...inferred.entries()].map(([name, source]) => ({
      name,
      source,
      category: categorize(name),
    })),
  };
}

/* ---------------------------------------------------------------------------------------------- Run info */

/** Commands from README code blocks under install/usage/run headings, plus package.json scripts and entry points. */
function extractRunInfo(files, readme) {
  const commands = [];
  if (readme) {
    const lines = readme.content.split(/\r?\n/);
    let relevant = false;
    let inFence = false;
    let block = [];
    for (const line of lines) {
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      if (!inFence && heading) {
        relevant =
          /install|usage|getting started|quick ?start|run|setup|set up|development|build|how to/i.test(
            heading[1],
          );
        continue;
      }
      if (/^\s*```/.test(line)) {
        if (inFence) {
          if (relevant && block.length)
            commands.push(block.slice(0, 6).map((entry) => entry.slice(0, 110)));
          block = [];
        }
        inFence = !inFence;
        continue;
      }
      if (inFence && relevant && line.trim() && !line.trim().startsWith("#"))
        block.push(line.replace(/^\s*[$>]\s*/, "").trimEnd());
    }
  }
  const scripts = {};
  for (const file of files.filter(
    (f) => basename(f.path).toLowerCase() === "package.json" && f.path.split("/").length <= 2,
  )) {
    try {
      Object.entries(JSON.parse(file.content).scripts || {}).forEach(([name, command]) => {
        if (/^(dev|start|build|test|lint|serve|server|preview|typecheck)/.test(name))
          scripts[`${file.path.includes("/") ? file.path.split("/")[0] + ": " : ""}${name}`] =
            String(command).slice(0, 90);
      });
    } catch {
      // ignore malformed manifests
    }
  }
  const entryPoints = files
    .filter(
      (file) =>
        /(^|\/)(index|main|app|server|cli|__main__|manage|application|start)\.[a-z]+$/i.test(
          file.path,
        ) &&
        file.path.split("/").length <= 3 &&
        CODE_EXTENSION.test(file.path) &&
        classifyFileRole(file) === "application",
    )
    .map((file) => file.path)
    .slice(0, 6);
  return { commands: commands.slice(0, 3), scripts, entryPoints };
}

/* ---------------------------------------------------------------------------------------------- Evidence */

function humanize(text) {
  return text
    .replace(/\.[^.]+$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function capitalize(text) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

function publicSymbols(signal) {
  return [...signal.classes, ...signal.functions]
    .filter((name) => !name.startsWith("_") && name.length > 1)
    .slice(0, 8);
}

function distinctiveWords(title) {
  const stop = new Set([
    "and",
    "the",
    "for",
    "with",
    "from",
    "that",
    "this",
    "your",
    "can",
    "all",
    "any",
    "are",
    "support",
    "supports",
    "based",
    "easy",
    "simple",
    "fast",
    "using",
    "built",
    "into",
    "more",
    "like",
    "also",
    "ability",
    "allows",
    "users",
    "user",
  ]);
  const stem = (word) =>
    word.length > 6 && /(ing|ion)$/.test(word)
      ? word.slice(0, -3)
      : word.length > 4 && word.endsWith("s")
        ? word.slice(0, -1)
        : word;
  return [
    ...new Set(
      title
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 4 && !stop.has(word))
        .map(stem),
    ),
  ].slice(0, 4);
}

function extractProjectEvidence(files, tree = []) {
  const readme =
    [...files]
      .filter((file) => /^readme(\.[a-z]+)?$/i.test(basename(file.path)))
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0] ||
    files.find((file) => /readme/i.test(file.path));
  const roleOf = new Map(files.map((file) => [file.path, classifyFileRole(file)]));
  const signals = new Map(files.map((file) => [file.path, extractSourceSignals(file)]));
  const applicationFiles = files.filter(
    (file) =>
      (roleOf.get(file.path) === "application" && CODE_EXTENSION.test(file.path)) ||
      (roleOf.get(file.path) === "application" && FRONTEND_EXTENSION.test(file.path)),
  );
  const testFiles = files.filter(
    (file) => roleOf.get(file.path) === "test-or-fixture" && CODE_EXTENSION.test(file.path),
  );
  const exampleFiles = files.filter(
    (file) => roleOf.get(file.path) === "example" && CODE_EXTENSION.test(file.path),
  );

  const serverEndpoints = (file) =>
    signals.get(file.path).endpoints.filter((endpoint) => !endpoint.startsWith("CLIENT"));
  const routeFiles = applicationFiles.filter((file) => serverEndpoints(file).length > 0);
  const clientRouteFiles = applicationFiles.filter((file) => signals.get(file.path).clientRoutes);
  const controllerFiles = applicationFiles.filter((file) =>
    /(^|\/)controllers?\/|controller\.[a-z]+$/i.test(file.path),
  );
  const modelFiles = applicationFiles.filter(
    (file) =>
      /(^|\/)(models?|schemas?|entities|migrations?)(\/|\.[a-z]+$)/i.test(file.path) ||
      /\b(mongoose\.model|sequelize\.define|@Entity|models\.Model|db\.Model|declarative_base|CREATE\s+TABLE|prisma\.|createTable)\b/i.test(
        file.content,
      ),
  );
  const hasFrontendFramework = files.some(
    (file) =>
      basename(file.path).toLowerCase() === "package.json" &&
      /"(react|vue|svelte|@angular\/core|next|nuxt|solid-js|preact)"/.test(file.content),
  );
  const frontendFiles = applicationFiles.filter(
    (file) =>
      /\.(html|css|scss|sass|less|vue|svelte)$/i.test(file.path) ||
      (/\.(jsx|tsx)$/i.test(file.path) &&
        (hasFrontendFramework || FRONTEND_DIRECTORY.test(file.path))) ||
      (/\.(js|ts|mjs)$/i.test(file.path) &&
        FRONTEND_DIRECTORY.test(file.path) &&
        !/(^|\/)(server|backend|api)\//i.test(file.path)),
  );
  const pageFiles = frontendFiles.filter(
    (file) =>
      /(^|\/)(page|layout)\.(html|jsx|tsx|js|ts|vue|svelte)$/i.test(file.path) ||
      /(^|\/)pages?\//i.test(file.path) ||
      /\.html$/i.test(file.path) ||
      signals.get(file.path).clientRoutes,
  );
  const databaseFiles = applicationFiles.filter(
    (file) =>
      DB_IMPORT.test(file.content) &&
      /\b(import|require|from|use|using)\b[^\n]{0,80}\b(mysql2?|pg|postgres|psycopg2?|sqlite3?|better-sqlite3|mongodb|mongoose|sequelize|prisma|typeorm|drizzle|knex|sqlalchemy|peewee|asyncpg|redis|ioredis|gorm|sqlx|diesel|firebase|supabase)\b/i.test(
        file.content,
      ),
  );

  const features = [];
  const seen = new Set();
  const addFeature = (title, evidencePaths, detail, status = "UNVERIFIED", summary = "") => {
    const key = title.toLowerCase();
    if (!title || seen.has(key) || features.length >= 18) return;
    seen.add(key);
    features.push({
      title,
      evidence: [...new Set(evidencePaths)].slice(0, 4),
      detail,
      status,
      summary,
    });
  };

  // 1. Features declared in the README, cross-checked against the inspected source.
  const documented = extractReadmeFeatures(readme);
  const sourceText = applicationFiles.map((file) => file.content.toLowerCase());
  for (const item of documented.features.slice(0, 8)) {
    const words = distinctiveWords(item.title);
    const matching = words.length
      ? applicationFiles.filter(
          (file, index) =>
            words.filter(
              (word) => sourceText[index].includes(word) || file.path.toLowerCase().includes(word),
            ).length >= Math.min(2, words.length),
        )
      : [];
    addFeature(
      item.title,
      [readme?.path, ...matching.slice(0, 3).map((file) => file.path)].filter(Boolean),
      matching.length
        ? `Declared in the README${item.detail ? ` (${item.detail})` : ""}. Related terms also appear in ${matching
            .slice(0, 3)
            .map((file) => file.path)
            .join(", ")}; the full behavior was not traced.`
        : `Declared in the README${item.detail ? ` (${item.detail})` : ""}; no matching implementation was found in the inspected files.`,
      matching.length ? "PARTIALLY IMPLEMENTED" : "PLANNED / DOCUMENTED ONLY",
      item.detail || "",
    );
  }

  // 2. HTTP API surface declared in source.
  for (const route of routeFiles) {
    const endpoints = serverEndpoints(route);
    const parent = route.path.split("/").slice(-2, -1)[0] || "";
    let name = humanize(basename(route.path))
      .replace(/\b(routes?|router|controllers?|api|index|main|server|app)\b/gi, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!name)
      name = /^(src|server|backend|routes?|api|lib|app)$/i.test(parent) ? "" : humanize(parent);
    const title = name ? `${capitalize(name)} API` : `HTTP API (${basename(route.path)})`;
    addFeature(
      title,
      [
        route.path,
        ...controllerFiles
          .filter(
            (file) =>
              name && file.path.toLowerCase().includes(name.replace(/\s+/g, "").toLowerCase()),
          )
          .map((file) => file.path),
      ],
      `Source declares ${endpoints.length} endpoint(s): ${endpoints.slice(0, 5).join(", ")}${endpoints.length > 5 ? ", ..." : ""}.`,
      signals.get(route.path).mock ? "PARTIALLY IMPLEMENTED" : "IMPLEMENTED",
    );
  }

  // 3. Frontend pages / routes.
  if (pageFiles.length) {
    const names = pageFiles
      .map((file) =>
        /^(index|page|layout|_?_?root)$/i.test(basename(file.path).replace(/\.[^.]+$/, ""))
          ? humanize(file.path.split("/").slice(-2, -1)[0] || "home")
          : humanize(basename(file.path)),
      )
      .filter(Boolean);
    addFeature(
      `Frontend pages and routes (${pageFiles.length})`,
      pageFiles.map((file) => file.path),
      `Browser-facing page or route sources were inspected: ${[...new Set(names)].slice(0, 8).join(", ")}.`,
      "IMPLEMENTED",
    );
  }
  const componentFiles = frontendFiles.filter(
    (file) => /(^|\/)components?\//i.test(file.path) && !/(^|\/)components?\/ui\//i.test(file.path),
  );
  if (componentFiles.length >= 2) {
    addFeature(
      "UI components",
      componentFiles.map((file) => file.path),
      `${componentFiles.length} application component file(s) inspected outside any generic UI-kit folder.`,
      "IMPLEMENTED",
    );
  }

  // 4. Core modules: group application source by its first meaningful directory.
  const moduleGroups = new Map();
  for (const file of applicationFiles.filter(
    (f) => CODE_EXTENSION.test(f.path) && !routeFiles.includes(f) && !pageFiles.includes(f),
  )) {
    const parts = file.path.split("/");
    const directories = parts
      .slice(0, -1)
      .filter(
        (part) => !/^(src|lib|app|source|main|java|kotlin|python|pkg|internal|cmd)$/i.test(part),
      );
    const key = directories[0] || (parts.length > 1 ? parts[0] : "(root)");
    if (!moduleGroups.has(key)) moduleGroups.set(key, []);
    moduleGroups.get(key).push(file);
  }
  const modules = [...moduleGroups.entries()]
    .filter(([, group]) => group.length >= 1)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, 6);
  for (const [key, group] of modules) {
    const symbols = [
      ...new Set(group.flatMap((file) => publicSymbols(signals.get(file.path)))),
    ].slice(0, 10);
    const label =
      key === "(root)"
        ? "Root-level source"
        : `${capitalize(humanize(key) || key.replace(/^[._]+/, "") || "misc")} module`;
    addFeature(
      label,
      group.map((file) => file.path),
      `${group.length} source file(s) inspected${symbols.length ? `; notable definitions: ${symbols.join(", ")}` : ""}.`,
      symbols.length || group.length ? "IMPLEMENTED" : "UNVERIFIED",
    );
  }

  // 5. Tests, examples, data, build/deploy.
  if (testFiles.length) {
    addFeature(
      "Automated tests",
      testFiles.map((file) => file.path),
      `${testFiles.length} test file(s) inspected, e.g. ${testFiles
        .slice(0, 3)
        .map((file) => basename(file.path))
        .join(", ")}.`,
      "IMPLEMENTED",
    );
  }
  if (exampleFiles.length) {
    addFeature(
      "Usage examples",
      exampleFiles.map((file) => file.path),
      `${exampleFiles.length} example source file(s) inspected; examples illustrate usage and are not counted as application features.`,
      "IMPLEMENTED",
    );
  }
  const dataFiles = files.filter((file) => artifactKind(file) === "data");
  if (dataFiles.length) {
    const previews = dataFiles
      .slice(0, 4)
      .map(
        (file) =>
          `${file.path}${/\.(csv|tsv|jsonl|ndjson)$/i.test(file.path) ? ` (${file.content.split(/\r?\n/)[0].slice(0, 80)})` : ""}`,
      );
    addFeature(
      "Repository data assets",
      dataFiles.map((file) => file.path),
      `${dataFiles.length} data file(s) inspected: ${previews.join("; ")}.`,
      "IMPLEMENTED",
    );
  }
  const deployFiles = files.filter(
    (file) =>
      /(^|\/)(dockerfile|docker-compose\.ya?ml|makefile)$/i.test(file.path) ||
      /^\.github\/workflows\/.+\.ya?ml$/.test(file.path),
  );
  if (deployFiles.length) {
    addFeature(
      "Build, CI and deployment configuration",
      deployFiles.map((file) => file.path),
      `Found ${deployFiles
        .map((file) => basename(file.path))
        .slice(0, 5)
        .join(", ")}.`,
      "IMPLEMENTED",
    );
  }

  const implementationEvidence = files
    .filter((file) => roleOf.get(file.path) !== "documentation")
    .map((file) => ({ path: file.path, ...signals.get(file.path) }))
    .filter(
      (item) =>
        item.endpoints.length ||
        item.functions.length ||
        item.classes.length ||
        item.sql.length ||
        item.auth ||
        item.uploads ||
        item.validation ||
        item.externalCalls,
    );

  const codeFiles = files.filter(
    (file) => artifactKind(file) === "code" && CODE_EXTENSION.test(file.path),
  );
  const planned = documented.planned.map((item) => item.title);

  return {
    readmePurpose: extractProjectDescription(readme, files),
    projectDescription: extractProjectDescription(readme, files),
    features,
    planned: planned.slice(0, 8),
    routeFiles: routeFiles.map((file) => file.path),
    clientRouteFiles: clientRouteFiles.map((file) => file.path),
    controllerFiles: controllerFiles.map((file) => file.path),
    modelFiles: modelFiles.map((file) => file.path),
    frontendFiles: frontendFiles.map((file) => file.path),
    pageFiles: pageFiles.map((file) => file.path),
    testFiles: testFiles.map((file) => file.path),
    artifactCounts: {
      code: codeFiles.length,
      data: dataFiles.length,
      documentation: files.filter((file) => artifactKind(file) === "documentation").length,
      infrastructure: files.filter((file) => artifactKind(file) === "infrastructure").length,
    },
    repositoryType: null,
    implementationEvidence,
    architecture: {
      frontend: frontendFiles.length > 0,
      backend: routeFiles.length > 0 || controllerFiles.length > 0,
      database: modelFiles.length > 0 || databaseFiles.length > 0,
    },
    modules: modules.map(([key, group]) => ({ name: key, files: group.map((file) => file.path) })),
    run: extractRunInfo(files, readme),
  };
}

/* ---------------------------------------------------------------------------------------------- Analysis */

function constrainAnalysisToEvidence(analysis, evidence, files) {
  const validPaths = new Set(files.map((file) => file.path));
  const implementationPaths = new Set(evidence.implementationEvidence.map((item) => item.path));
  const isDocumentation = (path) =>
    DOCUMENTATION_EXTENSIONS.has(extensionOf(path)) || /(^|\/)(readme|docs?)(\/|\.|$)/i.test(path);

  return {
    ...analysis,
    features: analysis.features.map((feature) => {
      const evidencePaths = feature.evidence.filter((path) => validPaths.has(path));
      const implementation = feature.implementation.filter((item) => validPaths.has(item.path));
      const hasSourceEvidence =
        evidencePaths.some((path) => !isDocumentation(path)) ||
        implementation.some((item) => implementationPaths.has(item.path));
      let status = feature.status;
      if (!hasSourceEvidence && (status === "IMPLEMENTED" || status === "PARTIALLY IMPLEMENTED")) {
        status = evidencePaths.length ? "PLANNED / DOCUMENTED ONLY" : "UNVERIFIED";
      }
      return {
        ...feature,
        status,
        evidence: evidencePaths,
        implementation,
        workflow: hasSourceEvidence ? feature.workflow : [],
      };
    }),
  };
}

function buildArchitectureNarrative(evidence, technologies) {
  const parts = [];
  const type = evidence.repositoryType || "General software repository";
  parts.push(`${type}.`);
  const layers = [];
  if (evidence.architecture.frontend)
    layers.push(
      `a client layer (${evidence.pageFiles.length || evidence.frontendFiles.length} page/UI files)`,
    );
  if (evidence.architecture.backend)
    layers.push(`a server layer (${evidence.routeFiles.length} file(s) declaring HTTP endpoints)`);
  if (evidence.architecture.database) layers.push("a persistence layer");
  if (layers.length) parts.push(`The inspected source shows ${layers.join(", ")}.`);
  else if (evidence.modules.length)
    parts.push(
      `Source is organized into ${evidence.modules.length} main module group(s): ${evidence.modules
        .slice(0, 5)
        .map((module) => `${module.name} (${module.files.length} files)`)
        .join(", ")}.`,
    );
  if (evidence.testFiles.length)
    parts.push(`${evidence.testFiles.length} test file(s) accompany the source.`);
  const stack = technologies.confirmed.map((tech) => tech.name).slice(0, 6);
  if (stack.length) parts.push(`Confirmed technologies include ${stack.join(", ")}.`);
  return parts.join(" ");
}

function buildDeterministicAnalysis(evidence, technologies, fileCount, skippedCount) {
  const signals = evidence.implementationEvidence;
  const notes = [
    `The report inspected ${signals.length} files with extractable implementation signals.`,
  ];
  if (evidence.architecture.frontend) notes.push("Client-facing source was found and reviewed.");
  if (evidence.architecture.backend)
    notes.push(`${evidence.routeFiles.length} file(s) declaring HTTP endpoints were identified.`);
  if (evidence.architecture.database)
    notes.push("Database, model, schema, or persistence evidence was found.");
  if (!evidence.architecture.frontend && !evidence.architecture.backend)
    notes.push(
      "No client/server boundary was found, which is typical for libraries, CLIs, and collections.",
    );
  const advanced = [];
  if (signals.some((item) => item.externalCalls))
    advanced.push(
      "External service or HTTP call syntax was detected in source; the specific provider behavior is limited to the referenced files.",
    );
  if (signals.some((item) => item.auth))
    advanced.push(
      "Authentication or session-related code was detected; authorization guarantees require review of the complete request path.",
    );
  if (signals.some((item) => item.uploads))
    advanced.push("Upload or media-handling syntax was detected in source.");
  if (signals.some((item) => item.mock))
    advanced.push(
      "Mock, fixture, sample, or placeholder data indicators were detected; affected flows are not treated as fully live integrations.",
    );
  const limitations = [
    `The report inspected ${Math.max(fileCount - skippedCount, 0)} selected files and skipped or could not load ${skippedCount} of ${fileCount} repository files.`,
    "Pattern-based evidence extraction may miss framework-specific conventions that are not represented by recognizable source syntax.",
  ];
  if (!evidence.architecture.database)
    limitations.push(
      "No database implementation was verified, so persistence claims are not made.",
    );
  return {
    problemStatement: evidence.projectDescription,
    objectives: [],
    architecture: buildArchitectureNarrative(evidence, technologies),
    communication:
      evidence.architecture.frontend && evidence.architecture.backend
        ? `The client calls the server over HTTP${signals.some((item) => item.endpoints.some((endpoint) => endpoint.startsWith("CLIENT"))) ? " (client request URLs were found in source)" : ""}; the server declares ${evidence.routeFiles.length} endpoint-bearing file(s).`
        : evidence.architecture.backend
          ? "The service exposes HTTP endpoints; no first-party client was verified in the inspected files."
          : "No client/server communication boundary was verified; components interact through in-process imports and calls.",
    features: [],
    workflows: [],
    advancedFeatures: advanced,
    technicalAnalysis: notes,
    limitations,
    futureScope: skippedCount
      ? ["Review the skipped or unavailable source files before making completeness claims."]
      : [],
    conclusion: `The repository documentation is grounded in ${technologies.confirmed.length + technologies.inferred.length} detected technology signals and source evidence rather than filenames alone.`,
  };
}

module.exports = {
  cleanReadmeMarkdown,
  extractProjectDescription,
  extractReadmeFeatures,
  extractSourceSignals,
  artifactKind,
  classifyFileRole,
  classifyRepositoryType,
  detectTechnologies,
  extractProjectEvidence,
  constrainAnalysisToEvidence,
  buildDeterministicAnalysis,
  safeText,
  extensionOf,
};
