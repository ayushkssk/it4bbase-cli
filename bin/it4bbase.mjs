#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import readline from 'node:readline/promises';

const VERSION = '1.2.4';
const DEFAULT_ENDPOINT = 'https://base.it4b.in/v1';
const CONFIG_DIR = path.join(os.homedir(), '.it4bbase');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const PROJECT_CONFIG = path.join(process.cwd(), 'it4bbase.json');

function loadGlobalConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return { endpoint: DEFAULT_ENDPOINT };
  }
}

function saveGlobalConfig(cfg) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else if (arg === '-v') {
      flags.version = true;
    } else if (arg === '-h') {
      flags.help = true;
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

async function promptText(question, hidden = false) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (!hidden) {
    const ans = await rl.question(question);
    rl.close();
    return ans.trim();
  }
  // Minimal masked input for password
  process.stdout.write(question);
  return await new Promise((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    if (stdin.isTTY) stdin.setRawMode(true);
    let input = '';
    const onData = (ch) => {
      const s = ch.toString('utf8');
      if (s === '\r' || s === '\n' || s === '\u0004') {
        if (stdin.isTTY) stdin.setRawMode(wasRaw);
        stdin.removeListener('data', onData);
        rl.close();
        process.stdout.write('\n');
        resolve(input);
      } else if (s === '\u0003') {
        process.exit(130);
      } else if (s === '\u007f' || s === '\b') {
        input = input.slice(0, -1);
      } else {
        input += s;
      }
    };
    stdin.on('data', onData);
  });
}

async function apiRequest(endpoint, apiPath, options = {}, sessionCookie = null, projectId = 'console') {
  const url = `${endpoint.replace(/\/$/, '')}${apiPath}`;
  const headers = {
    'X-Appwrite-Project': projectId,
    ...(projectId !== 'console' ? { 'X-Appwrite-Mode': 'admin' } : {}),
    ...(options.headers || {}),
  };
  if (sessionCookie) {
    headers['Cookie'] = sessionCookie;
  }
  const res = await fetch(url, { ...options, headers });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { message: text };
  }
  return { ok: res.ok, status: res.status, headers: res.headers, data };
}

function printHelp() {
  console.log(`IT4BBase CLI v${VERSION} — Self-hosted BaaS & Sites CLI (${DEFAULT_ENDPOINT})

Usage:
  it4bbase <command> [options]

Commands:
  login                    Sign in to your IT4BBase account
  logout                   Sign out and clear local session
  whoami                   Show currently signed-in account
  projects                 List all projects in your IT4BBase account
  sites [projectId]        List sites in a project
  create-site [projectId]  Create a new site in an IT4BBase project
  init [projectId]         Initialize it4bbase.json in the current project
  deploy                   Build and deploy the current site to IT4BBase
  status                   Check IT4BBase server health & version

Options:
  -v, --version   Show CLI version
  -h, --help      Show help
`);
}

async function cmdStatus(endpoint) {
  const res = await apiRequest(endpoint, '/health/version');
  if (!res.ok) {
    console.error(`✗ Error (${res.status}): ${res.data?.message || 'Unable to reach server'}`);
    process.exit(1);
  }
  console.log(`✓ IT4BBase Online (${endpoint}) — Engine v${res.data.version}`);
}

async function cmdLogin(flags) {
  const cfg = loadGlobalConfig();
  const endpoint = flags.endpoint || cfg.endpoint || DEFAULT_ENDPOINT;
  const email = flags.email || (await promptText('Email: '));
  const password = flags.password || (await promptText('Password: ', true));

  const res = await apiRequest(endpoint, '/account/sessions/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });

  if (!res.ok) {
    console.error(`✗ Login failed (${res.status}): ${res.data?.message || 'Server error'}`);
    process.exit(1);
  }

  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  let cookieHeader = setCookie.map((c) => c.split(';')[0]).join('; ');
  if (!cookieHeader && res.headers.get('set-cookie')) {
    cookieHeader = res.headers.get('set-cookie').split(',')[0].split(';')[0];
  }
  if (!cookieHeader && res.headers.get('x-fallback-cookies')) {
    const parsed = JSON.parse(res.headers.get('x-fallback-cookies'));
    cookieHeader = Object.entries(parsed).map(([k, v]) => `${k}=${v}`).join('; ');
  }

  saveGlobalConfig({
    endpoint,
    email,
    userId: res.data.userId,
    sessionId: res.data.$id,
    cookie: cookieHeader,
    updatedAt: new Date().toISOString(),
  });
  console.log(`✓ Signed in as ${email} on ${endpoint}`);
}

async function cmdWhoami() {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  const res = await apiRequest(cfg.endpoint || DEFAULT_ENDPOINT, '/account', {}, cfg.cookie);
  if (!res.ok) {
    console.error(`✗ Session invalid (${res.status}). Run: it4bbase login`);
    process.exit(1);
  }
  console.log(`✓ ${res.data.name || res.data.email} (${res.data.email}) — ${cfg.endpoint}`);
}

async function cmdLogout() {
  const cfg = loadGlobalConfig();
  if (cfg.cookie) {
    await apiRequest(cfg.endpoint || DEFAULT_ENDPOINT, '/account/sessions/current', { method: 'DELETE' }, cfg.cookie).catch(() => { });
  }
  saveGlobalConfig({ endpoint: cfg.endpoint || DEFAULT_ENDPOINT });
  console.log('✓ Signed out from IT4BBase.');
}

async function cmdProjects() {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  const res = await apiRequest(cfg.endpoint || DEFAULT_ENDPOINT, '/projects', {}, cfg.cookie);
  if (!res.ok) {
    console.error(`✗ Failed to list projects (${res.status}): ${res.data?.message || 'Server error'}`);
    process.exit(1);
  }
  const list = res.data.projects || [];
  if (list.length === 0) {
    console.log('No projects found.');
    return;
  }
  console.log(`Projects (${list.length}):`);
  for (const p of list) {
    console.log(`  • ${p.$id}  (${p.name || 'Unnamed'})`);
  }
}

async function cmdSites(positional, flags) {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  let projectId = flags.project || positional[1];
  if (!projectId && fs.existsSync(PROJECT_CONFIG)) {
    projectId = JSON.parse(fs.readFileSync(PROJECT_CONFIG, 'utf8')).projectId;
  }
  if (!projectId) {
    projectId = await promptText('IT4BBase Project ID: ');
  }
  const res = await apiRequest(cfg.endpoint || DEFAULT_ENDPOINT, '/sites', {}, cfg.cookie, projectId);
  if (!res.ok) {
    console.error(`✗ Failed to list sites (${res.status}): ${res.data?.message || 'Server error'}`);
    process.exit(1);
  }
  const list = res.data.sites || [];
  if (list.length === 0) {
    console.log(`No sites found in project '${projectId}'.`);
    return;
  }
  console.log(`Sites in ${projectId} (${list.length}):`);
  for (const s of list) {
    console.log(`  • ${s.$id}  (${s.name || 'Unnamed'} — ${s.framework || 'static'})`);
  }
}

async function cmdCreateSite(positional, flags) {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  const projectId = flags.project || positional[1] || (await promptText('IT4BBase Project ID: '));
  const siteId = flags.site || flags.id || (await promptText('New Site ID (e.g. my-web-app): '));
  const name = flags.name || (await promptText(`Site Name [${siteId}]: `)) || siteId;
  const framework = flags.framework || 'other';
  const buildRuntime = flags.runtime || 'node-22';
  const adapter = flags.adapter || 'static';
  const fallbackFile = flags.fallback !== undefined ? flags.fallback : 'index.html';
  const outputDirectory = flags['output-dir'] || '.';

  const res = await apiRequest(
    cfg.endpoint || DEFAULT_ENDPOINT,
    '/sites',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteId,
        name,
        framework,
        buildRuntime,
        adapter,
        fallbackFile,
        outputDirectory,
      }),
    },
    cfg.cookie,
    projectId
  );

  if (!res.ok) {
    console.error(`✗ Failed to create site (${res.status}): ${res.data?.message || 'Server error'}`);
    process.exit(1);
  }
  console.log(`✓ Created site '${res.data.$id}' (${res.data.name}) in project '${projectId}'`);
}

async function cmdInit(positional, flags) {
  const projectId = flags.project || positional[1] || (await promptText('IT4BBase Project ID (e.g. jrcshreem-pvt-ltd): '));
  const siteId = flags.site || (await promptText('IT4BBase Site ID (from Console -> Sites): '));
  const buildCommand = flags.build || (await promptText('Build command [npm run build]: ')) || 'npm run build';
  const outputDir = flags.output || (await promptText('Output directory [dist]: ')) || 'dist';

  const doc = { projectId, siteId, buildCommand, outputDir };
  fs.writeFileSync(PROJECT_CONFIG, JSON.stringify(doc, null, 2) + '\n');
  console.log(`✓ Created ${path.basename(PROJECT_CONFIG)} for ${projectId}. Run 'it4bbase deploy' to deploy.`);
}

async function cmdDeploy(flags) {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  if (!fs.existsSync(PROJECT_CONFIG)) {
    console.error('✗ Missing it4bbase.json. Run: it4bbase init');
    process.exit(1);
  }
  const proj = JSON.parse(fs.readFileSync(PROJECT_CONFIG, 'utf8'));
  const endpoint = cfg.endpoint || DEFAULT_ENDPOINT;

  if (!flags['skip-build'] && proj.buildCommand) {
    console.log(`▸ Building: ${proj.buildCommand}`);
    execSync(proj.buildCommand, { stdio: 'inherit' });
  }

  const outPath = path.resolve(process.cwd(), proj.outputDir || 'dist');
  if (!fs.existsSync(outPath)) {
    console.error(`✗ Output directory not found: ${outPath}`);
    process.exit(1);
  }

  const tmpTar = path.join(os.tmpdir(), `it4bbase-${Date.now()}.tar.gz`);
  try {
    console.log(`▸ Packaging ${proj.outputDir || 'dist'}...`);
    execSync(`tar -czf "${tmpTar}" -C "${outPath}" .`, { stdio: 'inherit' });

    const buf = fs.readFileSync(tmpTar);
    const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB Appwrite chunk size
    const totalSize = buf.length;
    const totalChunks = Math.ceil(totalSize / CHUNK_SIZE);
    let deploymentId = '';
    let lastRes = null;

    console.log(`▸ Uploading deployment to ${endpoint} (site: ${proj.siteId}, ${(totalSize / 1024 / 1024).toFixed(1)} MB)...`);
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, totalSize);
      const chunk = buf.subarray(start, end);

      const form = new FormData();
      form.append('code', new Blob([chunk], { type: 'application/gzip' }), 'code.tar.gz');
      form.append('activate', 'true');

      const headers = {};
      if (totalChunks > 1) {
        headers['Content-Range'] = `bytes ${start}-${end - 1}/${totalSize}`;
        if (deploymentId) headers['X-Appwrite-ID'] = deploymentId;
      }

      lastRes = await apiRequest(
        endpoint,
        `/sites/${encodeURIComponent(proj.siteId)}/deployments`,
        { method: 'POST', body: form, headers },
        cfg.cookie,
        proj.projectId
      );

      if (!lastRes.ok) {
        console.error(`✗ Deploy failed (${lastRes.status}): ${lastRes.data?.message || 'Server error'}`);
        process.exit(1);
      }
      if (!deploymentId && lastRes.data?.$id) {
        deploymentId = lastRes.data.$id;
      }
      if (totalChunks > 1) {
        process.stdout.write(`  Uploaded chunk ${i + 1}/${totalChunks}\r`);
      }
    }
    if (totalChunks > 1) process.stdout.write('\n');
    const depId = lastRes.data.$id;
    let depStatus = lastRes.data.status;
    process.stdout.write(`▸ Waiting for deployment ${depId} to go live...`);
    for (let attempt = 0; attempt < 40 && depStatus !== 'ready' && depStatus !== 'failed'; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      const checkRes = await apiRequest(
        endpoint,
        `/sites/${encodeURIComponent(proj.siteId)}/deployments/${encodeURIComponent(depId)}`,
        {},
        cfg.cookie,
        proj.projectId
      ).catch(() => null);
      if (checkRes?.ok && checkRes.data?.status) {
        depStatus = checkRes.data.status;
      }
    }
    process.stdout.write('\n');

    if (depStatus === 'failed') {
      console.error(`✗ Deployment ${depId} failed on server.`);
      process.exit(1);
    }

    console.log(`\n✔ Deploy complete! (${depId} — ${depStatus})\n`);
    const consoleBase = endpoint.replace(/\/v1\/?$/, '');
    console.log(`Project Console: ${consoleBase}/projects/${encodeURIComponent(proj.projectId)}/overview`);
    const rulesRes = await apiRequest(
      endpoint,
      `/proxy/rules?queries[]=${encodeURIComponent(JSON.stringify({ method: 'equal', attribute: 'deploymentResourceId', values: [proj.siteId] }))}`,
      {},
      cfg.cookie,
      proj.projectId
    ).catch(() => null);
    const rules = rulesRes?.ok ? rulesRes.data?.rules || [] : [];
      const previewRule = rules.find((r) => r.deploymentId === depId && r.trigger === 'deployment')
        || rules.find((r) => r.deploymentId === depId)
        || rules[0];
      if (previewRule?.domain) {
        console.log(`Hosting URL: https://${previewRule.domain}`);
      }
        const customDomains = rules.filter((r) => r.domain && r.domain !== previewRule?.domain && r.trigger === 'manual');
        for (const d of customDomains) {
          console.log(`Domain URL:  https://${d.domain}`);
        }
      } finally {
        fs.rmSync(tmpTar, { force: true });
      }
    }

    const { flags, positional } = parseFlags(process.argv.slice(2));
    const cmd = positional[0];

    if (flags.version) {
      console.log(`it4bbase version ${VERSION}`);
      process.exit(0);
    }
    if (flags.help || !cmd) {
      printHelp();
      process.exit(0);
    }

    switch (cmd) {
      case 'status':
        await cmdStatus(flags.endpoint || loadGlobalConfig().endpoint || DEFAULT_ENDPOINT);
        break;
      case 'login':
        await cmdLogin(flags);
        break;
      case 'whoami':
        await cmdWhoami();
        break;
      case 'logout':
        await cmdLogout();
        break;
      case 'projects':
        await cmdProjects();
        break;
      case 'sites':
        await cmdSites(positional, flags);
        break;
      case 'create-site':
        await cmdCreateSite(positional, flags);
        break;
      case 'init':
        await cmdInit(positional, flags);
        break;
      case 'deploy':
        await cmdDeploy(flags);
        break;
      default:
        console.error(`✗ Unknown command: ${cmd}`);
        printHelp();
        process.exit(1);
    }
