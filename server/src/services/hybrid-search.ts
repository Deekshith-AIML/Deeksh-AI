/**
 * services/hybrid-search.ts
 * -------------------------
 * Hybrid ranking for memory retrieval: cosine vector similarity combined
 * with a BM25-style keyword score so exact tokens (roll numbers, dates,
 * codes, Telugu/English terms) are never missed by pure vector search.
 *
 *   hybrid = 0.65 · cosine + 0.35 · keyword + (pinned ? 0.05 : 0)
 *
 * The keyword score is an IDF-weighted token-overlap (BM25 family):
 * each query token contributes its inverse-document-frequency mass when
 * present in the document, normalized by the total query mass — so the
 * score lands in [0, 1]. Tokens containing digits (roll numbers, years,
 * dates, codes) carry double weight, boosting exact-match hits.
 *
 * Pure functions over token arrays — no I/O, fully unit-testable.
 */

/** Vector weight in the hybrid blend. */
export const HYBRID_VECTOR_WEIGHT = 0.65;
/** Keyword weight in the hybrid blend. */
export const HYBRID_KEYWORD_WEIGHT = 0.35;
/** Small additive boost for pinned memories. */
export const PINNED_BOOST = 0.05;

/**
 * Tokenize free text into lowercase alphanumeric tokens (Unicode-aware,
 * so Telugu and other scripts tokenize on word boundaries too).
 * Duplicate tokens collapse (set semantics for overlap scoring).
 */
export function tokenize(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
  return [...new Set(tokens)];
}

/** Tokens containing a digit (dates, roll numbers, codes) weigh double. */
function tokenWeight(token: string): number {
  return /\d/.test(token) ? 2 : 1;
}

/**
 * BM25-style normalized keyword score in [0, 1] for `docTokens` against
 * `queryTokens`, using document frequencies computed over `poolTokens`
 * (the candidate set being ranked). Exact token matches — especially
 * digit-bearing ones — dominate; partial overlaps score proportionally.
 */
export function keywordScore(
  queryTokens: string[],
  docTokens: string[],
  poolTokens: string[][],
): number {
  if (queryTokens.length === 0) return 0;
  const docSet = new Set(docTokens);

  // IDF per query token over the candidate pool (smoothed, always > 0).
  const poolSize = Math.max(poolTokens.length, 1);
  let totalWeight = 0;
  let hitWeight = 0;
  for (const token of queryTokens) {
    let df = 0;
    for (const poolDoc of poolTokens) {
      if (poolDoc.includes(token)) df += 1;
    }
    const idf = Math.log(1 + (poolSize - df + 0.5) / (df + 0.5));
    const weight = tokenWeight(token) * idf;
    totalWeight += weight;
    if (docSet.has(token)) hitWeight += weight;
  }
  if (totalWeight === 0) return 0;
  return Math.min(1, hitWeight / totalWeight);
}

/** Blend vector + keyword (+ pinned boost) into a hybrid score in [0, 1]. */
export function hybridScore(
  cosine: number,
  keyword: number,
  pinned: boolean,
): number {
  const vector = Math.min(1, Math.max(0, cosine));
  const lex = Math.min(1, Math.max(0, keyword));
  const blended =
    HYBRID_VECTOR_WEIGHT * vector +
    HYBRID_KEYWORD_WEIGHT * lex +
    (pinned ? PINNED_BOOST : 0);
  return Math.min(1, blended);
}
