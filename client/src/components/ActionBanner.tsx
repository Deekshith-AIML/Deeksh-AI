/**
 * src/components/ActionBanner.tsx
 * -------------------------------
 * Compact "Opened <site> ↗" confirmation pill (Pass: open_url).
 *
 * Shown whenever a chat turn emits an OPEN_URL client action. The store
 * also attempts `window.open` immediately; if a popup blocker stopped
 * that, this pill's link is the one-click fallback. Auto-dismisses after
 * 8 seconds or via the × button.
 */

'use client';

import { useEffect } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { useChatStore } from '@/store/useChatStore';

export function ActionBanner() {
  const openedUrl = useChatStore((state) => state.openedUrl);
  const clearOpenedUrl = useChatStore((state) => state.clearOpenedUrl);

  useEffect(() => {
    if (!openedUrl) return;
    const timer = setTimeout(clearOpenedUrl, 8000);
    return () => clearTimeout(timer);
  }, [openedUrl, clearOpenedUrl]);

  if (!openedUrl) return null;

  return (
    <div
      role="status"
      className="fixed left-1/2 top-3 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900 py-1.5 pl-3 pr-1.5 text-xs font-medium text-white shadow-lg"
    >
      <a
        href={openedUrl.url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 hover:underline"
      >
        Opened {openedUrl.label}
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </a>
      <button
        type="button"
        onClick={clearOpenedUrl}
        aria-label="Dismiss"
        className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
      >
        <X className="h-3 w-3" aria-hidden="true" />
      </button>
    </div>
  );
}

export default ActionBanner;
