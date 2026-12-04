# 🔍 LensRepo – Explore. Understand. Analyze.

LensRepo is an AI-powered GitHub repository analyzer that simplifies understanding unfamiliar codebases. It provides developers with a centralized platform to explore repositories, search source code, understand project architecture, identify technologies, and generate detailed technical reports.

Instead of manually navigating through hundreds of files, developers can simply enter a GitHub repository URL and let LensRepo analyze the codebase, extract meaningful insights, and answer questions using an AI-powered assistant with verified file and line references.

---
<img width="1672" height="941" alt="image" src="https://github.com/user-attachments/assets/c9ce9f49-2732-42c7-b992-43963a91917f" />


## 🌐 Live Demo

**Live Application:** [https://lensrepo.onrender.com/](https://lensrepo.onrender.com/)

**GitHub Repository:** [dev-repo-vision](https://github.com/HarshitaGupta-610/dev-repo-vision)

---

## ✨ Features

### 1. 📂 Repository Explorer
Explore GitHub repositories through an interactive file explorer. Browse folders, inspect source code, and navigate files with syntax highlighting and line numbers.

### 2. 🔎 Smart Code Search
Search repository file paths and source code to quickly locate functions, components, configurations, and important code elements.

### 3. 🤖 AI-Powered Lens Agent
Ask questions about a codebase in natural language. Get contextual answers with verified file and line references, powered by Groq.

### 4. 📊 Project Insights
Get a structured overview of any analyzed repository:
- Project health score with actionable checks.
- Programming language distribution.
- File and folder composition.
- Technology stack identification.
- Project entry points and run instructions.
- Largest files and repository statistics.

### 5. 📄 Technical PDF Reports
Generate downloadable technical reports covering:
- Project overview
- Technology stack
- System architecture
- Application workflow
- Repository structure
- Features and implementation
- Technical analysis

### 6. 🔗 Shareable Repository Links
Share repository analysis through direct URLs and revisit recently explored repositories.

---

## 🏗️ System Architecture

![LensRepo System Architecture](docs/screenshots/architecture.png)

LensRepo follows a client-server architecture integrated with external services for repository access, AI-powered analysis, and report generation.

The React frontend communicates with the Express backend through REST APIs. The backend retrieves repository information and source code using the GitHub API. Relevant code context is processed by the Lens Agent using Groq, while the analysis engine extracts project insights. PDFKit generates downloadable technical reports.

---

## ⚙️ How It Works

1. **Enter Repository URL** – Submit a GitHub repository link.
2. **Fetch Repository Data** – Retrieve repository metadata, folders, files, and source code.
3. **Analyze Codebase** – Identify technologies, project structure, and relevant code.
4. **Generate Insights** – Display project health, language statistics, and technology information.
5. **Ask AI & Generate Reports** – Get contextual answers and download a technical PDF report.

---

## 💻 Tech Stack

| Category | Technologies |
|---|---|
| Frontend | React 19, TypeScript, Tailwind CSS |
| Backend | Node.js, Express.js, REST APIs |
| AI Integration | Groq API, GPT-OSS models |
| Repository Integration | GitHub REST API |
| PDF Generation | PDFKit |
| Testing | Vitest, Node.js Test Runner |
| Containerization | Docker, Docker Compose |
| Deployment | Render |
| Version Control | Git, GitHub |

---

## 🔄 Technology Workflow

**User → React Frontend → Express Backend → GitHub API / Groq API → Analysis Engine → Insights & PDF Report**

- **GitHub API:** Retrieves repository metadata and source code.
- **Groq API:** Powers AI-based code understanding and question answering.
- **Analysis Engine:** Extracts project statistics and technical insights.
- **PDFKit:** Generates downloadable technical reports.
- **Docker & Render:** Support containerized deployment and hosting.

---

## 🔮 Future Scope

- Advanced dependency and vulnerability analysis.
- Interactive architecture and dependency visualizations.
- Multi-repository comparison.
- Pull request and commit-level analysis.
- Advanced code quality recommendations.
- Collaborative repository exploration.

---

### 🔍 LensRepo – Making Every Codebase Easier to Understand.
