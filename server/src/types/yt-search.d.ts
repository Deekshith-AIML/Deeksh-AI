/**
 * server/src/types/yt-search.d.ts
 * ------------------------------
 * Minimal ambient types for the untyped `yt-search` package (zero-cost
 * YouTube search). Only the surface media.service.ts uses is declared:
 * `yts(query)` resolving to `{ videos: [{ videoId, title, duration }] }`.
 */

declare module 'yt-search' {
  interface YtSearchVideo {
    videoId: string;
    title: string;
    duration?: { seconds?: number };
    [key: string]: unknown;
  }

  interface YtSearchResult {
    videos: YtSearchVideo[];
    [key: string]: unknown;
  }

  function yts(query: string): Promise<YtSearchResult>;

  export default yts;
}
