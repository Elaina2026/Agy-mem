import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface StoragePaths {
  workspace: string;
  rootDir: string;
  vaultDir: string;
  dbPath: string;
}

export function normalizeRelPath(p: string): string {
  const forward = p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  return forward.replace(/\/+/g, '/');
}

function getLastWorkspaceFilePath(): string {
  const dataDir = process.env.PLUGIN_DATA || path.join(os.homedir(), '.agy-mem');
  return path.join(dataDir, 'last-workspace.json');
}

export function isInsideDir(candidate: string, parentDir: string): boolean {
  const norm = (p: string) =>
    process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const rel = path.relative(norm(parentDir), norm(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

export function isInsideWorkspace(workspace: string, targetAbs: string): boolean {
  const norm = (p: string) =>
    process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  const rel = path.relative(norm(workspace), norm(targetAbs));
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function isNeutralCwd(cwd: string): boolean {
  const resolved = path.resolve(cwd);
  const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const normCwd = norm(resolved);
  if (normCwd === norm(path.resolve(os.homedir()))) return true;
  if (normCwd === norm(path.parse(resolved).root)) return true;
  if (process.platform === 'win32' && process.env.SystemRoot) {
    if (isInsideDir(resolved, process.env.SystemRoot)) return true;
  }
  return false;
}

function getDerivedPluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/src/core/paths.js -> 3 levels up is plugin root
  return path.resolve(here, '..', '..', '..');
}

// cookielazy: last-writer-wins across concurrent conversations; pass workspace explicitly to be exact
export function rememberLastWorkspace(ws: string): void {
  let tmpPath = '';
  try {
    const filePath = getLastWorkspaceFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ workspace: path.resolve(ws), updated_at: new Date().toISOString() }, null, 2),
      'utf8',
    );
    fs.renameSync(tmpPath, filePath);
    tmpPath = '';
  } catch {
    // Non-fatal: never break hooks or MCP if metadata write fails
  } finally {
    if (tmpPath) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
}

export function resolveWorkspace(
  explicit?: string,
  options?: { preferCwd?: boolean },
): string {
  if (explicit && explicit.trim()) {
    return path.resolve(explicit.trim());
  }
  if (process.env.AGYMEM_WORKSPACE && process.env.AGYMEM_WORKSPACE.trim()) {
    return path.resolve(process.env.AGYMEM_WORKSPACE.trim());
  }

  const cwd = path.resolve(process.cwd());
  const pluginRootEnv = process.env.PLUGIN_ROOT ? path.resolve(process.env.PLUGIN_ROOT) : null;
  const derivedRoot = getDerivedPluginRoot();

  const insidePluginRoot =
    (pluginRootEnv !== null && isInsideDir(cwd, pluginRootEnv)) || isInsideDir(cwd, derivedRoot);

  if (options?.preferCwd && !insidePluginRoot && !isNeutralCwd(cwd)) {
    return cwd;
  }

  try {
    const lastFile = getLastWorkspaceFilePath();
    if (fs.existsSync(lastFile)) {
      const parsed = JSON.parse(fs.readFileSync(lastFile, 'utf8')) as { workspace?: string };
      if (parsed.workspace && parsed.workspace.trim()) {
        const candidate = path.resolve(parsed.workspace.trim());
        if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
          return candidate;
        }
      }
    }
  } catch {
    // Ignore malformed last-workspace.json
  }

  if (!insidePluginRoot) {
    return cwd;
  }

  throw new Error('Agy-mem: pass `workspace` (absolute path of the project root)');
}

export function resolveCliWorkspace(explicit?: string): string {
  return resolveWorkspace(explicit, { preferCwd: true });
}

export function resolveStoragePaths(workspace: string): StoragePaths {
  const ws = path.resolve(workspace);
  const rootDir = path.join(ws, '.agy-mem');
  const vaultDir = process.env.AGYMEM_VAULT
    ? path.resolve(process.env.AGYMEM_VAULT)
    : path.join(rootDir, 'vault');
  const dbPath = process.env.AGYMEM_DB
    ? path.resolve(process.env.AGYMEM_DB)
    : path.join(rootDir, 'index.sqlite');
  return { workspace: ws, rootDir, vaultDir, dbPath };
}

export function resolveGlobalStoragePaths(): { vaultDir: string; dbPath: string } | null {
  if (process.env.AGYMEM_DISABLE_GLOBAL === '1') {
    return null;
  }
  const vaultDir = process.env.AGYMEM_GLOBAL_VAULT
    ? path.resolve(process.env.AGYMEM_GLOBAL_VAULT)
    : path.join(os.homedir(), '.agy-mem', 'global-vault');
  const dbPath = path.join(path.dirname(vaultDir), 'global.sqlite');
  return { vaultDir, dbPath };
}

export function slugify(text: string): string {
  const normalized = text
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const trimmed = normalized.slice(0, 64).replace(/-+$/g, '');
  return trimmed || 'note';
}

export function codeNoteSlug(relPath: string): string {
  const fullSlug = relPath
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'note';
  if (fullSlug.length <= 64) {
    return `code-${fullSlug}`;
  }
  const hash = crypto.createHash('sha256').update(relPath, 'utf8').digest('hex').slice(0, 8);
  return `code-${fullSlug.slice(0, 55).replace(/-+$/g, '')}-${hash}`;
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 2);
}

export function detectGitBranch(workspace: string): string | null {
  try {
    let gitPath = path.join(path.resolve(workspace), '.git');
    if (!fs.existsSync(gitPath)) return null;
    const stat = fs.statSync(gitPath);
    if (stat.isFile()) {
      const raw = fs.readFileSync(gitPath, 'utf8');
      const m = raw.match(/^gitdir:\s*(.+)$/m);
      if (!m) return null;
      gitPath = path.resolve(path.resolve(workspace), m[1].trim());
    }
    const headPath = path.join(gitPath, 'HEAD');
    if (!fs.existsSync(headPath)) return null;
    const head = fs.readFileSync(headPath, 'utf8').trim();
    const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
    if (refMatch) return refMatch[1].trim();
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7);
    return null;
  } catch {
    return null;
  }
}
