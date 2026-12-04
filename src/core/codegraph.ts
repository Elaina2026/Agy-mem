import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeRelPath, slugify } from './paths.js';
import { ensureVaultStructure, sha256 } from './vault.js';

export interface CodeSymbol {
  id: string;
  file_path: string;
  name: string;
  kind: string;
  line_start: number;
  line_end: number;
  signature: string;
  exported: number;
}

export interface CodeEdge {
  source_file: string;
  target_file: string;
  symbol_name: string;
  relation: string;
}

export interface CodeGraphIndexResult {
  totalFiles: number;
  indexed: number;
  skipped: number;
  removed: number;
  symbols: number;
  edges: number;
  vaultNotesWritten: number;
}

export interface FusedMemorySummary {
  id: string;
  title: string;
  type: string;
  importance: number;
  status: string;
  md_path: string;
  snippet: string;
}

export interface CodeGraphQueryResult {
  target: string;
  matchedFiles: Array<{
    path: string;
    language: string;
    loc: number;
    churn: number;
    symbols: CodeSymbol[];
    imports: string[];
    importers: string[];
    callers: Array<{ file: string; symbol: string }>;
    transitiveImporters?: Array<{ file: string; hop: number }>;
  }>;
  matchedSymbols: CodeSymbol[];
  fusedMemories: FusedMemorySummary[];
}

export const IGNORE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.agy-mem',
  '.vanillamem',
  '.cookiemem',
  '.cookiegli',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'vendor',
  '.obsidian',
  '.turbo',
  '.svelte-kit',
  'out',
  '.cache',
  'storybook-static',
  '.parcel-cache',
  '.pytest_cache',
]);

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.cs': 'csharp',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.rb': 'ruby',
  '.php': 'php',
  '.sh': 'shell',
  '.ps1': 'powershell',
};

const MAX_FILE_SIZE = 512 * 1024;

interface ExtractedFileData {
  symbols: CodeSymbol[];
  rawImports: string[];
}

export function detectLanguage(relPath: string): string | null {
  const ext = path.extname(relPath).toLowerCase();
  return EXT_TO_LANG[ext] ?? null;
}

const BRACE_LANGUAGES = new Set([
  'typescript',
  'javascript',
  'go',
  'rust',
  'java',
  'csharp',
  'cpp',
  'c',
  'php',
]);

const CONTROL_KEYWORDS = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'else',
  'do',
  'try',
  'finally',
  'with',
  'return',
  'throw',
  'new',
  'typeof',
  'super',
  'function',
]);

function countBraces(line: string): number {
  let delta = 0;
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') break;
    if (ch === '{') delta++;
    else if (ch === '}') delta--;
  }
  return delta;
}

function computeLineEnd(lines: string[], startIdx: number, language: string): number {
  if (language === 'python') {
    const baseIndent = lines[startIdx].search(/\S/);
    if (baseIndent < 0) return startIdx + 1;
    let lastBody = startIdx;
    const maxScan = Math.min(lines.length, startIdx + 300);
    for (let j = startIdx + 1; j < maxScan; j++) {
      const trimmed = lines[j].trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = lines[j].search(/\S/);
      if (indent <= baseIndent) break;
      lastBody = j;
    }
    return lastBody + 1;
  }

  if (!BRACE_LANGUAGES.has(language)) {
    return startIdx + 1;
  }

  let depth = 0;
  let opened = false;
  const maxScan = Math.min(lines.length, startIdx + 300);
  for (let j = startIdx; j < maxScan; j++) {
    const delta = countBraces(lines[j]);
    if (lines[j].includes('{')) opened = true;
    depth += delta;
    if (opened && depth <= 0) {
      return j + 1;
    }
  }
  return startIdx + 1;
}

export function extractCodeStructure(
  relPath: string,
  content: string,
  language: string,
): ExtractedFileData {
  const lines = content.split(/\r?\n/);
  const symbols: CodeSymbol[] = [];
  const rawImports = new Set<string>();
  const seenSymbols = new Set<string>();
  const classStack: Array<{ name: string; baseDepth: number }> = [];
  let braceDepth = 0;

  const pushSym = (name: string, kind: string, lineIdx: number, signature: string, exported: boolean) => {
    if (!name || seenSymbols.has(`${kind}:${name}:${lineIdx}`)) return;
    seenSymbols.add(`${kind}:${name}:${lineIdx}`);
    symbols.push({
      id: `${relPath}#${name}:${lineIdx + 1}`,
      file_path: relPath,
      name,
      kind,
      line_start: lineIdx + 1,
      line_end: computeLineEnd(lines, lineIdx, language),
      signature: signature.trim().slice(0, 140),
      exported: exported ? 1 : 0,
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const depthBefore = braceDepth;
    braceDepth += countBraces(line);
    while (classStack.length > 0 && braceDepth <= classStack[classStack.length - 1].baseDepth) {
      classStack.pop();
    }

    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      if (language !== 'python') continue;
    }

    if (language === 'typescript' || language === 'javascript') {
      const imp1 = trimmed.match(/^(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/);
      if (imp1) rawImports.add(imp1[1]);
      const impMulti = trimmed.match(/^(?:\}\s*)?from\s+['"]([^'"]+)['"]/);
      if (impMulti) rawImports.add(impMulti[1]);
      const reqRe = /\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g;
      let rm: RegExpExecArray | null;
      while ((rm = reqRe.exec(trimmed)) !== null) rawImports.add(rm[1]);

      const fnMatch = trimmed.match(/^(export\s+)?(default\s+)?(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\(([^)]*)\)/);
      if (fnMatch) {
        pushSym(fnMatch[4], 'function', i, trimmed.replace(/\{.*$/, ''), Boolean(fnMatch[1]));
        continue;
      }
      const clsMatch = trimmed.match(/^(export\s+)?(default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*)/);
      if (clsMatch) {
        pushSym(clsMatch[4], 'class', i, trimmed.replace(/\{.*$/, ''), Boolean(clsMatch[1]));
        if (line.includes('{') && braceDepth > depthBefore) {
          classStack.push({ name: clsMatch[4], baseDepth: depthBefore });
        }
        continue;
      }
      const ifaceMatch = trimmed.match(/^(export\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)/);
      if (ifaceMatch) {
        pushSym(ifaceMatch[3], ifaceMatch[2], i, trimmed.replace(/\{.*$/, ''), Boolean(ifaceMatch[1]));
        continue;
      }
      const arrowMatch = trimmed.match(
        /^(export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:<[^>]+>\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/,
      );
      if (arrowMatch) {
        pushSym(arrowMatch[2], 'function', i, trimmed.replace(/=>.*$/, '=> ...'), Boolean(arrowMatch[1]));
        continue;
      }
      if (classStack.length > 0 && depthBefore === classStack[classStack.length - 1].baseDepth + 1) {
        const methodMatch = trimmed.match(
          /^(?:(?:public|private|protected|static|readonly|async|override|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^)]*\)\s*(?::[^{;]+)?\{/,
        );
        if (methodMatch && !CONTROL_KEYWORDS.has(methodMatch[1])) {
          const isPriv = /^(?:private|protected)\b/.test(trimmed);
          const clsName = classStack[classStack.length - 1].name;
          pushSym(`${clsName}.${methodMatch[1]}`, 'method', i, trimmed.replace(/\{.*$/, ''), !isPriv);
          continue;
        }
      }
    } else if (language === 'python') {
      const pyFrom = trimmed.match(/^from\s+([.\w]+)\s+import\s+/);
      if (pyFrom) rawImports.add(pyFrom[1]);
      const pyImp = trimmed.match(/^import\s+([\w.]+)/);
      if (pyImp) rawImports.add(pyImp[1]);

      const pyDef = trimmed.match(/^(async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/);
      if (pyDef) {
        pushSym(pyDef[2], 'function', i, trimmed.replace(/:.*$/, ''), !pyDef[2].startsWith('_'));
        continue;
      }
      const pyCls = trimmed.match(/^class\s+([A-Za-z_]\w*)/);
      if (pyCls) {
        pushSym(pyCls[1], 'class', i, trimmed.replace(/:.*$/, ''), !pyCls[1].startsWith('_'));
        continue;
      }
    } else if (language === 'go') {
      const goImp = trimmed.match(/^"([^"]+)"$/);
      if (goImp) rawImports.add(goImp[1]);
      const goFn = trimmed.match(/^func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*)\s*\(/);
      if (goFn) {
        pushSym(goFn[1], 'function', i, trimmed.replace(/\{.*$/, ''), /^[A-Z]/.test(goFn[1]));
      }
      const goType = trimmed.match(/^type\s+([A-Za-z_]\w*)\s+(struct|interface)/);
      if (goType) {
        pushSym(goType[1], goType[2], i, trimmed.replace(/\{.*$/, ''), /^[A-Z]/.test(goType[1]));
      }
    } else if (language === 'rust') {
      const rsUse = trimmed.match(/^(?:pub\s+)?use\s+([^;]+);/);
      if (rsUse) rawImports.add(rsUse[1]);
      const rsFn = trimmed.match(/^(pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/);
      if (rsFn) {
        pushSym(rsFn[2], 'function', i, trimmed.replace(/\{.*$/, ''), Boolean(rsFn[1]));
      }
      const rsType = trimmed.match(/^(pub\s+)?(struct|enum|trait)\s+([A-Za-z_]\w*)/);
      if (rsType) {
        pushSym(rsType[3], rsType[2], i, trimmed.replace(/\{.*$/, ''), Boolean(rsType[1]));
      }
    } else {
      const genFn = trimmed.match(/^(?:export\s+|public\s+|private\s+|protected\s+)?(?:static\s+)?(?:function|def|fn|func)\s+([A-Za-z_]\w*)\s*\(/);
      if (genFn) {
        pushSym(genFn[1], 'function', i, trimmed.replace(/\{.*$/, ''), true);
      }
      const genCls = trimmed.match(/^(?:export\s+|public\s+)?class\s+([A-Za-z_]\w*)/);
      if (genCls) {
        pushSym(genCls[1], 'class', i, trimmed.replace(/\{.*$/, ''), true);
      }
    }
  }

  return { symbols, rawImports: Array.from(rawImports) };
}

interface TsAliasRule {
  scopePrefix: string; // '' for root tsconfig, or 'sub/' for subproject
  prefix: string;      // e.g. '@/'
  suffix: string;      // e.g. ''
  targets: string[];   // e.g. ['src/']
}

function stripJsonComments(raw: string): string {
  return raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/,\s*([}\]])/g, '$1');
}

function readTsConfigMerged(
  tscPath: string,
  visited = new Set<string>(),
): { baseUrl?: string; paths?: Record<string, string[]> } {
  const abs = path.resolve(tscPath);
  if (visited.has(abs) || !fs.existsSync(abs)) return {};
  visited.add(abs);
  try {
    const parsed = JSON.parse(stripJsonComments(fs.readFileSync(abs, 'utf8'))) as {
      extends?: string;
      compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> };
    };
    let parent: { baseUrl?: string; paths?: Record<string, string[]> } = {};
    if (typeof parsed.extends === 'string' && parsed.extends.startsWith('.')) {
      let extPath = path.resolve(path.dirname(abs), parsed.extends);
      if (!extPath.endsWith('.json') && fs.existsSync(`${extPath}.json`)) {
        extPath = `${extPath}.json`;
      }
      parent = readTsConfigMerged(extPath, visited);
    }
    return {
      baseUrl: parsed.compilerOptions?.baseUrl ?? parent.baseUrl,
      paths: {
        ...(parent.paths ?? {}),
        ...(parsed.compilerOptions?.paths ?? {}),
      },
    };
  } catch {
    return {};
  }
}

function loadTsConfigAliases(workspace: string): TsAliasRule[] {
  const rules: TsAliasRule[] = [];
  const candidates: Array<{ dir: string; scopePrefix: string }> = [{ dir: workspace, scopePrefix: '' }];
  try {
    for (const entry of fs.readdirSync(workspace, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || IGNORE_DIRS.has(entry.name)) continue;
      const lvl1Dir = path.join(workspace, entry.name);
      const lvl1Prefix = `${entry.name}/`;
      candidates.push({ dir: lvl1Dir, scopePrefix: lvl1Prefix });
      try {
        for (const sub of fs.readdirSync(lvl1Dir, { withFileTypes: true })) {
          if (!sub.isDirectory() || sub.name.startsWith('.') || IGNORE_DIRS.has(sub.name)) continue;
          candidates.push({
            dir: path.join(lvl1Dir, sub.name),
            scopePrefix: `${lvl1Prefix}${sub.name}/`,
          });
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  for (const { dir, scopePrefix } of candidates) {
    const tscPath = path.join(dir, 'tsconfig.json');
    if (!fs.existsSync(tscPath)) continue;
    const opts = readTsConfigMerged(tscPath);
    const baseUrl = normalizeRelPath(opts.baseUrl || '.').replace(/^\.$/, '');
    const pathsMap = opts.paths || {};
    for (const [pattern, targets] of Object.entries(pathsMap)) {
      if (!Array.isArray(targets) || targets.length === 0) continue;
      const starIdx = pattern.indexOf('*');
      const prefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
      const suffix = starIdx >= 0 ? pattern.slice(starIdx + 1) : '';
      const normTargets = targets.map((t) => {
        const clean = normalizeRelPath(t).replace(/\*.*$/, '');
        const joined = baseUrl ? normalizeRelPath(path.posix.join(baseUrl, clean)) : clean;
        return scopePrefix ? normalizeRelPath(path.posix.join(scopePrefix, joined)) : joined;
      });
      rules.push({ scopePrefix, prefix, suffix, targets: normTargets });
    }
  }
  return rules;
}

function matchPathCandidates(joined: string, allFilesSet: Set<string>): string | null {
  const clean = normalizeRelPath(joined);
  const candidates = [
    clean,
    clean.replace(/\.(js|mjs|cjs|jsx)$/, '.ts'),
    clean.replace(/\.(js|mjs|cjs|jsx)$/, '.tsx'),
    `${clean}.ts`,
    `${clean}.tsx`,
    `${clean}.js`,
    `${clean}.mjs`,
    `${clean}.py`,
    `${clean}/index.ts`,
    `${clean}/index.tsx`,
    `${clean}/index.js`,
    `${clean}/__init__.py`,
  ];
  for (const c of candidates) {
    if (allFilesSet.has(c)) return c;
  }
  return null;
}

function resolveImportTarget(
  sourceRelPath: string,
  rawImport: string,
  allFilesSet: Set<string>,
  aliasRules: TsAliasRule[] = [],
): string | null {
  if (rawImport.startsWith('.')) {
    const sourceDir = path.posix.dirname(sourceRelPath);
    const joined = normalizeRelPath(path.posix.join(sourceDir, rawImport));
    return matchPathCandidates(joined, allFilesSet);
  }

  for (const rule of aliasRules) {
    if (rule.scopePrefix && !sourceRelPath.startsWith(rule.scopePrefix)) continue;
    if (rawImport.startsWith(rule.prefix) && rawImport.endsWith(rule.suffix)) {
      const mid = rawImport.slice(
        rule.prefix.length,
        rule.suffix.length > 0 ? -rule.suffix.length : undefined,
      );
      for (const t of rule.targets) {
        const hit = matchPathCandidates(`${t}${mid}`, allFilesSet);
        if (hit) return hit;
      }
    }
  }

  // Python dotted module or workspace-relative path
  const asPyPath = `${rawImport.replace(/\./g, '/')}.py`;
  if (allFilesSet.has(asPyPath)) return asPyPath;
  const asPyInit = `${rawImport.replace(/\./g, '/')}/__init__.py`;
  if (allFilesSet.has(asPyInit)) return asPyInit;
  return null;
}

function extractCallEdges(
  db: DatabaseSync,
  sourceRel: string,
  content: string,
  importedTargets: string[],
  insEdge: ReturnType<DatabaseSync['prepare']>,
): void {
  if (importedTargets.length === 0) return;
  const placeholders = importedTargets.map(() => '?').join(', ');
  const targetSyms = db
    .prepare(
      `SELECT file_path, name FROM code_symbols WHERE file_path IN (${placeholders}) AND exported = 1`,
    )
    .all(...importedTargets) as Array<{ file_path: string; name: string }>;

  for (const sym of targetSyms) {
    if (sym.name.length < 2) continue;
    const escaped = sym.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const callRe = new RegExp(`\\b${escaped}\\s*\\(`);
    if (callRe.test(content)) {
      insEdge.run(sourceRel, sym.file_path, sym.name, 'calls');
    }
  }
}

function loadGitignoreMatcher(workspace: string): (relPath: string, isDir: boolean) => boolean {
  const giPath = path.join(workspace, '.gitignore');
  if (!fs.existsSync(giPath)) return () => false;
  try {
    const raw = fs.readFileSync(giPath, 'utf8');
    const rules: Array<{ dirOnly: boolean; anchored: boolean; re: RegExp; baseNameOnly: boolean }> = [];
    for (const rawLine of raw.split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;
      const dirOnly = trimmed.endsWith('/');
      let pat = dirOnly ? trimmed.slice(0, -1) : trimmed;
      const anchored = pat.startsWith('/');
      if (anchored) pat = pat.slice(1);
      if (!pat) continue;
      const baseNameOnly = !anchored && !pat.includes('/');
      const regexBody = pat
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*\*/g, '<<<GLOBSTAR>>>')
        .replace(/\*/g, '[^/]*')
        .replace(/\?/g, '[^/]')
        .replace(/<<<GLOBSTAR>>>/g, '.*');
      const re = baseNameOnly
        ? new RegExp(`^${regexBody}$`)
        : new RegExp(`^${regexBody}(?:/.*)?$`);
      rules.push({ dirOnly, anchored, re, baseNameOnly });
    }
    if (rules.length === 0) return () => false;
    return (relPath: string, isDir: boolean) => {
      const norm = normalizeRelPath(relPath);
      const base = path.posix.basename(norm);
      for (const r of rules) {
        if (r.dirOnly && !isDir) continue;
        if (r.baseNameOnly) {
          if (r.re.test(base)) return true;
        } else if (r.re.test(norm)) {
          return true;
        }
      }
      return false;
    };
  } catch {
    return () => false;
  }
}

function walkWorkspaceCodeFiles(
  dir: string,
  workspaceRoot: string,
  out: string[] = [],
  isIgnored: (relPath: string, isDir: boolean) => boolean = () => false,
): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (IGNORE_DIRS.has(entry.name) || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    const rel = normalizeRelPath(path.relative(workspaceRoot, full));
    const isDir = entry.isDirectory();
    if (isIgnored(rel, isDir)) continue;
    if (isDir) {
      walkWorkspaceCodeFiles(full, workspaceRoot, out, isIgnored);
    } else if (entry.isFile()) {
      if (detectLanguage(rel)) {
        out.push(rel);
      }
    }
  }
  return out;
}

function upsertFileAndSymbols(
  db: DatabaseSync,
  relPath: string,
  language: string,
  content: string,
  mtimeMs: number,
  size: number,
  incrementChurn: boolean,
): ExtractedFileData {
  const loc = content.split(/\r?\n/).length;
  const hash = sha256(content);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO code_files (path, language, loc, mtime_ms, size, hash, churn, indexed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      language = excluded.language,
      loc = excluded.loc,
      mtime_ms = excluded.mtime_ms,
      size = excluded.size,
      hash = excluded.hash,
      churn = code_files.churn + ?,
      indexed_at = excluded.indexed_at
  `).run(relPath, language, loc, mtimeMs, size, hash, incrementChurn ? 1 : 0, now, incrementChurn ? 1 : 0);

  const extracted = extractCodeStructure(relPath, content, language);
  db.prepare('DELETE FROM code_symbols WHERE file_path = ?').run(relPath);
  const insSym = db.prepare(`
    INSERT INTO code_symbols (id, file_path, name, kind, line_start, line_end, signature, exported)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of extracted.symbols) {
    insSym.run(s.id, s.file_path, s.name, s.kind, s.line_start, s.line_end, s.signature, s.exported);
  }
  return extracted;
}

export function indexSingleFile(
  workspace: string,
  absOrRelPath: string,
  db: DatabaseSync,
  incrementChurn = true,
): boolean {
  const absPath = path.isAbsolute(absOrRelPath)
    ? absOrRelPath
    : path.join(workspace, absOrRelPath);
  if (!fs.existsSync(absPath)) return false;
  const relPath = normalizeRelPath(path.relative(workspace, absPath));
  if (relPath.startsWith('..') || relPath.split('/').some((seg) => IGNORE_DIRS.has(seg))) {
    return false;
  }
  const lang = detectLanguage(relPath);
  if (!lang) return false;
  const stat = fs.statSync(absPath);
  if (!stat.isFile() || stat.size > MAX_FILE_SIZE) return false;

  const content = fs.readFileSync(absPath, 'utf8');
  const allRows = db.prepare('SELECT path FROM code_files').all() as Array<{ path: string }>;
  const allFilesSet = new Set(allRows.map((r) => r.path));
  allFilesSet.add(relPath);
  const aliasRules = loadTsConfigAliases(workspace);

  db.exec('BEGIN IMMEDIATE');
  try {
    const extracted = upsertFileAndSymbols(
      db,
      relPath,
      lang,
      content,
      stat.mtimeMs,
      stat.size,
      incrementChurn,
    );
    db.prepare('DELETE FROM code_edges WHERE source_file = ?').run(relPath);
    const insEdge = db.prepare(
      'INSERT OR IGNORE INTO code_edges (source_file, target_file, symbol_name, relation) VALUES (?, ?, ?, ?)',
    );
    const importedTargets: string[] = [];
    for (const rawImp of extracted.rawImports) {
      const target = resolveImportTarget(relPath, rawImp, allFilesSet, aliasRules);
      if (target && target !== relPath) {
        insEdge.run(relPath, target, '', 'imports');
        importedTargets.push(target);
      }
    }
    extractCallEdges(db, relPath, content, importedTargets, insEdge);
    db.exec('COMMIT');
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function exportCodeGraphVaultNotes(
  vaultDir: string,
  db: DatabaseSync,
  maxNotes = 60,
): number {
  ensureVaultStructure(vaultDir);
  const files = db
    .prepare(`
      SELECT cf.path, cf.language, cf.loc, cf.churn,
        (SELECT COUNT(*) FROM code_edges ce WHERE ce.target_file = cf.path) AS incoming
      FROM code_files cf
      ORDER BY incoming DESC, cf.churn DESC, cf.loc DESC
      LIMIT ?
    `)
    .all(maxNotes) as Array<{ path: string; language: string; loc: number; churn: number; incoming: number }>;

  const codeGraphDir = path.join(vaultDir, '06-CodeGraph');
  const desiredNames = new Set<string>();
  let written = 0;

  for (const f of files) {
    const noteFile = `code-${slugify(f.path)}.md`;
    desiredNames.add(noteFile);

    const syms = db
      .prepare('SELECT name, kind, line_start, signature, exported FROM code_symbols WHERE file_path = ? ORDER BY line_start ASC LIMIT 40')
      .all(f.path) as Array<{ name: string; kind: string; line_start: number; signature: string; exported: number }>;

    const imports = db
      .prepare("SELECT target_file FROM code_edges WHERE source_file = ? AND relation = 'imports'")
      .all(f.path) as Array<{ target_file: string }>;

    const importers = db
      .prepare("SELECT source_file FROM code_edges WHERE target_file = ? AND relation = 'imports'")
      .all(f.path) as Array<{ source_file: string }>;

    const linkedMemories = db
      .prepare(`
        SELECT m.id, m.title, m.type, m.md_path
        FROM memories m
        JOIN edges e ON e.source_id = m.id
        WHERE e.target_id = ? AND m.status = 'active'
        LIMIT 15
      `)
      .all(f.path) as Array<{ id: string; title: string; type: string; md_path: string }>;

    const lines = [
      '---',
      `file_path: ${JSON.stringify(f.path)}`,
      `language: ${f.language}`,
      `loc: ${f.loc}`,
      `churn: ${f.churn}`,
      `importers: ${f.incoming}`,
      'tags: ["codegraph"]',
      '---',
      '',
      `# Code: \`${f.path}\``,
      '',
      `- Language: \`${f.language}\` | LOC: \`${f.loc}\` | Churn: \`${f.churn}\` | Callers: \`${f.incoming}\` | #codegraph`,
      '',
      '## Imports (Dependencies)',
      ...(imports.length > 0
        ? imports.map((imp) => `- [[code-${slugify(imp.target_file)}|${imp.target_file}]]`)
        : ['- *(none)*']),
      '',
      '## Importers (Blast Radius)',
      ...(importers.length > 0
        ? importers.map((imp) => `- [[code-${slugify(imp.source_file)}|${imp.source_file}]]`)
        : ['- *(none)*']),
      '',
      '## Linked Memories',
      ...(linkedMemories.length > 0
        ? linkedMemories.map((m) => `- \`${m.type}\` [[${m.md_path.replace(/\.md$/, '')}|${m.title}]]`)
        : ['- *(no linked memories yet)*']),
      '',
      '## Symbols',
      ...(syms.length > 0
        ? syms.map((s) => `- L${s.line_start} \`${s.kind}\` **${s.name}**${s.exported ? ' *(exported)*' : ''}: \`${s.signature}\``)
        : ['- *(no top-level symbols extracted)*']),
      '',
    ];

    fs.writeFileSync(path.join(codeGraphDir, noteFile), lines.join('\n'), 'utf8');
    written++;
  }

  try {
    for (const entry of fs.readdirSync(codeGraphDir)) {
      if (/^code-.*\.md$/.test(entry) && !desiredNames.has(entry)) {
        try {
          fs.unlinkSync(path.join(codeGraphDir, entry));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }

  return written;
}

export function indexWorkspaceCodeGraph(
  workspace: string,
  db: DatabaseSync,
  options?: { exportVaultNotes?: boolean; vaultDir?: string; maxVaultNotes?: number },
): CodeGraphIndexResult {
  const isIgnored = loadGitignoreMatcher(workspace);
  const relFiles = walkWorkspaceCodeFiles(workspace, workspace, [], isIgnored);
  const allFilesSet = new Set(relFiles);

  const existingRows = db
    .prepare('SELECT path, mtime_ms, size FROM code_files')
    .all() as Array<{ path: string; mtime_ms: number; size: number }>;
  const hasCallsEdges =
    existingRows.length === 0 ||
    Boolean(db.prepare("SELECT 1 FROM code_edges WHERE relation = 'calls' LIMIT 1").get());
  const existingMap = hasCallsEdges
    ? new Map(existingRows.map((r) => [r.path, r]))
    : new Map<string, { path: string; mtime_ms: number; size: number }>();

  let indexed = 0;
  let skipped = 0;
  let removed = 0;
  const changedImports = new Map<string, { rawImports: string[]; content: string }>();
  const aliasRules = loadTsConfigAliases(workspace);

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const relPath of relFiles) {
      const absPath = path.join(workspace, relPath);
      let stat: fs.Stats;
      let content: string;
      try {
        stat = fs.statSync(absPath);
        if (stat.size > MAX_FILE_SIZE) {
          skipped++;
          continue;
        }
        const prev = existingMap.get(relPath);
        if (prev && prev.mtime_ms === stat.mtimeMs && prev.size === stat.size) {
          skipped++;
          continue;
        }
        content = fs.readFileSync(absPath, 'utf8');
      } catch {
        skipped++;
        continue;
      }
      const lang = detectLanguage(relPath)!;
      const extracted = upsertFileAndSymbols(
        db,
        relPath,
        lang,
        content,
        stat.mtimeMs,
        stat.size,
        false,
      );
      changedImports.set(relPath, { rawImports: extracted.rawImports, content });
      indexed++;
    }

    for (const prev of existingRows) {
      if (!allFilesSet.has(prev.path)) {
        db.prepare('DELETE FROM code_files WHERE path = ?').run(prev.path);
        db.prepare('DELETE FROM code_symbols WHERE file_path = ?').run(prev.path);
        db.prepare('DELETE FROM code_edges WHERE source_file = ? OR target_file = ?').run(
          prev.path,
          prev.path,
        );
        removed++;
      }
    }

    const insEdge = db.prepare(
      'INSERT OR IGNORE INTO code_edges (source_file, target_file, symbol_name, relation) VALUES (?, ?, ?, ?)',
    );
    for (const [sourceRel, data] of changedImports) {
      db.prepare('DELETE FROM code_edges WHERE source_file = ?').run(sourceRel);
      const importedTargets: string[] = [];
      for (const rawImp of data.rawImports) {
        const target = resolveImportTarget(sourceRel, rawImp, allFilesSet, aliasRules);
        if (target && target !== sourceRel) {
          insEdge.run(sourceRel, target, '', 'imports');
          importedTargets.push(target);
        }
      }
      extractCallEdges(db, sourceRel, data.content, importedTargets, insEdge);
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const symbolCount = (db.prepare('SELECT COUNT(*) AS c FROM code_symbols').get() as { c: number }).c;
  const edgeCount = (db.prepare('SELECT COUNT(*) AS c FROM code_edges').get() as { c: number }).c;

  let vaultNotesWritten = 0;
  if (options?.exportVaultNotes !== false && options?.vaultDir) {
    vaultNotesWritten = exportCodeGraphVaultNotes(
      options.vaultDir,
      db,
      options.maxVaultNotes ?? 60,
    );
  }

  return {
    totalFiles: relFiles.length,
    indexed,
    skipped,
    removed,
    symbols: symbolCount,
    edges: edgeCount,
    vaultNotesWritten,
  };
}

export function queryCodeGraph(
  _workspace: string,
  db: DatabaseSync,
  target: string,
  options?: { depth?: number },
): CodeGraphQueryResult {
  const depth = Math.max(1, Math.min(3, Math.round(options?.depth ?? 1)));
  const normTarget = normalizeRelPath(target.trim());
  const likePattern = `%${normTarget}%`;

  const fileRows = db
    .prepare('SELECT path, language, loc, churn FROM code_files WHERE path = ? OR path LIKE ? ORDER BY length(path) ASC LIMIT 10')
    .all(normTarget, likePattern) as Array<{ path: string; language: string; loc: number; churn: number }>;

  const matchedSymbols = db
    .prepare('SELECT id, file_path, name, kind, line_start, line_end, signature, exported FROM code_symbols WHERE name = ? OR name LIKE ? LIMIT 20')
    .all(target.trim(), `%${target.trim()}%`) as unknown as CodeSymbol[];

  const matchedFilePaths = new Set<string>(fileRows.map((f) => f.path));
  for (const s of matchedSymbols) {
    matchedFilePaths.add(s.file_path);
  }

  const matchedFiles = Array.from(matchedFilePaths).slice(0, 8).map((filePath) => {
    const info =
      fileRows.find((f) => f.path === filePath) ||
      (db.prepare('SELECT path, language, loc, churn FROM code_files WHERE path = ?').get(filePath) as {
        path: string;
        language: string;
        loc: number;
        churn: number;
      });
    const symbols = db
      .prepare('SELECT id, file_path, name, kind, line_start, line_end, signature, exported FROM code_symbols WHERE file_path = ? ORDER BY line_start ASC')
      .all(filePath) as unknown as CodeSymbol[];
    const imports = (
      db
        .prepare("SELECT target_file FROM code_edges WHERE source_file = ? AND relation = 'imports'")
        .all(filePath) as Array<{ target_file: string }>
    ).map((r) => r.target_file);
    const importers = (
      db
        .prepare("SELECT source_file FROM code_edges WHERE target_file = ? AND relation = 'imports'")
        .all(filePath) as Array<{ source_file: string }>
    ).map((r) => r.source_file);
    const callers = (
      db
        .prepare("SELECT source_file AS file, symbol_name AS symbol FROM code_edges WHERE target_file = ? AND relation = 'calls'")
        .all(filePath) as Array<{ file: string; symbol: string }>
    );

    let transitiveImporters: Array<{ file: string; hop: number }> | undefined;
    if (depth >= 2 && importers.length > 0) {
      const visited = new Set<string>([filePath, ...importers]);
      let frontier = [...importers];
      const collected: Array<{ file: string; hop: number }> = [];
      const impStmt = db.prepare(
        "SELECT source_file FROM code_edges WHERE target_file = ? AND relation = 'imports'",
      );
      for (let hop = 2; hop <= depth && frontier.length > 0 && collected.length < 50; hop++) {
        const nextFrontier: string[] = [];
        for (const f of frontier) {
          const rows = impStmt.all(f) as Array<{ source_file: string }>;
          for (const r of rows) {
            if (!visited.has(r.source_file)) {
              visited.add(r.source_file);
              nextFrontier.push(r.source_file);
              collected.push({ file: r.source_file, hop });
              if (collected.length >= 50) break;
            }
          }
          if (collected.length >= 50) break;
        }
        frontier = nextFrontier;
      }
      if (collected.length > 0) {
        transitiveImporters = collected;
      }
    }

    return {
      path: info.path,
      language: info.language,
      loc: info.loc,
      churn: info.churn,
      symbols,
      imports,
      importers,
      callers,
      ...(transitiveImporters ? { transitiveImporters } : {}),
    };
  });

  // Fused memories: match edges to any matched file or matched symbol
  const edgeTargets = new Set<string>([
    normTarget,
    target.trim(),
    ...Array.from(matchedFilePaths),
    ...matchedSymbols.map((s) => s.name),
  ]);
  const memoryMap = new Map<string, FusedMemorySummary>();
  const memStmt = db.prepare(`
    SELECT DISTINCT m.id, m.title, m.type, m.importance, m.status, m.md_path, m.body
    FROM memories m
    LEFT JOIN edges e ON e.source_id = m.id
    WHERE m.status = 'active' AND (e.target_id = ? OR m.files_json LIKE ? OR m.symbols_json LIKE ?)
    ORDER BY m.importance DESC, m.updated_at DESC
    LIMIT 10
  `);

  for (const t of edgeTargets) {
    const rows = memStmt.all(t, `%${t}%`, `%${t}%`) as Array<{
      id: string;
      title: string;
      type: string;
      importance: number;
      status: string;
      md_path: string;
      body: string;
    }>;
    for (const r of rows) {
      if (!memoryMap.has(r.id)) {
        memoryMap.set(r.id, {
          id: r.id,
          title: r.title,
          type: r.type,
          importance: r.importance,
          status: r.status,
          md_path: r.md_path,
          snippet: r.body.replace(/\s+/g, ' ').slice(0, 180),
        });
      }
    }
  }

  return {
    target,
    matchedFiles,
    matchedSymbols,
    fusedMemories: Array.from(memoryMap.values()),
  };
}
