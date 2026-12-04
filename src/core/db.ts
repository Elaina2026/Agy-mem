import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDb(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
  `);
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      type TEXT NOT NULL,
      body TEXT NOT NULL,
      importance INTEGER NOT NULL DEFAULT 3,
      status TEXT NOT NULL DEFAULT 'active',
      tags_json TEXT NOT NULL DEFAULT '[]',
      files_json TEXT NOT NULL DEFAULT '[]',
      symbols_json TEXT NOT NULL DEFAULT '[]',
      links_json TEXT NOT NULL DEFAULT '[]',
      supersedes TEXT,
      session_id TEXT,
      md_path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      file_mtime_ms INTEGER NOT NULL DEFAULT 0,
      file_size INTEGER NOT NULL DEFAULT 0,
      access_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_accessed_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      id UNINDEXED,
      title,
      body,
      tags,
      files,
      symbols,
      tokenize='porter unicode61'
    );

    CREATE TABLE IF NOT EXISTS edges (
      source_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      weight REAL NOT NULL DEFAULT 1.0,
      PRIMARY KEY (source_id, target_id, relation)
    );

    CREATE TABLE IF NOT EXISTS code_files (
      path TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      loc INTEGER NOT NULL,
      mtime_ms INTEGER NOT NULL,
      size INTEGER NOT NULL,
      hash TEXT NOT NULL,
      churn INTEGER NOT NULL DEFAULT 0,
      indexed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS code_symbols (
      id TEXT PRIMARY KEY,
      file_path TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      line_start INTEGER NOT NULL,
      line_end INTEGER NOT NULL,
      signature TEXT NOT NULL,
      exported INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS code_edges (
      source_file TEXT NOT NULL,
      target_file TEXT NOT NULL,
      symbol_name TEXT NOT NULL DEFAULT '',
      relation TEXT NOT NULL,
      PRIMARY KEY (source_file, target_file, symbol_name, relation)
    );

    CREATE TABLE IF NOT EXISTS checkpoints (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      goal TEXT NOT NULL,
      current_state TEXT NOT NULL,
      completed_json TEXT NOT NULL,
      next_steps_json TEXT NOT NULL,
      blockers_json TEXT NOT NULL,
      active_files_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      file_path TEXT,
      summary TEXT NOT NULL,
      flushed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memory_embeddings (
      id TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      vector_json TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jit_warned (
      conversation_id TEXT NOT NULL,
      memory_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (conversation_id, memory_id)
    );

    CREATE INDEX IF NOT EXISTS idx_memories_type_status ON memories(type, status);
    CREATE INDEX IF NOT EXISTS idx_code_symbols_file ON code_symbols(file_path);
    CREATE INDEX IF NOT EXISTS idx_code_symbols_name ON code_symbols(name);
    CREATE INDEX IF NOT EXISTS idx_code_edges_target ON code_edges(target_file);
    CREATE INDEX IF NOT EXISTS idx_events_flushed ON events(flushed, created_at);
  `);

  const memCols = db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>;
  const memColNames = new Set(memCols.map((c) => c.name));
  if (!memColNames.has('file_mtime_ms')) {
    db.exec('ALTER TABLE memories ADD COLUMN file_mtime_ms INTEGER NOT NULL DEFAULT 0');
  }
  if (!memColNames.has('file_size')) {
    db.exec('ALTER TABLE memories ADD COLUMN file_size INTEGER NOT NULL DEFAULT 0');
  }
  if (!memColNames.has('branch')) {
    db.exec('ALTER TABLE memories ADD COLUMN branch TEXT');
  }

  const cpCols = db.prepare('PRAGMA table_info(checkpoints)').all() as Array<{ name: string }>;
  const cpColNames = new Set(cpCols.map((c) => c.name));
  if (!cpColNames.has('branch')) {
    db.exec('ALTER TABLE checkpoints ADD COLUMN branch TEXT');
  }
}

export function pruneOldEvents(db: DatabaseSync, retentionDays = 30): number {
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const res = db
    .prepare('DELETE FROM events WHERE flushed = 1 AND created_at < ?')
    .run(cutoff);
  return Number(res.changes);
}

export function sanitizeFtsQuery(raw: string): string {
  if (!raw) return '';
  const cleaned = raw
    .replace(/[^\p{L}\p{N}_]+/gu, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 16);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}
