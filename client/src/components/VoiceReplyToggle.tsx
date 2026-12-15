/**
 * src/components/VoiceReplyToggle.tsx
 * -----------------------------------
 * Header 🔊/🔇 Voice Reply toggle: when ON, DEEKSH speaks each new
 * assistant reply aloud automatically (useChatStore hook); turning OFF
 * stops playback immediately. Preference persists in localStorage via
 * the workspace store. Hidden entirely where speechSynthesis is
 * unsupported.
 */

'use client';

import { Volume2, VolumeX } from 'lucide-react';
import { useWorkspaceStore } from '@/store/useWorkspaceStore';
import { isSpeechSupported, stopSpeaking } from '@/lib/speech';
import { cn } from '@/lib/utils';

export function VoiceReplyToggle() {
  const enabled = useWorkspaceStore((state) => state.voiceReplyEnabled);
  const setEnabled = useWorkspaceStore((state) => state.setVoiceReplyEnabled);

  if (!isSpeechSupported()) return null;

  const handleToggle = () => {
    const next = !enabled;
    setEnabled(next);
    if (!next) stopSpeaking();
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      aria-label="Voice Reply"
      aria-pressed={enabled}
      title={enabled ? 'Voice reply on — DEEKSH speaks replies aloud' : 'Voice reply off'}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        enabled
          ? 'border-line bg-accentsoft text-accent'
          : 'border-line bg-subtle text-ink2 hover:bg-elevated hover:text-ink',
      )}
    >
      {enabled ? (
        <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span className="hidden sm:inline">Voice Reply</span>
    </button>
  );
}

export default VoiceReplyToggle;
