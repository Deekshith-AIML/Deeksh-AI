/**
 * src/components/MediaPlayerBar.tsx
 * ---------------------------------
 * Dismissible mini-player bar (Pass 2) shown when a chat turn emits a
 * PLAY_MEDIA client action (the `play_media` tool or the `/play` slash
 * command).
 *
 * - YouTube track with an `embedId`  → embedded iframe player
 *   (`youtube.com/embed/<id>?autoplay=1`) with the track title, an
 *   "Open in YouTube" external link, and a Close (×) button.
 * - No `embedId` (Spotify or unresolved search fallback) → compact
 *   launch banner with a one-click "Open Link" button.
 *
 * State lives in `useChatStore.activeMedia`; this component only renders
 * (and dismisses via `clearMedia`). Mounted by the dashboard as a fixed
 * bottom bar so playback survives chat scroll and board interactions.
 */

'use client';

import { ExternalLink, Play, X } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';

export function MediaPlayerBar() {
  const activeMedia = useChatStore((state) => state.activeMedia);
  const clearMedia = useChatStore((state) => state.clearMedia);

  if (!activeMedia) return null;

  const isYouTube = activeMedia.platform === 'youtube';
  const canEmbed = activeMedia.embedId !== null && activeMedia.embedId.length > 0;

  const openLink = () => {
    window.open(activeMedia.url, '_blank', 'noopener,noreferrer');
  };

  return (
    <div
      role="region"
      aria-label="Media player"
      className="fixed inset-x-0 bottom-0 z-50 border-t border-white/10 bg-slate-900/90 text-white shadow-2xl backdrop-blur-md"
    >
      <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-6">
        {/* Track title + platform */}
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10">
            <Play className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{activeMedia.title}</p>
            <p className="text-xs text-slate-400">
              {isYouTube ? 'YouTube' : 'Spotify'}
              {canEmbed ? ' · embedded player' : ' · opens externally'}
            </p>
          </div>
          {canEmbed && (
            <span className="flex shrink-0 items-end gap-0.5" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="w-0.5 animate-pulse rounded bg-indigo-400"
                  style={{ height: `${7 + i * 3}px`, animationDelay: `${i * 0.18}s` }}
                />
              ))}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 sm:ml-auto">
          {canEmbed ? (
            <a
              href={activeMedia.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/20"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open in YouTube
            </a>
          ) : (
            <button
              type="button"
              onClick={openLink}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-2.5 py-1.5 text-xs font-medium hover:bg-white/20"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              Open Link
            </button>
          )}
          <button
            type="button"
            onClick={clearMedia}
            aria-label="Close player"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Embedded YouTube player (16:9, capped height so the bar stays slim) */}
      {canEmbed && (
        <div className="mx-auto w-full max-w-7xl px-4 pb-3 sm:px-6">
          <div className="max-h-56 w-full overflow-hidden rounded-lg bg-black sm:max-w-md">
            <iframe
              className="aspect-video h-full w-full"
              src={`https://www.youtube.com/embed/${activeMedia.embedId}?autoplay=1`}
              title={activeMedia.title}
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
            />
          </div>
        </div>
      )}
    </div>
  );
}

export default MediaPlayerBar;
