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
  const forward = p.replace(/\\/g, '/').replace(/^\.\//, '');
  return forward.replace(/\/+/g, '/');
}

function getLastWorkspaceFilePath(): string {
  const dataDir = process.env.PLUGIN_DATA || path.join(os.homedir(), '.agy-mem');
  return path.join(dataDir, 'last-workspace.json');
}

function isInsideDir(candidate: string, parentDir: string): boolean {
  const normCand = path.resolve(candidate).toLowerCase();
  const normParent = path.resolve(parentDir).toLowerCase();
  return normCand === normParent || normCand.startsWith(normParent + path.sep);
}

function getDerivedPluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/src/core/paths.js -> 3 levels up is plugin root
  return path.resolve(here, '..', '..', '..');
}

// cookielazy: last-writer-wins across concurrent conversations; pass workspace explicitly to be exact
export function rememberLastWorkspace(ws: string): void {
  try {
    const filePath = getLastWorkspaceFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify({ workspace: path.resolve(ws), updated_at: new Date().toISOString() }, null, 2),
      'utf8',
    );
  } catch {
    // Non-fatal: never break hooks or MCP if metadata write fails
  }
}

export function resolveWorkspace(explicit?: string): string {
  if (explicit && explicit.trim()) {
    return path.resolve(explicit.trim());
  }
  if (process.env.AGYMEM_WORKSPACE && process.env.AGYMEM_WORKSPACE.trim()) {
    return path.resolve(process.env.AGYMEM_WORKSPACE.trim());
  }

  try {
    const lastFile = getLastWorkspaceFilePath();
    if (fs.existsSync(lastFile)) {
      const parsed = JSON.parse(fs.readFileSync(lastFile, 'utf8')) as { workspace?: string };
      if (parsed.workspace && parsed.workspace.trim()) {
        return path.resolve(parsed.workspace.trim());
      }
    }
  } catch {
    // Ignore malformed last-workspace.json
  }

  const cwd = path.resolve(process.cwd());
  const pluginRootEnv = process.env.PLUGIN_ROOT ? path.resolve(process.env.PLUGIN_ROOT) : null;
  const derivedRoot = getDerivedPluginRoot();

  const insidePluginRoot =
    (pluginRootEnv !== null && isInsideDir(cwd, pluginRootEnv)) || isInsideDir(cwd, derivedRoot);

  if (!insidePluginRoot) {
    return cwd;
  }

  throw new Error('Agy-mem: pass `workspace` (absolute path of the project root)');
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

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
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
