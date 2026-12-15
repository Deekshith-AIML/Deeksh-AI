/**
 * services/knowledge.service.ts
 * -----------------------------
 * Personal Knowledge Base (migration 0020): user notes + txt/md files,
 * chunked (~600 chars, overlapping, max 25/doc) with 768-d embeddings
 * from the local provider, searched via `match_knowledge_chunks`.
 *
 * RESILIENCE: ingestion NEVER fails because Ollama is offline — chunks
 * whose embedding can't be produced store NULL and remain findable via
 * the keyword fallback in `searchKnowledge`. Wrong-dimension vectors
 * are rejected with the same SPACE_MISMATCH guard as the document
 * pipeline (768-d space only here).
 *
 * SECURITY: every query is scoped by the verified `userId` (+ RLS);
 * cross-user ids are indistinguishable from missing ones.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { embed, EMBEDDING_DIMENSION_768 } from './embedding.service.js';

/** Database/service failure (server logs only; sanitized by the app). */
export class KnowledgeError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'KnowledgeError';
  }
}

export interface KnowledgeDoc {
  id: string;
  user_id: string;
  title: string;
  source_type: 'note' | 'file';
  content: string;
  created_at: string;
  updated_at: string;
}

/** A document row plus its chunk count (list views). */
export interface KnowledgeDocWithCount extends KnowledgeDoc {
  chunk_count: number;
}

export interface KnowledgeSearchHit {
  docId: string;
  title: string;
  snippet: string;
  score: number;
}

/** Vector similarity threshold for injection/retrieval (cosine). */
export const KNOWLEDGE_SCORE_THRESHOLD = 0.45;

export const CHUNK_TARGET_CHARS = 600;
export const CHUNK_OVERLAP_CHARS = 100;
export const MAX_CHUNKS_PER_DOC = 25;
const SNIPPET_CHARS = 240;
/** Keyword fallback scans at most this many recent chunks (JS-side match). */
const KEYWORD_SCAN_LIMIT = 200;

/**
 * Split text into overlapping ~600-char chunks (max 25). Whitespace is
 * normalized first; boundaries prefer word edges when nearby.
 */
export function chunkContent(content: string): string[] {
  const text = content.replace(/\s+/g, ' ').trim();
  if (!text) return [];

  const chunks: string[] = [];
  const step = CHUNK_TARGET_CHARS - CHUNK_OVERLAP_CHARS;
  let start = 0;
  while (start < text.length && chunks.length < MAX_CHUNKS_PER_DOC) {
    let end = Math.min(start + CHUNK_TARGET_CHARS, text.length);
    if (end < text.length) {
      const lastSpace = text.lastIndexOf(' ', end);
      if (lastSpace > start + CHUNK_TARGET_CHARS / 2) end = lastSpace;
    }
    const piece = text.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= text.length) break;
    start = Math.max(end - CHUNK_OVERLAP_CHARS, start + 1);
  }
  return chunks;
}

function truncateSnippet(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS)}…` : flat;
}

/** Embed one chunk; null when the provider is offline or wrong-dimension. */
async function tryEmbed(text: string): Promise<number[] | null> {
  try {
    const vector = await embed(text, { role: 'document' });
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSION_768) {
      return null;
    }
    return vector;
  } catch {
    return null;
  }
}

/**
 * Ingest a note/file: insert the doc, chunk it, embed each chunk
 * (best-effort per chunk), and persist. Returns the document row.
 */
export async function ingestDocument(
  client: SupabaseClient,
  userId: string,
  input: { title: string; content: string; sourceType?: 'note' | 'file' },
): Promise<KnowledgeDoc> {
  const title = input.title.trim();
  const content = input.content;
  if (!title) throw new KnowledgeError('A title is required.', 'TITLE_REQUIRED');
  if (!content || !content.trim()) {
    throw new KnowledgeError('Content is required.', 'CONTENT_REQUIRED');
  }

  const nowIso = new Date().toISOString();
  const { data, error } = await client
    .from('knowledge_docs')
    .insert({
      user_id: userId,
      title,
      source_type: input.sourceType ?? 'note',
      content,
      created_at: nowIso,
      updated_at: nowIso,
    })
    .select()
    .single();
  if (error || !data) {
    throw new KnowledgeError(`Failed to save document: ${error?.message ?? 'no row'}`, error?.code);
  }
  const doc = data as KnowledgeDoc;

  const pieces = chunkContent(content);
  if (pieces.length > 0) {
    const rows = [];
    for (let i = 0; i < pieces.length; i += 1) {
      const embedding = await tryEmbed(pieces[i]!);
      rows.push({
        doc_id: doc.id,
        user_id: userId,
        chunk_index: i,
        content: pieces[i]!,
        embedding,
        created_at: nowIso,
      });
    }
    const { error: chunkError } = await client.from('knowledge_chunks').insert(rows);
    if (chunkError) {
      throw new KnowledgeError(`Failed to save chunks: ${chunkError.message}`, chunkError.code);
    }
  }

  return doc;
}

/** Keyword fallback: JS substring match over the user's recent chunks. */
async function keywordSearch(
  client: SupabaseClient,
  userId: string,
  query: string,
  limit: number,
): Promise<KnowledgeSearchHit[]> {
  const tokens = [
    ...new Set(
      query
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 3),
    ),
  ];
  if (tokens.length === 0) return [];

  const { data, error } = await client
    .from('knowledge_chunks')
    .select('id, doc_id, content, chunk_index')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(KEYWORD_SCAN_LIMIT);
  if (error || !data) return [];

  const requiredMatches = tokens.length > 2 ? Math.ceil(tokens.length / 2) : 1;
  const scored: KnowledgeSearchHit[] = [];
  for (const row of data as Array<{ doc_id: string; content: string }>) {
    const haystack = row.content.toLowerCase();
    const matched = tokens.filter((t) => haystack.includes(t)).length;
    if (matched < requiredMatches) continue;
    scored.push({
      docId: row.doc_id,
      title: '',
      snippet: truncateSnippet(row.content),
      // 0.5..0.9 — always at/above the injection threshold (explicit match).
      score: 0.5 + 0.4 * (matched / tokens.length),
    });
  }

  if (scored.length === 0) return scored;

  // Resolve titles in one scoped query.
  const docIds = [...new Set(scored.map((s) => s.docId))];
  const { data: docs } = await client
    .from('knowledge_docs')
    .select('id, title')
    .eq('user_id', userId)
    .in('id', docIds);
  const titleById = new Map(
    ((docs ?? []) as Array<{ id: string; title: string }>).map((d) => [d.id, d.title]),
  );
  for (const hit of scored) {
    hit.title = titleById.get(hit.docId) ?? 'Untitled';
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Search the user's knowledge base. Vector similarity first
 * (`match_knowledge_chunks`); keyword substring matching when embeddings
 * are unavailable or nothing clears the threshold. Never throws.
 */
export async function searchKnowledge(
  client: SupabaseClient,
  userId: string,
  query: string,
  limit = 4,
): Promise<KnowledgeSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  // Vector path (768-d only).
  let queryEmbedding: number[] | null = null;
  try {
    const vector = await embed(trimmed, { role: 'query' });
    if (Array.isArray(vector) && vector.length === EMBEDDING_DIMENSION_768) {
      queryEmbedding = vector;
    }
  } catch {
    queryEmbedding = null;
  }

  if (queryEmbedding) {
    try {
      const { data, error } = await (client as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { message: string } | null }>;
      }).rpc('match_knowledge_chunks', {
        query_embedding: queryEmbedding,
        p_user_id: userId,
        match_threshold: KNOWLEDGE_SCORE_THRESHOLD,
        match_count: limit,
      });
      if (!error && Array.isArray(data) && data.length > 0) {
        return (data as Array<Record<string, unknown>>).map((r) => ({
          docId: String(r.doc_id ?? ''),
          title: String(r.title ?? ''),
          snippet: truncateSnippet(String(r.content ?? '')),
          score: Number(r.similarity ?? 0),
        }));
      }
    } catch {
      // Fall through to keyword search.
    }
  }

  return keywordSearch(client, userId, trimmed, limit);
}

// ---------------------------------------------------------------------------
// Generic document-reference fallback ("what is in the pdf?")
// ---------------------------------------------------------------------------

/**
 * An uploaded filename mentioned in the message, e.g. "Deekshith.pdf".
 * Requires a name before the extension so bare "the pdf" stays generic.
 */
const FILENAME_CUE_RE = /(?:^|\s)([A-Za-z0-9][\w\-]*\.(?:pdf|txt|md|csv))\b/i;

/**
 * Generic references to the just-uploaded document ("the pdf", "this
 * document", "what is there in the pdf", "summarize the file", …).
 * Such questions carry almost no content tokens, so BOTH vector
 * similarity and keyword overlap fall below retrieval thresholds even
 * though the user plainly means their latest upload.
 */
const GENERIC_DOC_CUE_RE =
  /\b(?:(?:the|this|that)\s+(?:pdf|document|doc|file|uploaded\s+(?:file|document|pdf))|what(?:'s|\s+is)\s+(?:there\s+)?(?:in|inside|about)\s+(?:the\s+|this\s+|that\s+)?(?:pdf|document|doc|file|uploaded)|summar(?:y|ize|ise)\s+(?:the\s+|this\s+|that\s+)?(?:pdf|document|doc|file|upload(?:ed)?(?:\s+(?:file|document|pdf))?))\b/i;

function fileExtensionOf(name: string): string | null {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
}

/** Extension implied by the cue wording ("the pdf" → 'pdf'), else null. */
function extensionHintFromText(text: string): string | null {
  if (/\bpdf\b/i.test(text)) return 'pdf';
  if (/\bcsv\b/i.test(text)) return 'csv';
  if (/\bmarkdown\b/i.test(text)) return 'md';
  return null;
}

export interface DocumentCue {
  /** Explicit filename mentioned (e.g. "Deekshith.pdf"), or null for generic cues. */
  filename: string | null;
  /**
   * File-extension hint from the cue word ("the pdf" → 'pdf'), used to
   * prefer docs of that type over a merely-newer different-type upload.
   */
  extension: string | null;
}

/**
 * Detect a generic document-reference cue in a user message.
 * Returns the mentioned filename when present (strongest signal), a
 * generic cue object otherwise, or null when the message does not
 * reference an uploaded document.
 */
export function extractDocumentCue(message: string): DocumentCue | null {
  const trimmed = message.trim();
  if (!trimmed) return null;
  const filenameMatch = FILENAME_CUE_RE.exec(trimmed);
  if (filenameMatch?.[1]) {
    const name = filenameMatch[1].trim();
    // Reject bare extensions / sentence fragments as filenames.
    if (name.length > 4 && !/^(the|this|that|a|an)\s/i.test(name)) {
      return { filename: name, extension: fileExtensionOf(name) };
    }
  }
  if (GENERIC_DOC_CUE_RE.test(trimmed)) {
    return { filename: null, extension: extensionHintFromText(trimmed) };
  }
  return null;
}

/**
 * Fetch the opening chunks of the user's most relevant uploaded
 * document for a generic reference: the doc whose title matches the
 * mentioned filename when given, otherwise their most recently
 * uploaded/indexed document. Ordered by chunk_index ASC (document
 * order, ideal for summarization), up to `limit` chunks. Returns []
 * when the user has no documents. Never throws on empty results.
 */
export async function fetchLatestDocumentChunks(
  client: SupabaseClient,
  userId: string,
  options?: { filename?: string | null; extension?: string | null; limit?: number },
): Promise<KnowledgeSearchHit[]> {
  const limit = options?.limit ?? 6;
  try {
    const latestDoc = async (titlePattern?: string): Promise<KnowledgeDoc | undefined> => {
      let q = client
        .from('knowledge_docs')
        .select('*')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false })
        .limit(1);
      if (titlePattern) q = q.ilike('title', titlePattern);
      const { data } = await q;
      return Array.isArray(data) ? (data[0] as KnowledgeDoc | undefined) : undefined;
    };

    // Preference chain: named filename → extension-matching doc (so
    // "the pdf" finds the newest PDF even if a .txt was uploaded after
    // it) → most recent document overall.
    let doc: KnowledgeDoc | undefined;
    if (options?.filename) {
      doc = await latestDoc(`%${options.filename}%`);
    }
    if (!doc && options?.extension) {
      doc = await latestDoc(`%.${options.extension}`);
    }
    if (!doc) {
      doc = await latestDoc();
    }
    if (!doc) return [];

    const { data: chunks } = await client
      .from('knowledge_chunks')
      .select('*')
      .eq('doc_id', doc.id)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(limit);
    if (!Array.isArray(chunks) || chunks.length === 0) return [];

    return chunks.map((c) => ({
      docId: doc!.id,
      title: doc!.title,
      snippet: truncateSnippet(String((c as { content?: unknown }).content ?? '')),
      // Direct document-order hits are treated as strong evidence.
      score: 0.9,
    }));
  } catch {
    return [];
  }
}

/**
 * Resolve generic-document-cue hits for a message: null cue → [].
 * Convenience wrapper used by both /ask and normal chat grounding.
 */
export async function resolveDocumentCueHits(
  client: SupabaseClient,
  userId: string,
  message: string,
  limit = 6,
): Promise<KnowledgeSearchHit[]> {
  const cue = extractDocumentCue(message);
  if (!cue) return [];
  return fetchLatestDocumentChunks(client, userId, {
    filename: cue.filename,
    extension: cue.extension,
    limit,
  });
}

/**
 * Fetch a document's opening chunks by id (document order) — used to
 * ground the CURRENT turn with a just-ingested URL's content.
 */
export async function getDocumentChunksById(
  client: SupabaseClient,
  userId: string,
  docId: string,
  limit = 6,
): Promise<KnowledgeSearchHit[]> {
  try {
    const { data: docs } = await client
      .from('knowledge_docs')
      .select('*')
      .eq('id', docId)
      .eq('user_id', userId)
      .limit(1);
    const doc = (Array.isArray(docs) ? docs[0] : undefined) as KnowledgeDoc | undefined;
    if (!doc) return [];
    const { data: chunks } = await client
      .from('knowledge_chunks')
      .select('*')
      .eq('doc_id', doc.id)
      .eq('user_id', userId)
      .order('chunk_index', { ascending: true })
      .limit(limit);
    if (!Array.isArray(chunks) || chunks.length === 0) return [];
    return chunks.map((c) => ({
      docId: doc.id,
      title: doc.title,
      snippet: truncateSnippet(String((c as { content?: unknown }).content ?? '')),
      score: 0.9,
    }));
  } catch {
    return [];
  }
}

/** List the user's knowledge documents (newest first) with chunk counts. */
export async function listDocuments(
  client: SupabaseClient,
  userId: string,
): Promise<KnowledgeDocWithCount[]> {
  const { data, error } = await client
    .from('knowledge_docs')
    .select('*')
    .eq('user_id', userId)
    .order('updated_at', { ascending: false });
  if (error) {
    throw new KnowledgeError(`Failed to list documents: ${error.message}`, error.code);
  }
  const docs = (data ?? []) as KnowledgeDoc[];
  if (docs.length === 0) return [];

  const { data: chunks } = await client
    .from('knowledge_chunks')
    .select('doc_id')
    .eq('user_id', userId);
  const counts = new Map<string, number>();
  for (const c of (chunks ?? []) as Array<{ doc_id: string }>) {
    counts.set(c.doc_id, (counts.get(c.doc_id) ?? 0) + 1);
  }

  return docs.map((d) => ({ ...d, chunk_count: counts.get(d.id) ?? 0 }));
}

/** Delete a user-owned document (chunks cascade). False when not owned/missing. */
export async function deleteDocument(
  client: SupabaseClient,
  userId: string,
  docId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from('knowledge_docs')
    .delete()
    .eq('id', docId)
    .eq('user_id', userId)
    .select('id');

  if (error) {
    throw new KnowledgeError(`Failed to delete document: ${error.message}`, error.code);
  }
  return (data?.length ?? 0) > 0;
}
