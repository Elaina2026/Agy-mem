import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openDb } from '../src/core/db.js';
import {
  buildBootBriefing,
  consolidateMemory,
  forgetMemory,
  recall,
  remember,
  saveCheckpoint,
} from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';
import { appendSessionNote, ensureVaultStructure, syncVaultToDb } from '../src/core/vault.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');
const postToolJs = path.join(distRoot, 'src', 'hooks', 'post-tool.js');
const stopJs = path.join(distRoot, 'src', 'hooks', 'stop.js');

function mkWs(prefix: string): { ws: string; pd: string; env: NodeJS.ProcessEnv } {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), `agy-mem-v25-${prefix}-`));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), `agy-mem-v25-${prefix}-pd-`));
  return { ws, pd, env: { ...process.env, PLUGIN_DATA: pd } };
}

function cleanup(...dirs: string[]): void {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
}

function runHook(script: string, payload: Record<string, unknown>, env: NodeJS.ProcessEnv): string {
  return execFileSync(process.execPath, ['--no-warnings', script], {
    input: JSON.stringify(payload),
    env,
    encoding: 'utf8',
  });
}

function editEvent(ws: string, conv: string, file: string, env: NodeJS.ProcessEnv): void {
  runHook(postToolJs, {
    workspacePaths: [ws],
    conversationId: conv,
    toolCall: { name: 'write_to_file', args: { TargetFile: path.join(ws, file) } },
  }, env);
}

test('Memory-loss #1: a checkpoint from conversation B must not steal or suppress conversation A turn memory', () => {
  const { ws, pd, env } = mkWs('xconv');
  try {
    fs.writeFileSync(path.join(ws, 'a.ts'), 'export const a = 1;\n', 'utf8');
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    openDb(dbPath).close();

    editEvent(ws, 'convA', 'a.ts', env);

    const db = openDb(dbPath);
    try {
      saveCheckpoint(ws, db, vaultDir, { session_id: 'convB', goal: 'Unrelated work in B', current_state: 'B done' });
      const aEvent = db.prepare("SELECT flushed FROM events WHERE session_id = 'convA'").get() as { flushed: number };
      assert.equal(aEvent.flushed, 0, 'B checkpoint must not flush A events');
    } finally {
      db.close();
    }

    runHook(stopJs, {
      workspacePaths: [ws],
      conversationId: 'convA',
      terminationReason: 'NO_TOOL_CALL',
      lastUserInput: 'Implement payment retry in A',
    }, env);

    const check = openDb(dbPath);
    try {
      const aCp = check.prepare("SELECT goal FROM checkpoints WHERE session_id = 'convA'").get() as { goal: string } | undefined;
      assert.ok(aCp, 'conversation A must get its own checkpoint');
      assert.match(aCp.goal, /payment retry/);
    } finally {
      check.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #2: an [auto] checkpoint must not hide the manual checkpoint next steps/blockers in the boot briefing', () => {
  const { ws, pd, env } = mkWs('autohide');
  try {
    fs.writeFileSync(path.join(ws, 'b.ts'), 'export const b = 1;\n', 'utf8');
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      saveCheckpoint(ws, db, vaultDir, {
        session_id: 'convM',
        goal: 'Ship orders migration',
        current_state: 'Schema drafted',
        next_steps: ['Write migration for orders table'],
        blockers: ['Waiting for DBA approval'],
      });
    } finally {
      db.close();
    }

    editEvent(ws, 'convM', 'b.ts', env);
    runHook(stopJs, { workspacePaths: [ws], conversationId: 'convM', terminationReason: 'NO_TOOL_CALL', lastUserInput: 'small tweak' }, env);

    const db2 = openDb(dbPath);
    try {
      const autoCount = (db2.prepare("SELECT COUNT(*) AS c FROM checkpoints WHERE current_state LIKE '[auto]%'").get() as { c: number }).c;
      assert.equal(autoCount, 1, 'precondition: Stop created an auto checkpoint');
      const briefing = buildBootBriefing(ws, db2, vaultDir);
      assert.match(briefing, /Write migration for orders table/);
      assert.match(briefing, /Waiting for DBA approval/);
    } finally {
      db2.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #3: recall must return the best BM25 match even when >60 notes match the query', () => {
  const { ws, pd } = mkWs('fts');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const target = remember(ws, db, vaultDir, { title: 'Lockfile strategy', type: 'decision', body: 'placeholder', importance: 1 });
      for (let i = 0; i < 150; i++) {
        remember(ws, db, vaultDir, { title: `Routine note ${i}`, type: 'decision', body: `routine sqlite mention number ${i}`, importance: 3 });
      }
      remember(ws, db, vaultDir, {
        id: target.id,
        title: 'Lockfile strategy',
        type: 'decision',
        body: 'sqlite lockfile sqlite lockfile wx atomic lockfile',
        importance: 1,
      });
      const res = recall(ws, db, { query: 'sqlite lockfile', limit: 10 });
      assert.ok(res.items.some((i) => i.id === target.id), 'most relevant note must be recalled');
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #4: checkpoints must be restorable from the Obsidian vault after index.sqlite is lost', () => {
  const { ws, pd } = mkWs('restore');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      saveCheckpoint(ws, db, vaultDir, {
        session_id: 'convR',
        goal: 'Refactor billing service',
        current_state: 'Halfway through invoice module',
        completed: ['Extract invoice calculator'],
        next_steps: ['Add tests for proration', 'Wire new calculator'],
        blockers: ['Need tax rules'],
        active_files: ['src/billing/invoice.ts'],
      });
    } finally {
      db.close();
    }

    for (const f of fs.readdirSync(path.dirname(dbPath))) {
      if (f.startsWith('index.sqlite')) fs.rmSync(path.join(path.dirname(dbPath), f), { force: true });
    }

    const fresh = openDb(dbPath);
    try {
      syncVaultToDb(vaultDir, fresh);
      const row = fresh.prepare('SELECT session_id, goal, next_steps_json, blockers_json, active_files_json FROM checkpoints').get() as
        | { session_id: string; goal: string; next_steps_json: string; blockers_json: string; active_files_json: string }
        | undefined;
      assert.ok(row, 'checkpoint row must be restored from vault');
      assert.equal(row.goal, 'Refactor billing service');
      assert.equal(row.session_id, 'convR');
      assert.deepEqual(JSON.parse(row.next_steps_json), ['Add tests for proration', 'Wire new calculator']);
      assert.deepEqual(JSON.parse(row.blockers_json), ['Need tax rules']);
      assert.deepEqual(JSON.parse(row.active_files_json), ['src/billing/invoice.ts']);
      assert.match(buildBootBriefing(ws, fresh, vaultDir), /Add tests for proration/);
    } finally {
      fresh.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #5: a UTF-8 BOM (PowerShell 5.1 Set-Content -Encoding UTF8) must not reset note identity, status, files', () => {
  const { ws, pd } = mkWs('bom');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const rec = remember(ws, db, vaultDir, {
        title: 'Old auth decision',
        type: 'decision',
        body: 'Use session cookies',
        importance: 5,
        tags: ['auth'],
        files: ['src/auth.ts'],
      });
      forgetMemory(ws, db, vaultDir, { id: rec.id, status: 'superseded' });

      const abs = path.join(vaultDir, rec.md_path);
      const content = fs.readFileSync(abs, 'utf8');
      fs.writeFileSync(abs, '\uFEFF' + content + '\nEdited in PowerShell.\n', 'utf8');

      syncVaultToDb(vaultDir, db);
      const row = db.prepare('SELECT id, status, importance, files_json FROM memories WHERE md_path = ?').get(rec.md_path) as
        | { id: string; status: string; importance: number; files_json: string }
        | undefined;
      assert.ok(row);
      assert.equal(row.id, rec.id, 'id must survive BOM');
      assert.equal(row.status, 'superseded', 'superseded note must not be resurrected as active');
      assert.equal(row.importance, 5);
      assert.deepEqual(JSON.parse(row.files_json), ['src/auth.ts']);
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #6: numeric-looking id/branch values must survive a vault round-trip', () => {
  const { ws, pd } = mkWs('numid');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      remember(ws, db, vaultDir, { id: '20261204', title: 'Issue 1234 root cause', type: 'bug', body: 'Off-by-one', branch: '1234' });
      db.exec('DELETE FROM memories; DELETE FROM memories_fts; DELETE FROM edges;');
      syncVaultToDb(vaultDir, db);
      const row = db.prepare('SELECT id, branch FROM memories').get() as { id: string; branch: string | null };
      assert.equal(row.id, '20261204');
      assert.equal(row.branch, '1234');
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #7: every pinned invariant must appear in the boot briefing (not only the first 6)', () => {
  const { ws, pd } = mkWs('pins');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      for (let i = 1; i <= 9; i++) {
        remember(ws, db, vaultDir, { title: `Invariant number ${i}`, type: 'pin', body: `Rule body ${i}`, importance: 5 });
      }
      const briefing = buildBootBriefing(ws, db, vaultDir);
      for (let i = 1; i <= 9; i++) {
        assert.ok(briefing.includes(`Invariant number ${i}`), `pin ${i} missing from briefing`);
      }
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #8: concurrent appendSessionNote writers must not drop checkpoint blocks', async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v25-append-'));
  try {
    const vaultUrl = pathToFileURL(path.join(distRoot, 'src', 'core', 'vault.js')).href;
    const N = 16;
    const childSrc = `const { appendSessionNote } = await import(${JSON.stringify(vaultUrl)});
for (let k = 0; k < 5; k++) appendSessionNote(process.argv[1], '2026-12-04', '## Block ' + process.argv[2] + '-' + k);`;
    await Promise.all(
      Array.from({ length: N }, (_, i) => new Promise<void>((resolve) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', childSrc, vault, String(i)], { stdio: 'ignore' });
        p.on('close', () => resolve());
      })),
    );
    const content = fs.readFileSync(path.join(vault, '01-Sessions', '2026-12-04-session.md'), 'utf8');
    const blocks = (content.match(/^## Block /gm) || []).length;
    assert.equal(blocks, N * 5, `expected ${N * 5} blocks, found ${blocks}`);
    assert.equal((content.match(/^---$/gm) || []).length, 2, 'exactly one frontmatter header');
  } finally {
    cleanup(vault);
  }
});

test('Memory-loss #9: dedupe="update" must not overwrite an opposite/different decision', () => {
  const { ws, pd } = mkWs('dedupe');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const pairs: Array<[string, string]> = [
        ['Enable strict mode in tsconfig', 'Disable strict mode in tsconfig'],
        ['Do use npm on Windows', 'Do not use npm on Windows'],
        ['API v1 endpoints are deprecated', 'API v2 endpoints are deprecated'],
      ];
      for (const [a, b] of pairs) {
        const first = remember(ws, db, vaultDir, { title: a, type: 'decision', body: `Body for ${a}` });
        const second = remember(ws, db, vaultDir, { title: b, type: 'decision', body: `Body for ${b}`, dedupe: 'update' });
        assert.notEqual(second.id, first.id, `"${b}" must not overwrite "${a}"`);
        const kept = db.prepare('SELECT title, body FROM memories WHERE id = ?').get(first.id) as { title: string; body: string };
        assert.equal(kept.title, a);
        assert.equal(kept.body, `Body for ${a}`);
      }
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Memory-loss #10: consolidation must not drop checkpoints (re-run in same week, or archived sessions outside window)', () => {
  const { ws, pd } = mkWs('consol');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    const db = openDb(dbPath);
    try {
      const cpOld = saveCheckpoint(ws, db, vaultDir, { goal: 'Early week work', current_state: 'done' });
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 5 * 86_400_000).toISOString(), cpOld.id);
      const cpNew = saveCheckpoint(ws, db, vaultDir, { goal: 'Late week work', current_state: 'done' });

      const cpAncient = saveCheckpoint(ws, db, vaultDir, { goal: 'Forgotten sprint work', current_state: 'done' });
      const ancientIso = new Date(Date.now() - 20 * 86_400_000).toISOString();
      db.prepare('UPDATE checkpoints SET created_at = ? WHERE id = ?').run(ancientIso, cpAncient.id);
      const oldSession = remember(ws, db, vaultDir, { id: 'session_ancient', title: 'Session Log ancient', type: 'session', body: 'ancient log' });
      db.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(ancientIso, oldSession.id);

      const first = consolidateMemory(ws, db, vaultDir, { days: 7, archiveOlderThanDays: 14 });
      assert.equal(first.archivedSessions, 1);
      const body1 = (db.prepare('SELECT body FROM memories WHERE id = ?').get(first.summaryId) as { body: string }).body;
      assert.ok(body1.includes(cpAncient.id), 'checkpoints of archived sessions must be summarized before archiving');

      consolidateMemory(ws, db, vaultDir, { days: 1, archiveOlderThanDays: 14 });
      const body2 = (db.prepare('SELECT body FROM memories WHERE id = ?').get(first.summaryId) as { body: string }).body;
      for (const id of [cpOld.id, cpNew.id, cpAncient.id]) {
        assert.ok(body2.includes(id), `re-running consolidation dropped ${id}`);
      }
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Security #11: memory ids must not escape the vault directory', () => {
  const { ws, pd } = mkWs('traversal');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      assert.throws(
        () => remember(ws, db, vaultDir, { id: '../../../escaped', title: 'Escape', type: 'decision', body: 'x' }),
        /Invalid memory id/,
      );
      const escaped = fs.readdirSync(ws).filter((f) => f.startsWith('escaped'));
      assert.deepEqual(escaped, []);
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Quality #12: Vietnamese "đ" is kept in note slugs', () => {
  const { ws, pd } = mkWs('slug');
  try {
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    const db = openDb(dbPath);
    try {
      const rec = remember(ws, db, vaultDir, { title: 'Tự động commit', type: 'pin', body: 'x' });
      assert.match(rec.md_path, /tu-dong-commit/);
    } finally {
      db.close();
    }
  } finally {
    cleanup(ws, pd);
  }
});

test('Regression #13: a manual MCP checkpoint is attributed to its conversation and Stop does not duplicate it', () => {
  const { ws, pd, env } = mkWs('mcpcp');
  try {
    fs.writeFileSync(path.join(ws, 'main.ts'), 'export const v = 1;\n', 'utf8');
    const { vaultDir, dbPath } = resolveStoragePaths(ws);
    ensureVaultStructure(vaultDir);
    openDb(dbPath).close();
    editEvent(ws, 'convT', 'main.ts', env);

    const db = openDb(dbPath);
    let cpId = '';
    try {
      cpId = saveCheckpoint(ws, db, vaultDir, { goal: 'Manual via MCP', current_state: 'Saved by agent' }).id;
    } finally {
      db.close();
    }

    runHook(postToolJs, {
      workspacePaths: [ws],
      conversationId: 'convT',
      toolCall: {
        name: 'call_mcp_tool',
        args: { ServerName: 'agy-mem_agy-mem', ToolName: 'agymem_checkpoint', Arguments: { goal: 'Manual via MCP' } },
      },
      toolResult: JSON.stringify({ id: cpId }),
    }, env);
    runHook(stopJs, { workspacePaths: [ws], conversationId: 'convT', terminationReason: 'NO_TOOL_CALL', lastUserInput: 'x' }, env);

    const check = openDb(dbPath);
    try {
      const rows = check.prepare('SELECT id, session_id FROM checkpoints').all() as Array<{ id: string; session_id: string }>;
      assert.equal(rows.length, 1, 'no duplicate auto checkpoint');
      assert.equal(rows[0].session_id, 'convT');
      const pending = (check.prepare("SELECT COUNT(*) AS c FROM events WHERE session_id = 'convT' AND flushed = 0").get() as { c: number }).c;
      assert.equal(pending, 0);
    } finally {
      check.close();
    }
    const today = new Date().toISOString().slice(0, 10);
    const log = fs.readFileSync(path.join(vaultDir, '01-Sessions', `${today}-session.md`), 'utf8');
    assert.match(log, /write_to_file: main\.ts/);
  } finally {
    cleanup(ws, pd);
  }
});

void appendSessionNote;
