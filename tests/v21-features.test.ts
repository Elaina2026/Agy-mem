import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/core/db.js';
import {
  buildBootBriefing,
  getMemoriesByIds,
  recall,
  remember,
  saveCheckpoint,
} from '../src/core/memory.js';
import { detectGitBranch, resolveStoragePaths } from '../src/core/paths.js';
import { redactSecrets } from '../src/core/redact.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const distRoot = path.resolve(__dirname, '..');

test('Progressive recall compact mode saves >=50% tokens and getMemoriesByIds expands full bodies', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v21-prog-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const longBody = 'Detailed architectural rationale. '.repeat(30);
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const rec = remember(ws, db, vaultDir, {
        title: `Architecture Note ${i}`,
        type: 'architecture',
        body: `${longBody} Section ${i}.`,
      });
      ids.push(rec.id);
    }

    const compact = recall(ws, db, { mode: 'compact', limit: 6, maxTokens: 3000 });
    const full = recall(ws, db, { mode: 'full', limit: 6, maxTokens: 3000 });
    assert.equal(compact.items.length, 6);
    assert.equal(full.items.length, 6);
    assert.ok(compact.items[0].body.length <= 110);
    assert.ok(
      compact.totalTokens <= full.totalTokens * 0.5,
      `Expected compact (${compact.totalTokens}) <= 50% of full (${full.totalTokens})`,
    );

    const expanded = getMemoriesByIds(db, [ids[0], ids[2]]);
    assert.equal(expanded.length, 2);
    assert.ok(expanded[0].body.length > 300);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('Secret redaction strips keys, tokens, passwords, and DB URLs before persisting', () => {
  const sample = [
    'OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz123456',
    'GOOGLE=AIzaSyABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890',
    'GH=ghp_1234567890abcdefghijklmnopqrstuvwxyz',
    'AUTH=Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
    'DB=postgres://admin:supersecretpass@db.example.com:5432/app',
    'password="my_top_secret_value"',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  ].join('\n');

  const r = redactSecrets(sample);
  assert.ok(r.redactedCount >= 7);
  assert.doesNotMatch(r.text, /sk-proj-/);
  assert.doesNotMatch(r.text, /AIzaSy/);
  assert.doesNotMatch(r.text, /ghp_123456/);
  assert.doesNotMatch(r.text, /supersecretpass/);
  assert.doesNotMatch(r.text, /my_top_secret_value/);
  assert.doesNotMatch(r.text, /MIIEowIBAAKCAQEA/);

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v21-redact-'));
  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    const rec = remember(ws, db, vaultDir, {
      title: 'Auth config note',
      type: 'decision',
      body: sample,
    });
    assert.ok((rec.redactedCount ?? 0) >= 7);
    const md = fs.readFileSync(path.join(vaultDir, rec.md_path), 'utf8');
    assert.doesNotMatch(md, /supersecretpass/);
    assert.match(md, /<REDACTED>/);

    saveCheckpoint(ws, db, vaultDir, {
      goal: 'Fix Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abcdefg12345',
      current_state: 'Done',
    });
    const cp = db.prepare('SELECT goal FROM checkpoints ORDER BY created_at DESC LIMIT 1').get() as { goal: string };
    assert.doesNotMatch(cp.goal, /eyJhbGciOi/);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('Git branch detection boosts branch memories and selects branch checkpoint', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v21-branch-'));
  fs.mkdirSync(path.join(ws, '.git'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/feat/payments\n', 'utf8');
  assert.equal(detectGitBranch(ws), 'feat/payments');

  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    remember(ws, db, vaultDir, {
      title: 'Main branch billing note',
      type: 'decision',
      body: 'Billing uses v1.',
      branch: 'main',
    });
    const featMem = remember(ws, db, vaultDir, {
      title: 'Payments branch billing note',
      type: 'decision',
      body: 'Billing uses v2.',
      branch: 'feat/payments',
    });
    saveCheckpoint(ws, db, vaultDir, {
      goal: 'Payments feature work',
      current_state: 'In progress',
    });

    // Switch HEAD to main and save a newer checkpoint on main
    fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
    saveCheckpoint(ws, db, vaultDir, {
      goal: 'Main hotfix work',
      current_state: 'Done',
    });

    // Switch back to feat/payments -> briefing prefers feat/payments checkpoint & recall boosts feat/payments note
    fs.writeFileSync(path.join(ws, '.git', 'HEAD'), 'ref: refs/heads/feat/payments\n', 'utf8');
    const briefing = buildBootBriefing(ws, db, vaultDir);
    assert.match(briefing, /Branch: `feat\/payments`/);
    assert.match(briefing, /Payments feature work/);

    const recRes = recall(ws, db, { query: 'Billing', mode: 'compact' });
    assert.equal(recRes.items[0]?.id, featMem.id);
  } finally {
    db.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('SessionStart injects briefing and PreInvocation injects deduped JIT warning', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v21-jit-'));
  const pd = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mem-v21-jit-pd-'));
  const hookEnv = { ...process.env, PLUGIN_DATA: pd, AGYMEM_DISABLE_GLOBAL: '1' };

  const { vaultDir, dbPath } = resolveStoragePaths(ws);
  const db = openDb(dbPath);
  try {
    remember(ws, db, vaultDir, {
      title: 'Avoid race condition in auth.ts',
      type: 'bug',
      importance: 5,
      body: 'Always await refreshLock before renewing token.',
      files: ['src/auth.ts'],
    });
  } finally {
    db.close();
  }

  const sessionStartJs = path.join(distRoot, 'src', 'hooks', 'session-start.js');
  const preInvJs = path.join(distRoot, 'src', 'hooks', 'pre-invocation.js');

  try {
    const ssOut = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', sessionStartJs], {
        input: JSON.stringify({ workspacePaths: [ws], conversationId: 'conv-jit' }),
        env: hookEnv,
        encoding: 'utf8',
      }),
    ) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    const ssMsg = ssOut.injectSteps?.[0]?.systemMessage?.systemMessage || '';
    assert.match(ssMsg, /Agy-mem Briefing/);

    // First PreInvocation mentioning auth.ts -> injects JIT warning
    const jit1 = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', preInvJs], {
        input: JSON.stringify({
          workspacePaths: [ws],
          conversationId: 'conv-jit',
          lastUserInput: 'Please fix token refresh in src/auth.ts',
        }),
        env: hookEnv,
        encoding: 'utf8',
      }),
    ) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string; metadata?: { user_markdown?: string } } }>;
    };
    assert.match(jit1.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Agy-mem JIT Warning/);
    assert.match(jit1.injectSteps?.[0]?.systemMessage?.systemMessage || '', /Avoid race condition in auth\.ts/);

    // Second PreInvocation in same conversation -> deduped -> {}
    const jit2 = JSON.parse(
      execFileSync(process.execPath, ['--no-warnings', preInvJs], {
        input: JSON.stringify({
          workspacePaths: [ws],
          conversationId: 'conv-jit',
          lastUserInput: 'Continue editing src/auth.ts',
        }),
        env: hookEnv,
        encoding: 'utf8',
      }),
    );
    assert.deepEqual(jit2, {});
  } finally {
    fs.rmSync(ws, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    fs.rmSync(pd, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
  }
});
