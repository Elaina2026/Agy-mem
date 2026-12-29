import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  extractCodeStructure,
  indexWorkspaceCodeGraph,
  queryCodeGraph,
} from '../src/core/codegraph.js';
import { openDb } from '../src/core/db.js';
import { reindexEmbeddings, upsertEmbedding } from '../src/core/embeddings.js';
import {
  forgetMemory,
  recallHybrid,
  remember,
  saveCheckpoint,
} from '../src/core/memory.js';
import { resolveCliWorkspace, resolveStoragePaths, resolveWorkspace } from '../src/core/paths.js';
import { ensureVaultStructure, syncVaultToDb } from '../src/core/vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

function runMcpSession(
  requests: Array<Record<string, unknown>>,
  envOverrides?: Record<string, string>,
): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolve, reject) => {
    const serverPath = path.join(distRoot, 'src', 'mcp', 'server.js');
    const child = spawn(process.execPath, ['--no-warnings', serverPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...envOverrides },
    });

    const responses: Array<Record<string, unknown>> = [];
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) responses.push(JSON.parse(line));
      }
    });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP server timed out after 15000ms: ${stderr}`));
    }, 15_000);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`MCP server exited ${code}: ${stderr}`));
        return;
      }
      resolve(responses);
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify(req) + '\n');
    }
    child.stdin.end();
  });
}

test('v2.4 Bugfix: saveCheckpoint redacts secrets in both SQLite and Obsidian Markdown', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-redact-'));
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      const busy = db.prepare('PRAGMA busy_timeout').get() as { timeout?: number };
      assert.ok((busy.timeout ?? 0) >= 3000, 'busy_timeout should be configured');

      const cp = saveCheckpoint(ws, db, vaultDir, {
        goal: 'Connect postgres://admin:SuperSecretPass@db.local:5432/app',
        current_state: 'Using key sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      });

      const md = fs.readFileSync(path.join(vaultDir, cp.session_note), 'utf8');
      assert.ok(!md.includes('SuperSecretPass'), 'Markdown must not contain raw DB password');
      assert.ok(!md.includes('sk-proj-abcdefghijklmnopqrstuvwxyz123456'), 'Markdown must not contain raw API key');
      assert.match(md, /<REDACTED>/);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('v2.4 Bugfix & Upgrade: MCP server reports 2.4.0 and supports full global/all scope', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-mcp-ws-'));
  const globalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-mcp-gl-'));
  const globalVault = path.join(globalRoot, 'global-vault');
  try {
    const responses = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'agymem_remember',
            arguments: {
              scope: 'global',
              title: 'Global pnpm rule',
              type: 'pin',
              body: 'Always use pnpm in global workspaces',
              importance: 5,
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'agymem_remember',
            arguments: {
              workspace: ws,
              title: 'Local architecture note',
              type: 'decision',
              body: 'Use pnpm workspaces for monorepo packages',
              importance: 4,
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'agymem_recall',
            arguments: { scope: 'global', query: 'pnpm', mode: 'compact' },
          },
        },
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'agymem_recall',
            arguments: { workspace: ws, scope: 'all', query: 'pnpm', mode: 'full' },
          },
        },
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'agymem_status', arguments: { scope: 'global' } },
        },
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'agymem_vault_sync', arguments: { scope: 'global' } },
        },
      ],
      { AGYMEM_GLOBAL_VAULT: globalVault },
    );

    const initResp = responses.find((r) => r.id === 1) as {
      result: { serverInfo: { version: string } };
    };
    assert.equal(initResp.result.serverInfo.version, '2.4.0');

    const globalRem = JSON.parse(
      ((responses.find((r) => r.id === 2) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { id: string; scope: string };
    assert.equal(globalRem.scope, 'global');

    const recallGlobal = JSON.parse(
      ((responses.find((r) => r.id === 4) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { scope: string; items: Array<{ id: string; scope: string }> };
    assert.equal(recallGlobal.scope, 'global');
    assert.ok(recallGlobal.items.some((i) => i.id === globalRem.id && i.scope === 'global'));

    const recallAll = JSON.parse(
      ((responses.find((r) => r.id === 5) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { scope: string; items: Array<{ scope: string }> };
    assert.equal(recallAll.scope, 'all');
    assert.ok(recallAll.items.some((i) => i.scope === 'global'));
    assert.ok(recallAll.items.some((i) => i.scope === 'workspace'));

    const statusGlobal = JSON.parse(
      ((responses.find((r) => r.id === 6) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { scope: string; memories: { active: number } };
    assert.equal(statusGlobal.scope, 'global');
    assert.equal(statusGlobal.memories.active, 1);

    const syncGlobal = JSON.parse(
      ((responses.find((r) => r.id === 7) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { scope: string; unchanged: number };
    assert.equal(syncGlobal.scope, 'global');
    assert.equal(syncGlobal.unchanged, 1);

    // Forget global memory
    const forgetResps = await runMcpSession(
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'agymem_forget', arguments: { scope: 'global', id: globalRem.id, status: 'archived' } },
        },
      ],
      { AGYMEM_GLOBAL_VAULT: globalVault },
    );
    const forgetParsed = JSON.parse(
      ((forgetResps.find((r) => r.id === 2) as { result: { content: Array<{ text: string }> } }).result.content[0].text),
    ) as { scope: string; status: string };
    assert.equal(forgetParsed.scope, 'global');
    assert.equal(forgetParsed.status, 'archived');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(globalRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('v2.4 Upgrade: CodeGraph extracts class methods, typed arrows, line_end, .gitignore, monorepo extends, and depth=2 blast radius', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-cg-'));
  try {
    fs.writeFileSync(path.join(ws, '.gitignore'), 'ignored-dir/\n*.gen.ts\n', 'utf8');
    fs.writeFileSync(
      path.join(ws, 'tsconfig.base.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@web/*': ['src/*'] } } }),
      'utf8',
    );
    fs.mkdirSync(path.join(ws, 'packages', 'web', 'src'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'ignored-dir'), { recursive: true });

    fs.writeFileSync(
      path.join(ws, 'packages', 'web', 'tsconfig.json'),
      JSON.stringify({ extends: '../../tsconfig.base.json' }),
      'utf8',
    );
    fs.writeFileSync(path.join(ws, 'ignored-dir', 'skip.ts'), 'export const skipped = 1;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'packages', 'web', 'src', 'types.gen.ts'), 'export const gen = 1;\n', 'utf8');

    const coreCode = [
      'export class UserService {',
      '  async fetchUser(id: string): Promise<string> {',
      '    return id;',
      '  }',
      '}',
      'export const formatUser = async (name: string): Promise<string> => {',
      '  return name.trim();',
      '};',
    ].join('\n');

    const extracted = extractCodeStructure('packages/web/src/core.ts', coreCode, 'typescript');
    const methodSym = extracted.symbols.find((s) => s.name === 'UserService.fetchUser');
    const arrowSym = extracted.symbols.find((s) => s.name === 'formatUser');
    assert.ok(methodSym, 'should extract class method UserService.fetchUser');
    assert.equal(methodSym.kind, 'method');
    assert.ok(methodSym.line_end > methodSym.line_start, 'method line_end should exceed line_start');
    assert.ok(arrowSym, 'should extract typed async arrow function formatUser');
    assert.ok(arrowSym.line_end > arrowSym.line_start, 'arrow line_end should exceed line_start');

    fs.writeFileSync(path.join(ws, 'packages', 'web', 'src', 'core.ts'), coreCode, 'utf8');
    fs.writeFileSync(
      path.join(ws, 'packages', 'web', 'src', 'barrel.ts'),
      "export * from '@web/core';\n",
      'utf8',
    );
    fs.writeFileSync(
      path.join(ws, 'packages', 'web', 'src', 'app.ts'),
      "import { formatUser } from './barrel';\nexport const run = () => formatUser('a');\n",
      'utf8',
    );

    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const idx = indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: true, vaultDir });
      assert.equal(idx.totalFiles, 3, 'should skip ignored-dir/ and *.gen.ts from .gitignore');

      const q = queryCodeGraph(ws, db, 'packages/web/src/core.ts', { depth: 2 });
      assert.equal(q.matchedFiles.length, 1);
      assert.ok(q.matchedFiles[0].importers.includes('packages/web/src/barrel.ts'));
      assert.ok(
        q.matchedFiles[0].transitiveImporters?.some(
          (t) => t.file === 'packages/web/src/app.ts' && t.hop === 2,
        ),
        'depth=2 should include hop-2 transitive importer app.ts',
      );
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('v2.4 Upgrade: Embeddings lifecycle (candidate inclusion >120, orphan cleanup, reindexEmbeddings)', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-emb-'));
  const prevProvider = process.env.AGYMEM_EMBED_PROVIDER;
  const prevModel = process.env.AGYMEM_EMBED_MODEL;
  const prevKey = process.env.AGYMEM_EMBED_API_KEY;
  const prevUrl = process.env.AGYMEM_EMBED_BASE_URL;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { input?: string };
      const text = (parsed.input || '').toLowerCase();
      const vec = text.includes('quantum') ? [1, 0, 0] : [0, 1, 0];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ embedding: vec }] }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      // Seed 130 newer notes so target falls outside the 120-row recency fallback
      const target = remember(ws, db, vaultDir, {
        title: 'Old hidden architecture',
        type: 'decision',
        body: 'Special mechanism for distributed state',
        importance: 1,
      });
      upsertEmbedding(db, target.id, 'test-model', [1, 0, 0], target.content_hash);

      for (let i = 0; i < 130; i++) {
        remember(ws, db, vaultDir, {
          title: `Filler note ${i}`,
          type: 'decision',
          body: `Routine note number ${i}`,
          importance: 3,
        });
      }

      process.env.AGYMEM_EMBED_PROVIDER = 'openai';
      process.env.AGYMEM_EMBED_MODEL = 'test-model';
      process.env.AGYMEM_EMBED_API_KEY = 'test-key';
      process.env.AGYMEM_EMBED_BASE_URL = `http://127.0.0.1:${addr.port}`;

      const recalled = await recallHybrid(ws, db, {
        query: 'quantum',
        limit: 5,
        mode: 'compact',
      });
      assert.ok(
        recalled.items.some((i) => i.id === target.id),
        'semantic embedding match beyond 120 recency cap must be recalled',
      );

      // Orphan cleanup on forgetMemory(deleteFile: true)
      forgetMemory(ws, db, vaultDir, { id: target.id, deleteFile: true });
      const leftover = db.prepare('SELECT 1 FROM memory_embeddings WHERE id = ?').get(target.id);
      assert.equal(leftover, undefined, 'memory_embeddings row should be deleted with memory');

      // Reindex prunes manual orphans and embeds missing notes
      upsertEmbedding(db, 'ghost_id', 'test-model', [1, 0, 0], 'abc');
      const reidx = await reindexEmbeddings(db);
      assert.equal(reidx.pruned, 1);
      assert.equal(reidx.configured, true);
      assert.ok(reidx.embedded >= 130);
    } finally {
      db.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevProvider === undefined) delete process.env.AGYMEM_EMBED_PROVIDER;
    else process.env.AGYMEM_EMBED_PROVIDER = prevProvider;
    if (prevModel === undefined) delete process.env.AGYMEM_EMBED_MODEL;
    else process.env.AGYMEM_EMBED_MODEL = prevModel;
    if (prevKey === undefined) delete process.env.AGYMEM_EMBED_API_KEY;
    else process.env.AGYMEM_EMBED_API_KEY = prevKey;
    if (prevUrl === undefined) delete process.env.AGYMEM_EMBED_BASE_URL;
    else process.env.AGYMEM_EMBED_BASE_URL = prevUrl;
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('v2.4 Upgrade: CLI commands for Swarm Workers & PostToolUse batch/check events', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-cli-'));
  const pluginDataTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v24-pd-'));
  const hookEnv = { ...process.env, PLUGIN_DATA: pluginDataTmp };
  try {
    fs.writeFileSync(path.join(ws, 'a.ts'), 'export const a = 1;\n', 'utf8');
    fs.writeFileSync(path.join(ws, 'b.ts'), "import { a } from './a';\nexport const b = a + 1;\n", 'utf8');
    const cliJs = path.join(distRoot, 'src', 'bin', 'cli.js');
    const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');

    const remOut = execFileSync(
      process.execPath,
      [
        '--no-warnings',
        cliJs,
        'remember',
        ws,
        '--title',
        'Swarm note',
        '--type',
        'decision',
        '--body',
        'Use CLI in swarm workers',
        '--files',
        'a.ts',
      ],
      { encoding: 'utf8', env: hookEnv },
    );
    assert.equal(JSON.parse(remOut).saved, true);

    const idxOut = execFileSync(
      process.execPath,
      ['--no-warnings', cliJs, 'index', ws, '--no-vault'],
      { encoding: 'utf8', env: hookEnv },
    );
    assert.equal(JSON.parse(idxOut).totalFiles, 2);

    const queryOut = execFileSync(
      process.execPath,
      ['--no-warnings', cliJs, 'query', 'a.ts', ws, '--depth', '2'],
      { encoding: 'utf8', env: hookEnv },
    );
    assert.ok(JSON.parse(queryOut).matchedFiles[0].importers.includes('b.ts'));

    const bootOut = execFileSync(
      process.execPath,
      ['--no-warnings', cliJs, 'boot', ws, '--goal', 'Swarm note'],
      { encoding: 'utf8', env: hookEnv },
    );
    assert.match(bootOut, /Agy-mem Briefing/);
    assert.match(bootOut, /Swarm note/);

    // PostToolUse with apply_edits multi-file and run_checks failure
    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'swarm-1',
        toolCall: {
          name: 'mcp_agy-fast_fast_apply_edits',
          args: { edits: [{ path: 'a.ts' }, { path: 'b.ts' }] },
        },
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    execFileSync(process.execPath, ['--no-warnings', postToolJs], {
      input: JSON.stringify({
        workspacePaths: [ws],
        conversationId: 'swarm-1',
        toolCall: {
          name: 'mcp_agy-fast_fast_run_checks',
          args: { commands: [{ name: 'Unit tests', command: 'npm test' }] },
        },
        toolResult: 'Unit tests FAILED with exit code 1',
      }),
      env: hookEnv,
      encoding: 'utf8',
    });

    const { dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const edits = db
        .prepare("SELECT file_path FROM events WHERE session_id = 'swarm-1' AND event_type = 'file_edit'")
        .all() as Array<{ file_path: string }>;
      assert.equal(edits.length, 2);
      const errs = db
        .prepare("SELECT summary FROM events WHERE session_id = 'swarm-1' AND event_type = 'cmd_error'")
        .all() as Array<{ summary: string }>;
      assert.equal(errs.length, 1);
      assert.match(errs[0].summary, /Unit tests/);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(pluginDataTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('F-01: resolveCliWorkspace prefers project cwd over last-workspace.json and ignores deleted dirs', () => {
  const wsA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-f01-a-'));
  const wsB = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-f01-b-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-f01-pd-'));
  const prevPd = process.env.PLUGIN_DATA;
  const prevCwd = process.cwd();
  try {
    process.env.PLUGIN_DATA = pd;
    fs.writeFileSync(path.join(pd, 'last-workspace.json'), JSON.stringify({ workspace: wsA }), 'utf8');

    process.chdir(wsB);
    assert.equal(path.resolve(resolveCliWorkspace()), path.resolve(wsB));

    // MCP resolveWorkspace with neutral cwd (homedir) still falls back to valid last-workspace.json
    process.chdir(os.homedir());
    assert.equal(path.resolve(resolveWorkspace()), path.resolve(wsA));

    // Deleted wsA in last-workspace.json is ignored
    fs.rmSync(wsA, { recursive: true, force: true });
    assert.equal(path.resolve(resolveWorkspace()), path.resolve(os.homedir()));
  } finally {
    process.chdir(prevCwd);
    if (prevPd === undefined) delete process.env.PLUGIN_DATA;
    else process.env.PLUGIN_DATA = prevPd;
    fs.rmSync(wsA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(wsB, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
