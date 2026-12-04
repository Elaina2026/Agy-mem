import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { indexWorkspaceCodeGraph, queryCodeGraph } from '../src/core/codegraph.js';
import { openDb } from '../src/core/db.js';
import { remember } from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';

function makeFixtureRepo(): string {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-cg-test-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });

  fs.writeFileSync(
    path.join(ws, 'src', 'auth.ts'),
    [
      'export interface UserSession { userId: string; }',
      'export function verifyToken(token: string): UserSession {',
      '  return { userId: token };',
      '}',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(ws, 'src', 'routes.ts'),
    [
      "import { verifyToken } from './auth.js';",
      'export async function handleLogin(tok: string) {',
      '  return verifyToken(tok);',
      '}',
    ].join('\n'),
    'utf8',
  );

  fs.writeFileSync(
    path.join(ws, 'src', 'worker.py'),
    [
      'class QueueWorker:',
      '    def run(self):',
      '        return True',
    ].join('\n'),
    'utf8',
  );

  return ws;
}

test('CodeGraph indexes TS + Python incrementally, exports Obsidian notes, and fuses memories', () => {
  const ws = makeFixtureRepo();
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const first = indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: true, vaultDir });
    assert.equal(first.totalFiles, 3);
    assert.equal(first.indexed, 3);
    assert.ok(first.symbols >= 4);
    assert.equal(first.edges, 2);
    assert.equal(first.vaultNotesWritten, 3);
    assert.ok(fs.existsSync(path.join(vaultDir, '06-CodeGraph', 'code-src-auth-ts.md')));

    // Incremental re-index should skip all 3 unchanged files
    const second = indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: false });
    assert.equal(second.indexed, 0);
    assert.equal(second.skipped, 3);

    // Link a bug memory to src/auth.ts and verify fusion
    const bug = remember(ws, db, vaultDir, {
      title: 'verifyToken rejects expired clock skew',
      type: 'bug',
      body: 'Added 30s clock skew tolerance in verifyToken.',
      files: ['src/auth.ts'],
      symbols: ['verifyToken'],
    });

    const q = queryCodeGraph(ws, db, 'src/auth.ts');
    assert.equal(q.matchedFiles.length, 1);
    assert.deepEqual(q.matchedFiles[0].importers, ['src/routes.ts']);
    assert.ok(q.matchedFiles[0].symbols.some((s) => s.name === 'verifyToken'));
    assert.ok(q.fusedMemories.some((m) => m.id === bug.id));
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('CodeGraph resolves multi-line TS imports', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-cg-multiline-'));
  fs.mkdirSync(path.join(ws, 'src'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src', 'auth.ts'), 'export function verifyToken() { return true; }\n', 'utf8');
  fs.writeFileSync(
    path.join(ws, 'src', 'consumer.ts'),
    "import {\n  verifyToken\n} from './auth.js';\nexport const run = () => verifyToken();\n",
    'utf8',
  );

  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const res = indexWorkspaceCodeGraph(ws, db, { exportVaultNotes: false, vaultDir });
    assert.equal(res.edges, 2);
    const q = queryCodeGraph(ws, db, 'src/auth.ts');
    assert.deepEqual(q.matchedFiles[0].importers, ['src/consumer.ts']);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
