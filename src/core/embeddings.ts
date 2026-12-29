import type { DatabaseSync } from 'node:sqlite';

export function stripAccents(text: string): string {
  return text
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function getTrigrams(text: string): Set<string> {
  const norm = stripAccents(text).replace(/\s+/g, ' ').trim();
  const out = new Set<string>();
  if (norm.length < 3) {
    if (norm) out.add(norm);
    return out;
  }
  for (let i = 0; i <= norm.length - 3; i++) {
    out.add(norm.slice(i, i + 3));
  }
  return out;
}

export function trigramSimilarity(a: string, b: string): number {
  const ta = getTrigrams(a);
  const tb = getTrigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersect = 0;
  for (const t of ta) {
    if (tb.has(t)) intersect++;
  }
  const union = ta.size + tb.size - intersect;
  return union === 0 ? 0 : intersect / union;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export function isExternalEmbedConfigured(): boolean {
  const provider = (process.env.AGYMEM_EMBED_PROVIDER || '').trim().toLowerCase();
  return provider === 'ollama' || provider === 'openai';
}

export function getActiveEmbedModel(): string | null {
  const provider = (process.env.AGYMEM_EMBED_PROVIDER || '').trim().toLowerCase();
  if (provider === 'ollama') return process.env.AGYMEM_EMBED_MODEL || 'nomic-embed-text';
  if (provider === 'openai') return process.env.AGYMEM_EMBED_MODEL || 'text-embedding-3-small';
  return null;
}

export async function embedText(
  text: string,
  options?: { timeoutMs?: number; onError?: (err: string) => void },
): Promise<{ model: string; vector: number[] } | null> {
  const provider = (process.env.AGYMEM_EMBED_PROVIDER || '').trim().toLowerCase();
  if (!provider || !text.trim()) return null;
  const timeoutMs =
    options?.timeoutMs ?? (Number(process.env.AGYMEM_EMBED_TIMEOUT_MS) || 2500);

  try {
    if (provider === 'ollama') {
      const baseUrl = (process.env.AGYMEM_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
      const model = process.env.AGYMEM_EMBED_MODEL || 'nomic-embed-text';
      const resp = await fetch(`${baseUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt: text.slice(0, 4000) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        options?.onError?.(`HTTP ${resp.status}`);
        return null;
      }
      const data = (await resp.json()) as { embedding?: number[] };
      if (Array.isArray(data.embedding) && data.embedding.length > 0) {
        return { model, vector: data.embedding };
      }
      return null;
    }

    if (provider === 'openai') {
      const apiKey = process.env.AGYMEM_EMBED_API_KEY || '';
      if (!apiKey) return null;
      const baseUrl = (process.env.AGYMEM_EMBED_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const model = process.env.AGYMEM_EMBED_MODEL || 'text-embedding-3-small';
      const resp = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model, input: text.slice(0, 4000) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        options?.onError?.(`HTTP ${resp.status}`);
        return null;
      }
      const data = (await resp.json()) as { data?: Array<{ embedding?: number[] }> };
      const vec = data.data?.[0]?.embedding;
      if (Array.isArray(vec) && vec.length > 0) {
        return { model, vector: vec };
      }
      return null;
    }
  } catch (err) {
    options?.onError?.(err instanceof Error ? err.message : String(err));
    return null;
  }
  return null;
}

export function upsertEmbedding(
  db: DatabaseSync,
  id: string,
  model: string,
  vector: number[],
  contentHash: string,
): void {
  db.prepare(`
    INSERT INTO memory_embeddings (id, model, vector_json, content_hash, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      model = excluded.model,
      vector_json = excluded.vector_json,
      content_hash = excluded.content_hash,
      updated_at = excluded.updated_at
  `).run(id, model, JSON.stringify(vector), contentHash, new Date().toISOString());
}

export function getEmbeddingsByIds(
  db: DatabaseSync,
  ids: string[],
  model?: string | null,
): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (ids.length === 0) return out;
  const activeModel = model !== undefined ? model : getActiveEmbedModel();
  const CHUNK = 400;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(', ');
    const sql = activeModel
      ? `SELECT id, vector_json FROM memory_embeddings WHERE model = ? AND id IN (${placeholders})`
      : `SELECT id, vector_json FROM memory_embeddings WHERE id IN (${placeholders})`;
    const params = activeModel ? [activeModel, ...slice] : slice;
    const rows = db.prepare(sql).all(...params) as Array<{ id: string; vector_json: string }>;
    for (const r of rows) {
      try {
        const vec = JSON.parse(r.vector_json) as number[];
        if (Array.isArray(vec) && vec.length > 0) out.set(r.id, vec);
      } catch {
        // ignore
      }
    }
  }
  return out;
}

export async function reindexEmbeddings(
  db: DatabaseSync,
  options?: { force?: boolean },
): Promise<{
  total: number;
  embedded: number;
  skipped: number;
  failed: number;
  lastError?: string;
  pruned: number;
  configured: boolean;
}> {
  const pruneRes = db
    .prepare('DELETE FROM memory_embeddings WHERE id NOT IN (SELECT id FROM memories)')
    .run();
  const pruned = Number(pruneRes.changes);

  const rows = db
    .prepare("SELECT id, title, body, content_hash FROM memories WHERE status = 'active'")
    .all() as Array<{ id: string; title: string; body: string; content_hash: string }>;

  const activeModel = getActiveEmbedModel();
  if (!isExternalEmbedConfigured() || !activeModel) {
    return {
      total: rows.length,
      embedded: 0,
      skipped: rows.length,
      failed: 0,
      pruned,
      configured: false,
    };
  }

  const existingRows = db
    .prepare('SELECT id, model, content_hash FROM memory_embeddings')
    .all() as Array<{ id: string; model: string; content_hash: string }>;
  const existingMap = new Map(existingRows.map((r) => [r.id, r]));

  let embedded = 0;
  let skipped = 0;
  let failed = 0;
  let lastError: string | undefined;
  const force = Boolean(options?.force);
  const batchTimeout = Number(process.env.AGYMEM_EMBED_TIMEOUT_MS) || 10_000;

  for (const row of rows) {
    const prev = existingMap.get(row.id);
    if (!force && prev && prev.content_hash === row.content_hash && prev.model === activeModel) {
      skipped++;
      continue;
    }
    const emb = await embedText(`${row.title}\n${row.body}`, {
      timeoutMs: batchTimeout,
      onError: (err) => {
        lastError = err;
      },
    });
    if (emb) {
      upsertEmbedding(db, row.id, emb.model, emb.vector, row.content_hash);
      embedded++;
    } else {
      failed++;
    }
  }

  return {
    total: rows.length,
    embedded,
    skipped,
    failed,
    ...(lastError ? { lastError } : {}),
    pruned,
    configured: true,
  };
}
