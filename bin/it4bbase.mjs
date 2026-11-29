#!/opt/homebrew/opt/node/bin/node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import readline from 'node:readline/promises';

const VERSION = '2.0.0';
const DEFAULT_ENDPOINT = 'https://base.it4b.in/v1';
const CONFIG_DIR = path.join(os.homedir(), '.it4bbase');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const PROJECT_CONFIG = path.join(process.cwd(), 'it4bbase.json');
const CHUNK_SIZE = 5 * 1024 * 1024; // 5MB Appwrite upload chunk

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

function requireAuth() {
  const cfg = loadGlobalConfig();
  if (!cfg.cookie) {
    console.error('✗ Not signed in. Run: it4bbase login');
    process.exit(1);
  }
  return cfg;
}

function parseFlags(args) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = args[i + 1];
        if (next && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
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

async function uploadTarballChunked(endpoint, apiPath, dirPath, extraFields, cookie, projectId, label) {
  const tmpTar = path.join(os.tmpdir(), `it4bbase-${Date.now()}-${Math.random().toString(36).slice(2)}.tar.gz`);
  try {
    execSync(`tar -czf "${tmpTar}" -C "${dirPath}" .`, { stdio: 'inherit' });
    const buf = fs.readFileSync(tmpTar);
    const totalSize = buf.length;
    const totalChunks = Math.max(1, Math.ceil(totalSize / CHUNK_SIZE));
    let resourceId = '';
    let lastRes = null;

    console.log(`▸ Uploading ${label} (${(totalSize / 1024 / 1024).toFixed(1)} MB)...`);
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, totalSize);
      const chunk = buf.subarray(start, end);

      const form = new FormData();
      form.append('code', new Blob([chunk], { type: 'application/gzip' }), 'code.tar.gz');
      for (const [k, v] of Object.entries(extraFields || {})) {
        form.append(k, String(v));
      }

      const headers = {};
      if (totalChunks > 1) {
        headers['Content-Range'] = `bytes ${start}-${end - 1}/${totalSize}`;
        if (resourceId) headers['X-Appwrite-ID'] = resourceId;
      }

      lastRes = await apiRequest(endpoint, apiPath, { method: 'POST', body: form, headers }, cookie, projectId);
      if (!lastRes.ok) {
        throw new Error(`Upload failed (${lastRes.status}): ${lastRes.data?.message || 'Server error'}`);
      }
      if (!resourceId && lastRes.data?.$id) resourceId = lastRes.data.$id;
      if (totalChunks > 1) process.stdout.write(`  Uploaded chunk ${i + 1}/${totalChunks}\r`);
    }
    if (totalChunks > 1) process.stdout.write('\n');
    return lastRes.data;
  } finally {
    fs.rmSync(tmpTar, { force: true });
  }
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
  create-project [id]      Create a new project in IT4BBase
  sites [projectId]        List sites in a project
  create-site [projectId]  Create a new site in an IT4BBase project
  init [projectId]         Initialize it4bbase.json in the current project
  deploy                   Deploy hosting, database (rules), storage (rules), and functions
  status                   Check IT4BBase server health & version

Deploy Flags:
  --only <targets>         Comma-separated: hosting,database,storage,functions
  --skip-build             Skip local buildCommand during hosting deploy

Options:
  -v, --version            Show CLI version
  -h, --help               Show help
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
  const cfg = requireAuth();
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
    await apiRequest(cfg.endpoint || DEFAULT_ENDPOINT, '/account/sessions/current', { method: 'DELETE' }, cfg.cookie).catch(() => {});
  }
  saveGlobalConfig({ endpoint: cfg.endpoint || DEFAULT_ENDPOINT });
  console.log('✓ Signed out from IT4BBase.');
}

async function cmdProjects() {
  const cfg = requireAuth();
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

async function cmdCreateProject(positional, flags) {
  const cfg = requireAuth();
  const endpoint = cfg.endpoint || DEFAULT_ENDPOINT;
  const projectId = flags.id || positional[1] || (await promptText('New Project ID (lowercase, hyphens, e.g. my-app): '));
  const name = flags.name || (await promptText(`Project Name [${projectId}]: `)) || projectId;

  let teamId = flags.team;
  if (!teamId) {
    const teamsRes = await apiRequest(endpoint, '/teams', {}, cfg.cookie);
    const teams = teamsRes.ok ? teamsRes.data?.teams || [] : [];
    if (teams.length > 0) {
      teamId = teams[0].$id;
    } else {
      const createTeam = await apiRequest(
        endpoint,
        '/teams',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ teamId: 'unique()', name: 'Default Team' }) },
        cfg.cookie
      );
      if (!createTeam.ok) {
        console.error(`✗ Failed to create default team (${createTeam.status}): ${createTeam.data?.message || 'Server error'}`);
        process.exit(1);
      }
      teamId = createTeam.data.$id;
    }
  }

  const body = { projectId, name, teamId };
  if (flags.region) body.region = flags.region;

  const res = await apiRequest(
    endpoint,
    '/projects',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    cfg.cookie
  );

  if (!res.ok) {
    console.error(`✗ Failed to create project (${res.status}): ${res.data?.message || 'Server error'}`);
    process.exit(1);
  }
  const consoleBase = endpoint.replace(/\/v1\/?$/, '');
  console.log(`✓ Created project '${res.data.$id}' (${res.data.name})`);
  console.log(`Project Console: ${consoleBase}/projects/${encodeURIComponent(res.data.$id)}/overview`);
}

async function cmdSites(positional, flags) {
  const cfg = requireAuth();
  let projectId = flags.project || positional[1];
  if (!projectId && fs.existsSync(PROJECT_CONFIG)) {
    projectId = JSON.parse(fs.readFileSync(PROJECT_CONFIG, 'utf8')).projectId;
  }
  if (!projectId) projectId = await promptText('IT4BBase Project ID: ');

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
  const cfg = requireAuth();
  const projectId = flags.project || positional[1] || (await promptText('IT4BBase Project ID: '));
  const siteId = flags.site || flags.id || (await promptText('New Site ID (e.g. my-web-app): '));
  const name = flags.name || (await promptText(`Site Name [${siteId}]: `)) || siteId;

  const res = await apiRequest(
    cfg.endpoint || DEFAULT_ENDPOINT,
    '/sites',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        siteId,
        name,
        framework: flags.framework || 'other',
        buildRuntime: flags.runtime || 'node-22',
        adapter: flags.adapter || 'static',
        fallbackFile: flags.fallback !== undefined ? flags.fallback : 'index.html',
        outputDirectory: flags['output-dir'] || '.',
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

  const endpoint = cfg.endpoint || DEFAULT_ENDPOINT;
  const host = new URL(endpoint).host;
  const defaultDomain = flags.domain || `${projectId}.${host}`;
  const domainRes = await apiRequest(
    endpoint,
    '/proxy/rules/site',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain: defaultDomain, siteId: res.data.$id }),
    },
    cfg.cookie,
    projectId
  ).catch(() => null);
  if (domainRes?.ok) {
    console.log(`✓ Attached default domain 'https://${defaultDomain}'`);
  }
}

async function cmdInit(positional, flags) {
  const projectId = flags.project || positional[1] || (await promptText('IT4BBase Project ID (e.g. jrcshreem-pvt-ltd): '));
  const siteId = flags.site || (await promptText('IT4BBase Site ID (leave blank to skip hosting): '));
  const buildCommand = siteId ? (flags.build !== undefined ? flags.build : ((await promptText('Build command [npm run build]: ')) || 'npm run build')) : '';
  const outputDir = siteId ? (flags.output || (await promptText('Output directory [dist]: ')) || 'dist') : '';

  const doc = { projectId };
  if (siteId) {
    doc.siteId = siteId;
    doc.buildCommand = buildCommand;
    doc.outputDir = outputDir;
  }
  if (flags.full) {
    doc.databases = [
      {
        databaseId: 'main_db',
        name: 'Main Database',
        tables: [
          {
            tableId: 'items',
            name: 'Items',
            rowSecurity: true,
            permissions: ['read("any")', 'create("users")', 'update("users")', 'delete("users")'],
            columns: [{ key: 'title', type: 'string', size: 255, required: true }],
            indexes: [],
          },
        ],
      },
    ];
    doc.storage = [
      {
        bucketId: 'main_storage',
        name: 'Main Storage',
        fileSecurity: true,
        enabled: true,
        maximumFileSize: 30000000,
        permissions: ['read("any")', 'create("users")', 'update("users")', 'delete("users")'],
      },
    ];
    doc.functions = [];
  }
  fs.writeFileSync(PROJECT_CONFIG, JSON.stringify(doc, null, 2) + '\n');
  console.log(`✓ Created ${path.basename(PROJECT_CONFIG)} for ${projectId}. Run 'it4bbase deploy' to deploy.`);
}

async function deployHosting(endpoint, cfg, proj, flags) {
  if (!proj.siteId) return null;
  if (!flags['skip-build'] && proj.buildCommand) {
    console.log(`▸ Building: ${proj.buildCommand}`);
    execSync(proj.buildCommand, { stdio: 'inherit' });
  }
  const outPath = path.resolve(process.cwd(), proj.outputDir || 'dist');
  if (!fs.existsSync(outPath)) {
    throw new Error(`Output directory not found: ${outPath}`);
  }
  const dep = await uploadTarballChunked(
    endpoint,
    `/sites/${encodeURIComponent(proj.siteId)}/deployments`,
    outPath,
    { activate: 'true' },
    cfg.cookie,
    proj.projectId,
    `site ${proj.siteId}`
  );

  let depStatus = dep.status;
  process.stdout.write(`▸ Waiting for deployment ${dep.$id} to go live...`);
  for (let i = 0; i < 40 && depStatus !== 'ready' && depStatus !== 'failed'; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const check = await apiRequest(endpoint, `/sites/${encodeURIComponent(proj.siteId)}/deployments/${encodeURIComponent(dep.$id)}`, {}, cfg.cookie, proj.projectId).catch(() => null);
    if (check?.ok && check.data?.status) depStatus = check.data.status;
  }
  process.stdout.write('\n');
  if (depStatus === 'failed') throw new Error(`Site deployment ${dep.$id} failed.`);

  const rulesRes = await apiRequest(
    endpoint,
    `/proxy/rules?queries[]=${encodeURIComponent(JSON.stringify({ method: 'equal', attribute: 'deploymentResourceId', values: [proj.siteId] }))}`,
    {},
    cfg.cookie,
    proj.projectId
  ).catch(() => null);
  const rules = rulesRes?.ok ? rulesRes.data?.rules || [] : [];
  const defaultDomain = `${proj.projectId}.${new URL(endpoint).host}`;
  const primaryRule = rules.find((r) => r.domain === defaultDomain)
    || rules.find((r) => r.trigger === 'manual' && r.domain)
    || rules.find((r) => r.deploymentId === dep.$id && r.trigger === 'deployment')
    || rules.find((r) => r.deploymentId === dep.$id)
    || rules[0];
  const customDomains = rules.filter((r) => r.domain && r.domain !== primaryRule?.domain && r.trigger === 'manual').map((r) => r.domain);
  return { depId: dep.$id, status: depStatus, hostingUrl: primaryRule?.domain ? `https://${primaryRule.domain}` : null, customDomains };
}

async function deployDatabases(endpoint, cfg, proj) {
  const dbs = proj.databases || (proj.database ? [proj.database] : []);
  if (dbs.length === 0) return 0;
  let tableCount = 0;

  for (const db of dbs) {
    const dbId = db.databaseId || db.$id;
    const getDb = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}`, {}, cfg.cookie, proj.projectId);
    if (!getDb.ok) {
      const cr = await apiRequest(endpoint, '/tablesdb', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ databaseId: dbId, name: db.name || dbId, enabled: db.enabled !== false }) }, cfg.cookie, proj.projectId);
      if (!cr.ok) throw new Error(`Database '${dbId}' failed: ${cr.data?.message}`);
      console.log(`✓ Created database '${dbId}'`);
    } else {
      console.log(`▸ Syncing database '${dbId}'`);
    }

    for (const tbl of db.tables || db.collections || []) {
      const tableId = tbl.tableId || tbl.$id;
      const perms = tbl.permissions || [];
      const rowSec = tbl.rowSecurity !== undefined ? tbl.rowSecurity : (tbl.documentSecurity !== undefined ? tbl.documentSecurity : true);
      const getTbl = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}/tables/${encodeURIComponent(tableId)}`, {}, cfg.cookie, proj.projectId);

      if (!getTbl.ok) {
        const cr = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}/tables`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tableId, name: tbl.name || tableId, permissions: perms, rowSecurity: rowSec, enabled: tbl.enabled !== false }),
        }, cfg.cookie, proj.projectId);
        if (!cr.ok) throw new Error(`Table '${tableId}' failed: ${cr.data?.message}`);
        console.log(`  ✓ Created table '${tableId}' (${perms.length} rules)`);
      } else {
        const up = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}/tables/${encodeURIComponent(tableId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: tbl.name || tableId, permissions: perms, rowSecurity: rowSec, enabled: tbl.enabled !== false }),
        }, cfg.cookie, proj.projectId);
        if (!up.ok) throw new Error(`Table '${tableId}' rules update failed: ${up.data?.message}`);
        console.log(`  ✓ Updated table '${tableId}' rules (${perms.length} rules)`);
      }

      for (const col of tbl.columns || tbl.attributes || []) {
        const colType = col.type || 'string';
        const res = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}/tables/${encodeURIComponent(tableId)}/columns/${colType}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(col),
        }, cfg.cookie, proj.projectId);
        if (res.ok) console.log(`    + Column '${col.key}' (${colType})`);
      }

      for (const idx of tbl.indexes || []) {
        const res = await apiRequest(endpoint, `/tablesdb/${encodeURIComponent(dbId)}/tables/${encodeURIComponent(tableId)}/indexes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(idx),
        }, cfg.cookie, proj.projectId);
        if (res.ok) console.log(`    + Index '${idx.key}'`);
      }
      tableCount++;
    }
  }
  return tableCount;
}

async function deployStorage(endpoint, cfg, proj) {
  const buckets = proj.storage || proj.buckets || [];
  if (buckets.length === 0) return 0;

  for (const b of buckets) {
    const bucketId = b.bucketId || b.$id;
    const payload = {
      name: b.name || bucketId,
      permissions: b.permissions || [],
      fileSecurity: b.fileSecurity !== undefined ? b.fileSecurity : true,
      enabled: b.enabled !== undefined ? b.enabled : true,
      maximumFileSize: b.maximumFileSize || 30000000,
      allowedFileExtensions: b.allowedFileExtensions || [],
      compression: b.compression || 'none',
      encryption: b.encryption !== undefined ? b.encryption : true,
      antivirus: b.antivirus !== undefined ? b.antivirus : false,
    };
    const getB = await apiRequest(endpoint, `/storage/buckets/${encodeURIComponent(bucketId)}`, {}, cfg.cookie, proj.projectId);
    if (!getB.ok) {
      const cr = await apiRequest(endpoint, '/storage/buckets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bucketId, ...payload }) }, cfg.cookie, proj.projectId);
      if (!cr.ok) throw new Error(`Bucket '${bucketId}' failed: ${cr.data?.message}`);
      console.log(`✓ Created storage bucket '${bucketId}' (${payload.permissions.length} rules)`);
    } else {
      const up = await apiRequest(endpoint, `/storage/buckets/${encodeURIComponent(bucketId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }, cfg.cookie, proj.projectId);
      if (!up.ok) throw new Error(`Bucket '${bucketId}' update failed: ${up.data?.message}`);
      console.log(`✓ Updated storage bucket '${bucketId}' rules (${payload.permissions.length} rules)`);
    }
  }
  return buckets.length;
}

async function deployFunctions(endpoint, cfg, proj) {
  const funcs = proj.functions || [];
  if (funcs.length === 0) return 0;

  for (const fn of funcs) {
    const functionId = fn.functionId || fn.$id;
    const fnPath = path.resolve(process.cwd(), fn.path || '.');
    if (!fs.existsSync(fnPath)) throw new Error(`Function path not found: ${fnPath}`);

    const meta = {
      name: fn.name || functionId,
      runtime: fn.runtime || 'node-22',
      execute: fn.execute || ['any'],
      entrypoint: fn.entrypoint || 'src/main.js',
      commands: fn.commands || 'npm install',
      enabled: fn.enabled !== false,
    };
    const getFn = await apiRequest(endpoint, `/functions/${encodeURIComponent(functionId)}`, {}, cfg.cookie, proj.projectId);
    if (!getFn.ok) {
      const cr = await apiRequest(endpoint, '/functions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ functionId, ...meta }) }, cfg.cookie, proj.projectId);
      if (!cr.ok) throw new Error(`Function '${functionId}' create failed: ${cr.data?.message}`);
      console.log(`✓ Created function '${functionId}'`);
    } else {
      await apiRequest(endpoint, `/functions/${encodeURIComponent(functionId)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta) }, cfg.cookie, proj.projectId);
      console.log(`▸ Updating function '${functionId}'`);
    }

    const dep = await uploadTarballChunked(
      endpoint,
      `/functions/${encodeURIComponent(functionId)}/deployments`,
      fnPath,
      { activate: 'true', entrypoint: meta.entrypoint, commands: meta.commands },
      cfg.cookie,
      proj.projectId,
      `function ${functionId}`
    );
    console.log(`✓ Function '${functionId}' deployment created (${dep.$id})`);
  }
  return funcs.length;
}

async function cmdDeploy(flags) {
  const cfg = requireAuth();
  if (!fs.existsSync(PROJECT_CONFIG)) {
    console.error('✗ Missing it4bbase.json. Run: it4bbase init');
    process.exit(1);
  }
  const proj = JSON.parse(fs.readFileSync(PROJECT_CONFIG, 'utf8'));
  const endpoint = cfg.endpoint || DEFAULT_ENDPOINT;
  const onlySet = flags.only ? new Set(String(flags.only).split(',').map((s) => s.trim().toLowerCase())) : null;
  const shouldRun = (target) => !onlySet || onlySet.has(target);

  try {
    let hostingResult = null;
    if (shouldRun('database') || shouldRun('databases') || shouldRun('firestore')) {
      await deployDatabases(endpoint, cfg, proj);
    }
    if (shouldRun('storage')) {
      await deployStorage(endpoint, cfg, proj);
    }
    if (shouldRun('functions')) {
      await deployFunctions(endpoint, cfg, proj);
    }
    if (shouldRun('hosting') || shouldRun('site') || shouldRun('sites')) {
      hostingResult = await deployHosting(endpoint, cfg, proj, flags);
    }

    const consoleBase = endpoint.replace(/\/v1\/?$/, '');
    console.log(`\n✔ Deploy complete!\n`);
    console.log(`Project Console: ${consoleBase}/projects/${encodeURIComponent(proj.projectId)}/overview`);
    if (hostingResult) {
      if (hostingResult.hostingUrl) console.log(`Hosting URL:     ${hostingResult.hostingUrl}`);
      for (const d of hostingResult.customDomains) {
        console.log(`Domain URL:      https://${d}`);
      }
    }
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(1);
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
  case 'create-project':
    await cmdCreateProject(positional, flags);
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
