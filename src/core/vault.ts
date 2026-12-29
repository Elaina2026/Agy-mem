import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { foldFtsText } from './db.js';
import { codeNoteSlug, isInsideWorkspace, normalizeRelPath, slugify } from './paths.js';

export type MemoryType =
  | 'pin'
  | 'session'
  | 'decision'
  | 'bug'
  | 'architecture'
  | 'task'
  | 'lesson';

export type MemoryStatus = 'active' | 'superseded' | 'resolved' | 'archived';

export interface MemoryRecord {
  id: string;
  title: string;
  type: MemoryType;
  body: string;
  importance: number;
  status: MemoryStatus;
  tags: string[];
  files: string[];
  symbols: string[];
  links: string[];
  supersedes: string | null;
  session_id: string | null;
  branch?: string | null;
  md_path: string;
  content_hash: string;
  file_mtime_ms?: number;
  file_size?: number;
  access_count: number;
  evidence_count?: number;
  confidence?: number;
  created_at: string;
  updated_at: string;
  last_accessed_at: string;
}

export interface VaultSyncResult {
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
}

export const TYPE_TO_FOLDER: Record<MemoryType, string> = {
  pin: '00-Pinned',
  session: '01-Sessions',
  decision: '02-Decisions',
  bug: '03-Bugs-And-Fixes',
  architecture: '04-Architecture',
  task: '05-Tasks',
  lesson: '07-Lessons',
};

const FOLDER_TO_TYPE: Record<string, MemoryType> = {
  '00-Pinned': 'pin',
  '01-Sessions': 'session',
  '02-Decisions': 'decision',
  '03-Bugs-And-Fixes': 'bug',
  '04-Architecture': 'architecture',
  '05-Tasks': 'task',
  '07-Lessons': 'lesson',
};

const ALL_FOLDERS = [
  '00-Pinned',
  '01-Sessions',
  '02-Decisions',
  '03-Bugs-And-Fixes',
  '04-Architecture',
  '05-Tasks',
  '06-CodeGraph',
  '07-Lessons',
];

export function safeJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
}

export function ensureVaultStructure(vaultDir: string): void {
  fs.mkdirSync(vaultDir, { recursive: true });
  for (const folder of ALL_FOLDERS) {
    fs.mkdirSync(path.join(vaultDir, folder), { recursive: true });
  }
  const obsidianDir = path.join(vaultDir, '.obsidian');
  fs.mkdirSync(obsidianDir, { recursive: true });
  const graphJsonPath = path.join(obsidianDir, 'graph.json');
  if (!fs.existsSync(graphJsonPath)) {
    const graphConfig = {
      'collapse-filter': false,
      search: '',
      showTags: true,
      showAttachments: false,
      hideUnresolved: false,
      showOrphans: true,
      'collapse-color-groups': false,
      colorGroups: [
        { query: 'tag:#pin', color: { a: 1, rgb: 15426619 } },
        { query: 'tag:#decision', color: { a: 1, rgb: 5025616 } },
        { query: 'tag:#bug', color: { a: 1, rgb: 15158332 } },
        { query: 'tag:#architecture', color: { a: 1, rgb: 10181046 } },
        { query: 'tag:#task', color: { a: 1, rgb: 15844367 } },
        { query: 'tag:#session', color: { a: 1, rgb: 3447003 } },
        { query: 'tag:#codegraph', color: { a: 1, rgb: 2067276 } },
        { query: 'tag:#lesson', color: { a: 1, rgb: 1146986 } },
      ],
      showArrow: true,
      textFadeMultiplier: 0,
      nodeSizeMultiplier: 1.1,
      lineSizeMultiplier: 1,
      repelStrength: 10,
      centerStrength: 0.5,
      linkStrength: 1,
      linkDistance: 250,
    };
    atomicWriteFileSync(graphJsonPath, JSON.stringify(graphConfig, null, 2));
  }
}

function yamlStr(val: string): string {
  if (/[:#\[\]{}"'\n]|^\s|\s$/.test(val) || val === '' || /^-?\d+(?:\.\d+)?$/.test(val) || /^(?:true|false|null|~)$/i.test(val)) {
    return JSON.stringify(val);
  }
  return val;
}

export function validateMemoryId(id: string): void {
  if (!id || id === '.' || id === '..' || !/^[A-Za-z0-9._-]+$/.test(id)) {
    throw new Error(`Invalid memory id: ${id}`);
  }
}

function yamlArray(items: string[]): string {
  if (items.length === 0) return '[]';
  return `[${items.map((x) => JSON.stringify(x)).join(', ')}]`;
}

export function computeMemoryRelPath(mem: Pick<MemoryRecord, 'id' | 'title' | 'type' | 'md_path'>): string {
  validateMemoryId(mem.id);
  if (mem.md_path && mem.md_path.trim()) {
    return normalizeRelPath(mem.md_path);
  }
  const folder = Object.hasOwn(TYPE_TO_FOLDER, mem.type) ? TYPE_TO_FOLDER[mem.type] : '02-Decisions';
  const slug = slugify(mem.title);
  return `${folder}/${mem.id}-${slug}.md`;
}

export function serializeMemoryNote(mem: MemoryRecord): string {
  const tags = Array.from(new Set(mem.tags.map((t) => t.replace(/^#/, '').trim()).filter(Boolean)));
  const files = Array.from(new Set(mem.files.map(normalizeRelPath).filter(Boolean)));
  const symbols = Array.from(new Set(mem.symbols.map((s) => s.trim()).filter(Boolean)));
  const links = Array.from(new Set(mem.links.map((l) => l.trim()).filter(Boolean)));

  const fmLines = [
    '---',
    `id: ${yamlStr(mem.id)}`,
    `title: ${yamlStr(mem.title)}`,
    `type: ${mem.type}`,
    `importance: ${mem.importance}`,
    `status: ${mem.status}`,
    `tags: ${yamlArray(tags)}`,
    `files: ${yamlArray(files)}`,
    `symbols: ${yamlArray(symbols)}`,
    `links: ${yamlArray(links)}`,
    `supersedes: ${mem.supersedes ? yamlStr(mem.supersedes) : 'null'}`,
    `session_id: ${mem.session_id ? yamlStr(mem.session_id) : 'null'}`,
    `branch: ${mem.branch ? yamlStr(mem.branch) : 'null'}`,
    `evidence_count: ${Math.max(1, Math.round(mem.evidence_count ?? 1))}`,
    `confidence: ${Number(Math.max(0.1, Math.min(1, mem.confidence ?? 0.7)).toFixed(2))}`,
    `created_at: ${yamlStr(mem.created_at)}`,
    `updated_at: ${yamlStr(mem.updated_at)}`,
    '---',
  ];

  const contextLines: string[] = [];
  const obsidianTags = [`#${mem.type}`, ...tags.map((t) => `#${t.replace(/\s+/g, '-')}`)];
  contextLines.push(`Tags: ${Array.from(new Set(obsidianTags)).join(' ')}`);

  if (files.length > 0) {
    const codeLinks = files.map((f) => `\`${f}\` ([[${codeNoteSlug(f)}]])`);
    contextLines.push(`Files: ${codeLinks.join(', ')}`);
  }
  if (symbols.length > 0) {
    contextLines.push(`Symbols: ${symbols.map((s) => `\`${s}\``).join(', ')}`);
  }
  if (links.length > 0) {
    contextLines.push(`Links: ${links.map((l) => (l.startsWith('[[') ? l : `[[${l}]]`)).join(', ')}`);
  }
  if (mem.supersedes) {
    contextLines.push(`Supersedes: [[${mem.supersedes}]]`);
  }

  return [
    fmLines.join('\n'),
    '',
    `# ${mem.title}`,
    '',
    mem.body.trim(),
    '',
    '## Links & Context',
    ...contextLines.map((l) => `- ${l}`),
    '',
  ].join('\n');
}

export function commitTempFile(tmpPath: string, absPath: string, maxRetryMs = 150): void {
  const deadline = Date.now() + maxRetryMs;
  while (true) {
    try {
      fs.renameSync(tmpPath, absPath);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const retryable = code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
      if (!retryable || Date.now() >= deadline) {
        throw err;
      }
      sleepSyncMs(20);
    }
  }
}

export function cleanupTempFile(tmpPath: string): void {
  if (!tmpPath) return;
  try {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
  } catch {
    // ignore
  }
}

export function atomicWriteFileSync(absPath: string, content: string, maxRetryMs = 150): void {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmpPath = `${absPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  let committed = false;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    commitTempFile(tmpPath, absPath, maxRetryMs);
    committed = true;
  } finally {
    if (!committed) {
      cleanupTempFile(tmpPath);
    }
  }
}

export interface PreparedNoteWrite {
  relPath: string;
  absPath: string;
  tmpPath: string;
  content: string;
}

export function prepareTempNote(vaultDir: string, mem: MemoryRecord): PreparedNoteWrite {
  ensureVaultStructure(vaultDir);
  const relPath = computeMemoryRelPath(mem);
  const resolvedVault = path.resolve(vaultDir);
  const absPath = path.resolve(resolvedVault, relPath);
  if (!isInsideWorkspace(resolvedVault, absPath)) {
    throw new Error(`Invalid memory id / path outside vault: ${mem.id}`);
  }
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  try {
    const canonVault = fs.realpathSync.native(resolvedVault);
    const canonParent = fs.realpathSync.native(path.dirname(absPath));
    const relCheck = path.relative(
      process.platform === 'win32' ? canonVault.toLowerCase() : canonVault,
      process.platform === 'win32' ? canonParent.toLowerCase() : canonParent,
    );
    if (relCheck === '..' || relCheck.startsWith('..' + path.sep) || path.isAbsolute(relCheck)) {
      throw new Error(`Invalid memory id / symlink escapes vault: ${mem.id}`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('escapes vault')) throw err;
  }
  const content = serializeMemoryNote({ ...mem, md_path: relPath });
  const tmpPath = `${absPath}.tmp-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  return { relPath, absPath, tmpPath, content };
}

export function writeMemoryNote(vaultDir: string, mem: MemoryRecord): string {
  const prep = prepareTempNote(vaultDir, mem);
  let committed = false;
  try {
    commitTempFile(prep.tmpPath, prep.absPath);
    committed = true;
    return prep.relPath;
  } finally {
    if (!committed) cleanupTempFile(prep.tmpPath);
  }
}

function parseScalar(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      if (s.startsWith('"')) return JSON.parse(s);
    } catch {
      // fall through
    }
    return s.slice(1, -1);
  }
  return s;
}

function parseInlineArray(raw: string): string[] {
  const inner = raw.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\' && i + 1 < inner.length) {
        current += ch + inner[i + 1];
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      const val = parseScalar(current);
      if (val) items.push(val);
      current = '';
    } else {
      current += ch;
    }
  }
  const last = parseScalar(current);
  if (last) items.push(last);
  return items;
}

function stripYamlInlineComment(raw: string): string {
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === '\\' && quote === '"') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function parseFrontmatter(content: string): { meta: Record<string, unknown>; body: string; hasFrontmatter: boolean } {
  const clean = content.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n(?:---(?:\r?\n|$)|([\s\S]*?)\r?\n---(?:\r?\n|$))([\s\S]*)$/);
  if (!match) {
    return { meta: {}, body: clean, hasFrontmatter: false };
  }
  const yamlText = match[1] ?? '';
  const body = match[2];
  const meta: Record<string, unknown> = {};
  const lines = yamlText.split(/\r?\n/);
  let currentListKey: string | null = null;
  let currentBlockKey: string | null = null;
  let currentBlockFolded = false;
  let blockLines: string[] = [];

  const flushBlock = () => {
    if (currentBlockKey) {
      if (currentBlockFolded) {
        const paragraphs: string[] = [];
        let cur: string[] = [];
        for (const bl of blockLines) {
          if (bl.trim() === '') {
            if (cur.length > 0) {
              paragraphs.push(cur.join(' '));
              cur = [];
            }
            paragraphs.push('');
          } else {
            cur.push(bl.trim());
          }
        }
        if (cur.length > 0) paragraphs.push(cur.join(' '));
        meta[currentBlockKey] = paragraphs.join('\n').trimEnd();
      } else {
        meta[currentBlockKey] = blockLines.join('\n').trimEnd();
      }
      currentBlockKey = null;
      currentBlockFolded = false;
      blockLines = [];
    }
  };

  for (const line of lines) {
    if (currentBlockKey) {
      if (/^\s+/.test(line) || line.trim() === '') {
        blockLines.push(line.replace(/^\s{1,2}/, ''));
        continue;
      }
      flushBlock();
    }

    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) {
      continue;
    }

    const listItem = line.match(/^\s*-\s+(.*)$/);
    if (listItem && currentListKey) {
      const val = stripYamlInlineComment(listItem[1]);
      if (val) {
        const arr = Array.isArray(meta[currentListKey]) ? (meta[currentListKey] as string[]) : [];
        arr.push(parseScalar(val));
        meta[currentListKey] = arr;
      }
      continue;
    }
    currentListKey = null;
    const kv = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1];
    const rawVal = stripYamlInlineComment(kv[2]);
    if (rawVal === '|' || rawVal === '>') {
      currentBlockKey = key;
      currentBlockFolded = rawVal === '>';
      blockLines = [];
      meta[key] = '';
    } else if (rawVal === '') {
      meta[key] = [];
      currentListKey = key;
    } else if (rawVal === 'null' || rawVal === '~') {
      meta[key] = null;
    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
      meta[key] = parseInlineArray(rawVal);
    } else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
      meta[key] = Number(rawVal);
    } else {
      meta[key] = parseScalar(rawVal);
    }
  }
  flushBlock();
  return { meta, body, hasFrontmatter: true };
}

function extractBodyWithoutGeneratedSection(
  body: string,
  metaTitle: string | null,
): { titleFromHeading: string | null; cleanBody: string; hadGeneratedSection: boolean } {
  const lines = body.split(/\r?\n/);
  let titleFromHeading: string | null = null;
  let startIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const h1 = trimmed.match(/^#\s+(.+)$/);
    if (h1) {
      const heading = h1[1].trim();
      if (!metaTitle || heading === metaTitle) {
        titleFromHeading = heading;
        startIdx = i + 1;
      }
    }
    break;
  }
  const rest = lines.slice(startIdx).join('\n');
  const markerMatch = rest.match(/(?:^|\r?\n)##\s+Links & Context\b([^\r\n]*)/);
  if (markerMatch && markerMatch.index !== undefined) {
    const afterStart = markerMatch.index + markerMatch[0].length;
    const afterLines = rest
      .slice(afterStart)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const isGeneratedFooter =
      afterLines.length > 0 &&
      afterLines.every((l) => /^-\s+(?:Tags|Files|Symbols|Links|Supersedes):/.test(l));
    if (isGeneratedFooter) {
      const cleanBody = rest.slice(0, markerMatch.index).trim();
      return { titleFromHeading, cleanBody, hadGeneratedSection: true };
    }
  }
  return { titleFromHeading, cleanBody: rest.trim(), hadGeneratedSection: false };
}

export function extractWikilinks(text: string): string[] {
  const links = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const target = m[1].trim();
    if (target) links.add(target);
  }
  return Array.from(links);
}

export function parseMemoryNote(content: string, relPath: string): MemoryRecord | null {
  const normRel = normalizeRelPath(relPath);
  const { meta, body, hasFrontmatter } = parseFrontmatter(content);
  const folder = normRel.split('/')[0] || '';
  const inferredType: MemoryType = Object.hasOwn(FOLDER_TO_TYPE, folder) ? FOLDER_TO_TYPE[folder] : 'decision';

  const metaStr = (v: unknown): string => {
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return '';
  };

  let id = `note_${sha256(normRel)}`;
  const idStr = metaStr(meta.id);
  if (idStr) {
    try {
      validateMemoryId(idStr);
      id = idStr;
    } catch {
      // Invalid frontmatter id falls back safely to deterministic note hash
    }
  }

  const baseName = path.basename(normRel, '.md');
  const titleStr = metaStr(meta.title);
  const { titleFromHeading, cleanBody, hadGeneratedSection } = extractBodyWithoutGeneratedSection(
    body,
    titleStr || null,
  );
  const title = titleStr ? titleStr : titleFromHeading || baseName;

  const rawType = typeof meta.type === 'string' ? meta.type : inferredType;
  const type: MemoryType = Object.hasOwn(TYPE_TO_FOLDER, rawType) ? (rawType as MemoryType) : inferredType;
  const importance =
    typeof meta.importance === 'number' && Number.isFinite(meta.importance)
      ? Math.max(1, Math.min(5, Math.round(meta.importance)))
      : 3;

  const rawStatus = typeof meta.status === 'string' ? meta.status : 'active';
  const status: MemoryStatus =
    rawStatus === 'active' || rawStatus === 'superseded' || rawStatus === 'resolved' || rawStatus === 'archived'
      ? rawStatus
      : 'active';

  const toStrArray = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];

  const tags = toStrArray(meta.tags);
  const files = toStrArray(meta.files).map(normalizeRelPath);
  const symbols = toStrArray(meta.symbols);
  const metaLinks = toStrArray(meta.links);
  const wikiLinks = extractWikilinks(body);
  const links = Array.from(new Set([...metaLinks, ...wikiLinks]));

  const now = new Date().toISOString();
  const created_at =
    typeof meta.created_at === 'string' && meta.created_at.trim() ? meta.created_at.trim() : now;
  const updated_at =
    typeof meta.updated_at === 'string' && meta.updated_at.trim() ? meta.updated_at.trim() : now;

  const supStr = metaStr(meta.supersedes);
  const sesStr = metaStr(meta.session_id);
  const brStr = metaStr(meta.branch);

  const evidence_count =
    typeof meta.evidence_count === 'number' && Number.isFinite(meta.evidence_count)
      ? Math.max(1, Math.round(meta.evidence_count))
      : 1;
  const confidence =
    typeof meta.confidence === 'number' && Number.isFinite(meta.confidence)
      ? Number(Math.max(0.1, Math.min(1, meta.confidence)).toFixed(2))
      : 0.7;

  return {
    id,
    title,
    type,
    body: hadGeneratedSection || hasFrontmatter ? cleanBody : cleanBody || body.trim(),
    importance,
    status,
    tags,
    files,
    symbols,
    links,
    supersedes: supStr || null,
    session_id: sesStr || null,
    branch: brStr || null,
    md_path: normRel,
    content_hash: sha256(content),
    access_count: 0,
    evidence_count,
    confidence,
    created_at,
    updated_at,
    last_accessed_at: updated_at,
  };
}

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

export function isPidDead(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'ESRCH';
  }
}

function tryBreakStaleLock(lockPath: string, staleMs: number): void {
  try {
    const st = fs.statSync(lockPath);
    const ageMs = Date.now() - st.mtimeMs;
    let isStale = ageMs > staleMs;
    if (!isStale && ageMs > 100) {
      const raw = fs.readFileSync(lockPath, 'utf8');
      const m = raw.match(/^(\d+):/);
      if (m && isPidDead(Number(m[1]))) {
        isStale = true;
      }
    }
    if (isStale) {
      const stalePath = `${lockPath}.stale-${crypto.randomBytes(3).toString('hex')}`;
      fs.renameSync(lockPath, stalePath);
      try {
        fs.unlinkSync(stalePath);
      } catch {
        // ignore
      }
    }
  } catch {
    // lock released or moved concurrently
  }
}

export function acquireFileLock(lockPath: string, timeoutMs = 10_000): string | null {
  const token = `${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, `${token}\n`, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return token;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const retryable = code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable) throw err;
      if (code === 'EEXIST') {
        tryBreakStaleLock(lockPath, 10_000);
      }
      sleepSyncMs(10);
    }
  }
  return null;
}

export function releaseFileLock(lockPath: string, token: string | null): void {
  if (!token) return;
  try {
    if (!fs.existsSync(lockPath)) return;
    const current = fs.readFileSync(lockPath, 'utf8').trim();
    if (current === token) {
      fs.unlinkSync(lockPath);
    }
  } catch {
    // ignore
  }
}

export function getSessionNoteRelPath(dateStr: string): string {
  const cleanDate = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    validateMemoryId(cleanDate);
  }
  return `01-Sessions/${cleanDate}-session.md`;
}

export function withSessionNoteLock<T>(
  vaultDir: string,
  dateStr: string,
  fn: () => T,
  timeoutMs = 10_000,
): T {
  ensureVaultStructure(vaultDir);
  const relPath = getSessionNoteRelPath(dateStr);
  const absPath = path.join(vaultDir, relPath);
  const lockPath = `${absPath}.lock`;
  const token = acquireFileLock(lockPath, timeoutMs);
  if (!token) {
    throw new Error(`Timed out acquiring session note lock: ${relPath}`);
  }
  try {
    return fn();
  } finally {
    releaseFileLock(lockPath, token);
  }
}

export function reattributeSessionLogMarkdown(
  vaultDir: string,
  dateStr: string,
  cpId: string,
  sessionId: string,
  options?: { alreadyLocked?: boolean },
): boolean {
  const relPath = getSessionNoteRelPath(dateStr);
  const absPath = path.join(vaultDir, relPath);
  const updateFn = () => {
    if (!fs.existsSync(absPath)) return false;
    const raw = fs.readFileSync(absPath, 'utf8');
    const escapedId = cpId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockRe = new RegExp(`(## Checkpoint \\\`${escapedId}\\\` \\([^)]+\\)\\r?\\n(?:- \\*\\*Session\\*\\*: \\\`default\\\`))`);
    if (!blockRe.test(raw)) return false;
    const updated = raw.replace(blockRe, (m) => m.replace('`default`', () => `\`${sessionId}\``));
    atomicWriteFileSync(absPath, updated);
    return true;
  };
  return options?.alreadyLocked ? updateFn() : withSessionNoteLock(vaultDir, dateStr, updateFn);
}

export function appendSessionNote(
  vaultDir: string,
  dateStr: string,
  markdownBlock: string,
  options?: { alreadyLocked?: boolean; lockTimeoutMs?: number },
): string {
  ensureVaultStructure(vaultDir);
  const relPath = getSessionNoteRelPath(dateStr);
  const absPath = path.join(vaultDir, relPath);

  const writeBody = () => {
    if (!fs.existsSync(absPath)) {
      const now = new Date().toISOString();
      const header = [
        '---',
        `id: ${yamlStr(`session_${dateStr}`)}`,
        `title: ${yamlStr(`Session Log ${dateStr}`)}`,
        'type: session',
        'importance: 3',
        'status: active',
        'tags: ["session", "log"]',
        'files: []',
        'symbols: []',
        'links: []',
        'supersedes: null',
        'session_id: null',
        `created_at: ${yamlStr(now)}`,
        `updated_at: ${yamlStr(now)}`,
        '---',
        '',
        `# Session Log ${dateStr}`,
        '',
      ].join('\n');
      fs.writeFileSync(absPath, header + markdownBlock.trim() + '\n', 'utf8');
    } else {
      fs.appendFileSync(absPath, '\n\n' + markdownBlock.trim() + '\n', 'utf8');
    }
  };

  if (options?.alreadyLocked) {
    writeBody();
  } else {
    withSessionNoteLock(vaultDir, dateStr, writeBody, options?.lockTimeoutMs ?? 10_000);
  }
  return relPath;
}

export function restoreCheckpointsFromMarkdown(db: DatabaseSync, content: string): number {
  const clean = content.replace(/^\uFEFF/, '');
  const headerRe = /^## Checkpoint `([^`]+)` \(([^)]+)\)\s*$/gm;
  const matches: Array<{ id: string; createdAt: string; start: number; bodyStart: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(clean)) !== null) {
    matches.push({
      id: m[1].trim(),
      createdAt: m[2].trim(),
      start: m.index,
      bodyStart: m.index + m[0].length,
    });
  }
  if (matches.length === 0) return 0;

  const ins = db.prepare(`
    INSERT OR IGNORE INTO checkpoints (
      id, session_id, branch, goal, current_state,
      completed_json, next_steps_json, blockers_json, active_files_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let restored = 0;
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const end = i + 1 < matches.length ? matches[i + 1].start : clean.length;
    let block = clean.slice(cur.bodyStart, end);
    const subHeadingIdx = block.search(/\r?\n###\s+(?:Auto-Captured Turn Activity|Aborted Turn Activity|Turn Activity)\b/);
    if (subHeadingIdx >= 0) block = block.slice(0, subHeadingIdx);

    const getField = (label: string): string | null => {
      const fm = block.match(new RegExp(`^-\\s+\\*\\*${label}\\*\\*:\\s*(.+)$`, 'm'));
      return fm ? fm[1].trim() : null;
    };

    const rawSession = getField('Session');
    const sessionId = rawSession ? rawSession.replace(/^`|`$/g, '').trim() || 'default' : 'default';
    const rawBranch = getField('Branch');
    const branch = rawBranch ? rawBranch.replace(/^`|`$/g, '').trim() || null : null;
    const goal = getField('Goal') ?? '';
    const currentState = getField('Current State') ?? '';
    if (!goal && !currentState) continue;

    const splitSemi = (raw: string | null): string[] =>
      raw ? raw.split(/;\s*/).map((s) => s.trim()).filter(Boolean) : [];

    const completed = splitSemi(getField('Completed'));
    const nextSteps = splitSemi(getField('Next Steps'));
    const blockers = splitSemi(getField('Blockers'));

    const rawFiles = getField('Active Files');
    let activeFiles: string[] = [];
    if (rawFiles) {
      const backticked = Array.from(rawFiles.matchAll(/`([^`]+)`/g)).map((x) => normalizeRelPath(x[1].trim()));
      activeFiles =
        backticked.length > 0
          ? backticked.filter(Boolean)
          : rawFiles.split(/,\s*/).map((s) => normalizeRelPath(s.trim())).filter(Boolean);
    }

    const res = ins.run(
      cur.id,
      sessionId,
      branch,
      goal,
      currentState,
      JSON.stringify(completed),
      JSON.stringify(nextSteps),
      JSON.stringify(blockers),
      JSON.stringify(activeFiles),
      cur.createdAt,
    );
    restored += Number(res.changes);
  }
  return restored;
}

export function upsertMemoryInDb(db: DatabaseSync, mem: MemoryRecord): void {
  db.prepare(`
    INSERT INTO memories (
      id, title, type, body, importance, status,
      tags_json, files_json, symbols_json, links_json,
      supersedes, session_id, branch, md_path, content_hash,
      file_mtime_ms, file_size,
      access_count, evidence_count, confidence, created_at, updated_at, last_accessed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      type = excluded.type,
      body = excluded.body,
      importance = excluded.importance,
      status = excluded.status,
      tags_json = excluded.tags_json,
      files_json = excluded.files_json,
      symbols_json = excluded.symbols_json,
      links_json = excluded.links_json,
      supersedes = excluded.supersedes,
      session_id = excluded.session_id,
      branch = excluded.branch,
      md_path = excluded.md_path,
      content_hash = excluded.content_hash,
      file_mtime_ms = excluded.file_mtime_ms,
      file_size = excluded.file_size,
      evidence_count = excluded.evidence_count,
      confidence = excluded.confidence,
      updated_at = excluded.updated_at
  `).run(
    mem.id,
    mem.title,
    mem.type,
    mem.body,
    mem.importance,
    mem.status,
    JSON.stringify(mem.tags),
    JSON.stringify(mem.files),
    JSON.stringify(mem.symbols),
    JSON.stringify(mem.links),
    mem.supersedes,
    mem.session_id,
    mem.branch ?? null,
    mem.md_path,
    mem.content_hash,
    mem.file_mtime_ms ?? 0,
    mem.file_size ?? 0,
    mem.access_count,
    Math.max(1, Math.round(mem.evidence_count ?? 1)),
    Number(Math.max(0.1, Math.min(1, mem.confidence ?? 0.7)).toFixed(2)),
    mem.created_at,
    mem.updated_at,
    mem.last_accessed_at,
  );

  db.prepare('DELETE FROM memories_fts WHERE id = ?').run(mem.id);
  db.prepare(
    'INSERT INTO memories_fts (id, title, body, tags, files, symbols) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    mem.id,
    foldFtsText(mem.title),
    foldFtsText(mem.body),
    foldFtsText(mem.tags.join(' ')),
    foldFtsText(mem.files.join(' ')),
    foldFtsText(mem.symbols.join(' ')),
  );

  db.prepare('DELETE FROM edges WHERE source_id = ?').run(mem.id);
  const insertEdge = db.prepare(
    'INSERT OR IGNORE INTO edges (source_id, target_id, relation, weight) VALUES (?, ?, ?, ?)',
  );
  for (const f of mem.files) {
    insertEdge.run(mem.id, f, 'mentions_file', 1.2);
  }
  for (const s of mem.symbols) {
    insertEdge.run(mem.id, s, 'mentions_symbol', 1.1);
  }
  for (const l of mem.links) {
    insertEdge.run(mem.id, l, 'wikilink', 1.0);
  }
  if (mem.supersedes) {
    insertEdge.run(mem.id, mem.supersedes, 'supersedes', 1.5);
  }
}

function walkMarkdownFiles(dir: string, rootDir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const rel = normalizeRelPath(path.relative(rootDir, full));
      if (rel === '06-CodeGraph') continue;
      walkMarkdownFiles(full, rootDir, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      const rel = normalizeRelPath(path.relative(rootDir, full));
      if (rel === '_Home.md') continue;
      out.push(rel);
    }
  }
  return out;
}

export function syncVaultToDb(vaultDir: string, db: DatabaseSync): VaultSyncResult {
  ensureVaultStructure(vaultDir);
  const files = walkMarkdownFiles(vaultDir, vaultDir);
  const existingRows = db
    .prepare('SELECT id, md_path, content_hash, file_mtime_ms, file_size FROM memories')
    .all() as Array<{
      id: string;
      md_path: string;
      content_hash: string;
      file_mtime_ms: number;
      file_size: number;
    }>;

  const byPath = new Map<
    string,
    { id: string; content_hash: string; file_mtime_ms: number; file_size: number }
  >();
  for (const row of existingRows) {
    byPath.set(normalizeRelPath(row.md_path), {
      id: row.id,
      content_hash: row.content_hash,
      file_mtime_ms: row.file_mtime_ms,
      file_size: row.file_size,
    });
  }

  const cpCount = (db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get() as { c: number }).c;
  const seenIds = new Set<string>();
  let added = 0;
  let updated = 0;
  let unchanged = 0;

  interface StagedNote {
    relPath: string;
    mtimeMs: number;
    size: number;
    content: string;
    hash: string;
    existingId: string | null;
    needsCpRestore: boolean;
    parsed: MemoryRecord | null;
  }
  const toCommit: StagedNote[] = [];
  const touchMetaOnly: Array<{ id: string; mtimeMs: number; size: number }> = [];

  for (const relPath of files) {
    const absPath = path.join(vaultDir, relPath);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(absPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }
    const mtimeMs = Math.trunc(stat.mtimeMs);
    const size = stat.size;
    const existing = byPath.get(relPath);
    const needsCpRestore = cpCount === 0 && relPath.startsWith('01-Sessions/');

    if (
      !needsCpRestore &&
      existing &&
      existing.file_mtime_ms > 0 &&
      existing.file_mtime_ms === mtimeMs &&
      existing.file_size === size
    ) {
      seenIds.add(existing.id);
      unchanged++;
      continue;
    }

    let content: string;
    try {
      content = fs.readFileSync(absPath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }
    const hash = sha256(content);
    if (!needsCpRestore && existing && existing.content_hash === hash) {
      touchMetaOnly.push({ id: existing.id, mtimeMs, size });
      seenIds.add(existing.id);
      unchanged++;
      continue;
    }

    const parsed = existing && existing.content_hash === hash ? null : parseMemoryNote(content, relPath);
    if (parsed) {
      parsed.file_mtime_ms = mtimeMs;
      parsed.file_size = size;
      seenIds.add(parsed.id);
    } else if (existing) {
      seenIds.add(existing.id);
    }
    toCommit.push({
      relPath,
      mtimeMs,
      size,
      content,
      hash,
      existingId: existing?.id ?? null,
      needsCpRestore,
      parsed,
    });
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    const touchStmt = db.prepare('UPDATE memories SET file_mtime_ms = ?, file_size = ? WHERE id = ?');
    for (const tm of touchMetaOnly) {
      touchStmt.run(tm.mtimeMs, tm.size, tm.id);
    }
    for (const item of toCommit) {
      if (item.needsCpRestore) {
        restoreCheckpointsFromMarkdown(db, item.content);
      }
      if (!item.parsed) {
        if (item.existingId) {
          touchStmt.run(item.mtimeMs, item.size, item.existingId);
          unchanged++;
        }
        continue;
      }
      const idExists = db.prepare('SELECT 1 FROM memories WHERE id = ?').get(item.parsed.id);
      upsertMemoryInDb(db, item.parsed);
      if (idExists) updated++;
      else added++;
    }

    let removed = 0;
    for (const row of existingRows) {
      if (!seenIds.has(row.id)) {
        db.prepare('DELETE FROM memories WHERE id = ?').run(row.id);
        db.prepare('DELETE FROM memories_fts WHERE id = ?').run(row.id);
        db.prepare('DELETE FROM edges WHERE source_id = ?').run(row.id);
        db.prepare("DELETE FROM edges WHERE target_id = ? AND relation IN ('wikilink', 'supersedes')").run(row.id);
        db.prepare('DELETE FROM memory_embeddings WHERE id = ?').run(row.id);
        removed++;
      }
    }
    db.exec('COMMIT');
    return { added, updated, removed, unchanged };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function rebuildHomeMoc(vaultDir: string, db: DatabaseSync): string {
  ensureVaultStructure(vaultDir);
  const pinned = db
    .prepare("SELECT id, title, md_path FROM memories WHERE type = 'pin' AND status = 'active' ORDER BY importance DESC, updated_at DESC LIMIT 12")
    .all() as Array<{ id: string; title: string; md_path: string }>;

  const tasks = db
    .prepare("SELECT id, title, md_path, importance FROM memories WHERE type = 'task' AND status = 'active' ORDER BY importance DESC, updated_at DESC LIMIT 12")
    .all() as Array<{ id: string; title: string; md_path: string; importance: number }>;

  const recent = db
    .prepare("SELECT id, title, type, md_path, updated_at FROM memories WHERE status = 'active' AND type NOT IN ('pin', 'task', 'session') ORDER BY updated_at DESC LIMIT 15")
    .all() as Array<{ id: string; title: string; type: string; md_path: string; updated_at: string }>;

  const latestCp = db
    .prepare('SELECT goal, current_state, next_steps_json, blockers_json, active_files_json, created_at FROM checkpoints ORDER BY created_at DESC LIMIT 1')
    .get() as
    | {
        goal: string;
        current_state: string;
        next_steps_json: string;
        blockers_json: string;
        active_files_json: string;
        created_at: string;
      }
    | undefined;

  const hotspots = db
    .prepare(`
      SELECT cf.path, cf.language, cf.loc, cf.churn,
        (SELECT COUNT(*) FROM code_edges ce WHERE ce.target_file = cf.path) AS incoming
      FROM code_files cf
      ORDER BY incoming DESC, cf.churn DESC, cf.loc DESC
      LIMIT 10
    `)
    .all() as Array<{ path: string; language: string; loc: number; churn: number; incoming: number }>;

  const linkFor = (mdPath: string, title: string) => {
    const noteName = mdPath.replace(/\.md$/, '');
    return `[[${noteName}|${title}]]`;
  };

  const lines: string[] = [
    '# Agy-mem Dashboard (`_Home`)',
    '',
    `> Auto-updated at \`${new Date().toISOString()}\``,
    '',
    '## Pinned Invariants',
    ...(pinned.length > 0 ? pinned.map((p) => `- ${linkFor(p.md_path, p.title)}`) : ['- *(none yet)*']),
    '',
    '## Latest Checkpoint',
  ];

  if (latestCp) {
    const nextSteps = safeJsonArray(latestCp.next_steps_json);
    const blockers = safeJsonArray(latestCp.blockers_json);
    lines.push(`- **Goal**: ${latestCp.goal}`);
    lines.push(`- **State**: ${latestCp.current_state}`);
    lines.push(`- **Saved**: ${latestCp.created_at}`);
    if (nextSteps.length > 0) lines.push(`- **Next**: ${nextSteps.join(' | ')}`);
    if (blockers.length > 0) lines.push(`- **Blockers**: ${blockers.join(' | ')}`);
  } else {
    lines.push('- *(no checkpoints yet)*');
  }

  lines.push('', '## Active Tasks');
  lines.push(...(tasks.length > 0 ? tasks.map((t) => `- [P${t.importance}] ${linkFor(t.md_path, t.title)}`) : ['- *(no active tasks)*']));

  lines.push('', '## Recent Decisions, Bugs & Architecture');
  lines.push(...(recent.length > 0 ? recent.map((r) => `- \`${r.type}\` ${linkFor(r.md_path, r.title)}`) : ['- *(none yet)*']));

  lines.push('', '## Top CodeGraph Hotspots');
  lines.push(
    ...(hotspots.length > 0
      ? hotspots.map((h) => `- [[06-CodeGraph/${codeNoteSlug(h.path)}|${h.path}]] (${h.language}, ${h.loc} LOC, ${h.incoming} callers, churn ${h.churn})`)
      : ['- *(run `agymem_codegraph_index` to populate)*']),
  );
  lines.push('');

  const homePath = path.join(vaultDir, '_Home.md');
  atomicWriteFileSync(homePath, lines.join('\n'));
  return '_Home.md';
}
