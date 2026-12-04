import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openDb } from '../src/core/db.js';
import { forgetMemory, recall, remember, saveCheckpoint } from '../src/core/memory.js';
import { resolveStoragePaths } from '../src/core/paths.js';
import { syncVaultToDb } from '../src/core/vault.js';

function makeTempWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-vault-test-'));
}

test('remember writes Obsidian markdown with frontmatter + wikilinks and indexes FTS5', () => {
  const ws = makeTempWorkspace();
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const rec = remember(ws, db, vaultDir, {
      title: 'Use WAL mode for SQLite concurrency',
      type: 'decision',
      body: 'SQLite must run with journal_mode=WAL and busy_timeout=3000 so hooks and MCP never lock.',
      importance: 4,
      tags: ['sqlite', 'performance'],
      files: ['src/core/db.ts'],
      symbols: ['openDb'],
      links: ['00-Pinned/architecture-rules'],
    });

    const mdFile = path.join(vaultDir, rec.md_path);
    assert.ok(fs.existsSync(mdFile), 'Obsidian markdown file should exist');
    const content = fs.readFileSync(mdFile, 'utf8');
    assert.match(content, /^---\n/);
    assert.match(content, /type: decision/);
    assert.match(content, /\[\[code-src-core-db-ts\]\]/);
    assert.match(content, /\[\[00-Pinned\/architecture-rules\]\]/);
    assert.ok(fs.existsSync(path.join(vaultDir, '.obsidian', 'graph.json')));
    assert.ok(fs.existsSync(path.join(vaultDir, '_Home.md')));

    // Recall with punctuation / Vietnamese / FTS5-unsafe chars should not throw
    const found = recall(ws, db, {
      query: 'SQLite WAL? (concurrency) src/core/db.ts',
      maxTokens: 500,
    });
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].id, rec.id);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('recall ranks pinned memories higher, respects maxTokens, and increments access_count', () => {
  const ws = makeTempWorkspace();
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const pin = remember(ws, db, vaultDir, {
      title: 'Never store secrets in repo',
      type: 'pin',
      body: 'All API tokens must stay in environment variables, never in git.',
      importance: 5,
      tags: ['security'],
    });
    remember(ws, db, vaultDir, {
      title: 'Minor UI spacing note',
      type: 'lesson',
      body: 'Use 8px grid for buttons and API token input fields.',
      importance: 2,
    });

    const res = recall(ws, db, { query: 'API token', maxTokens: 400 });
    assert.ok(res.items.length >= 1);
    assert.equal(res.items[0].id, pin.id);
    assert.ok(res.totalTokens <= 400);

    const row = db
      .prepare('SELECT access_count FROM memories WHERE id = ?')
      .get(pin.id) as { access_count: number };
    assert.equal(row.access_count, 1);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('supersedes and forgetMemory update both SQLite and Obsidian markdown', () => {
  const ws = makeTempWorkspace();
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const v1 = remember(ws, db, vaultDir, {
      title: 'Auth via session cookies',
      type: 'decision',
      body: 'Use stateful cookies for auth.',
    });
    const v2 = remember(ws, db, vaultDir, {
      title: 'Auth via JWT',
      type: 'decision',
      body: 'Switch to stateless JWT tokens.',
      supersedes: v1.id,
    });

    const active = recall(ws, db, { query: 'Auth', status: 'active' });
    assert.equal(active.items.length, 1);
    assert.equal(active.items[0].id, v2.id);

    const v1Md = fs.readFileSync(path.join(vaultDir, v1.md_path), 'utf8');
    assert.match(v1Md, /status: superseded/);

    forgetMemory(ws, db, vaultDir, { id: v2.id, status: 'archived' });
    const afterForget = recall(ws, db, { query: 'Auth', status: 'active' });
    assert.equal(afterForget.items.length, 0);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('two-way syncVaultToDb indexes manual Obsidian notes and checkpoints persist across reopen', () => {
  const ws = makeTempWorkspace();
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  let db = openDb(dbPath);
  try {
    saveCheckpoint(ws, db, vaultDir, {
      session_id: 'sess-week-1',
      goal: 'Build Agy-mem plugin',
      current_state: 'Core engine passing tests',
      completed: ['SQLite schema', 'Vault manager'],
      next_steps: ['Verify Antigravity hooks'],
      active_files: ['src/core/vault.ts'],
    });

    // Simulate user writing a manual note directly inside Obsidian
    const manualPath = path.join(vaultDir, '04-Architecture', 'manual-obsidian-note.md');
    fs.writeFileSync(
      manualPath,
      '# Manual Obsidian Architecture Note\n\nWe use event-driven [[00-Pinned/invariants]] for sync.\n',
      'utf8',
    );

    const syncRes = syncVaultToDb(vaultDir, db);
    assert.equal(syncRes.added, 2);
  } finally {
    db.close();
  }

  // Reopen DB fresh to verify persistence
  db = openDb(dbPath);
  try {
    const found = recall(ws, db, { query: 'Manual Obsidian Architecture' });
    assert.equal(found.items.length, 1);
    assert.equal(found.items[0].type, 'architecture');

    const cp = db.prepare('SELECT goal, current_state FROM checkpoints ORDER BY created_at DESC LIMIT 1').get() as {
      goal: string;
      current_state: string;
    };
    assert.equal(cp.goal, 'Build Agy-mem plugin');
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
