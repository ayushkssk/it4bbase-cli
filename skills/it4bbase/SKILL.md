---
name: it4bbase
description: Create, build, and deploy websites and manage projects on self-hosted IT4BBase (https://base.it4b.in/v1) using the standalone `it4bbase` CLI (installed via Homebrew `ayushkssk/tap/it4bbase`). Use whenever the user asks to create a site, initialize, build, or deploy any web project on IT4BBase, or mentions `it4bbase` / `base.it4b.in`.
---

# IT4BBase CLI (`it4bbase`) Skill

Use the standalone **`it4bbase`** CLI (zero `appwrite` dependency) for everything from site creation to build and deployment on **IT4BBase** (`https://base.it4b.in/v1`).

- **Docs:** `https://base.it4b.in/docs/#cli`
- **CLI Repo:** `https://github.com/ayushkssk/it4bbase-cli`
- **Homebrew Tap:** `https://github.com/ayushkssk/homebrew-tap`

---

## 1. Install / Upgrade (macOS & Linux)

```bash
# First-time install
brew install ayushkssk/tap/it4bbase

# Upgrade to latest version
brew upgrade it4bbase

# Verify
it4bbase --version
it4bbase status
```

---

## 2. Authentication

```bash
it4bbase login     # Interactive email + password (or --email / --password / --endpoint)
it4bbase whoami    # Check current signed-in user
it4bbase logout    # Clear local session (~/.it4bbase/config.json)
```

---

## 3. End-to-End Workflow (Create → Init → Build → Deploy)

Always run all steps via the `it4bbase` CLI:

```bash
# 1. Inspect or create a project
it4bbase projects
it4bbase create-project <projectId> --name "<Project Name>"
it4bbase sites <projectId>

# 2. Create a new site (if one doesn't exist yet)
it4bbase create-site <projectId> --site <siteId> --name "<Site Name>"

# 3. Initialize it4bbase.json inside the web app directory (--full scaffolds DB, Storage & Functions)
cd <web-app-dir>
it4bbase init <projectId> --site <siteId> --build "<buildCommand>" --output "<outputDir>"

# 4. Deploy everything (or filter with --only hosting,database,storage,functions)
it4bbase deploy
it4bbase deploy --only hosting
it4bbase deploy --only database,storage
it4bbase deploy --skip-build
```

### Build & Output Presets by Tech Stack
- **Vite / React / Vue / Svelte:** `--build "npm run build" --output "dist"`
- **Create React App:** `--build "npm run build" --output "build"`
- **Next.js (`output: 'export'`):** `--build "npm run build" --output "out"`
- **Plain HTML / CSS / JS:** `--build "" --output "."`

---

## 4. Frontend `.env` Convention (No Firebase Config)

When configuring a Vite frontend for IT4BBase, use:

```env
VITE_APPWRITE_ENDPOINT=https://base.it4b.in/v1
VITE_APPWRITE_PROJECT_ID=<projectId>
```

---

## 5. Rules for the Agent

- **Never** tell the user to install `appwrite-cli` or run `appwrite ...` commands when `it4bbase` handles the task.
- **Always** prefer `it4bbase create-site`, `it4bbase init`, and `it4bbase deploy` over manual dashboard steps.
- If `it4bbase` is missing on a machine, install it via `brew install ayushkssk/tap/it4bbase`.
- After `it4bbase deploy`, report the **Deployment ID**, **Status**, and **Live URL** printed by the CLI.
