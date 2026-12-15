/**
 * src/lib/speech.ts
 * -----------------
 * Zero-cost browser Text-to-Speech wrapper (window.speechSynthesis)
 * for DEEKSH's two-way voice: clean markdown stripping before speaking,
 * natural-English voice preference, graceful degradation when the API
 * is unsupported (SSR/headless) — every entry point no-ops safely.
 */

/** True when browser speech synthesis is available. */
export function isSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * Reduce assistant Markdown to clean, speakable sentences:
 * strips code fences/backticks, bold/italic markers, headings,
 * blockquotes, bullet/numbered-list markers, table pipes, HTML tags,
 * raw URLs, and [N#]/[S#] citation tags — then normalizes whitespace
 * and space-before-punctuation.
 */
export function stripMarkdownForSpeech(input: string): string {
  let text = input ?? '';
  // Fenced/inline code: drop fence lines, keep the code words.
  text = text.replace(/```[a-zA-Z0-9_-]*/g, ' ');
  text = text.replace(/`/g, '');
  // Images → alt text; links → link text.
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // Citation markers like [N1], [S2].
  text = text.replace(/\[(?:N|S)\d+\]/g, '');
  // Raw URLs are noise when read aloud.
  text = text.replace(/https?:\/\/\S+/g, ' ');
  // Emphasis markers (keep the words).
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/__([^_]+)__/g, '$1');
  text = text.replace(/\*([^*]+)\*/g, '$1');
  text = text.replace(/(^|[^A-Za-z0-9_])_([^_]+)_/g, '$1$2');
  // Line-leading structure.
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, ' ');
  text = text.replace(/^\s*[-*+]\s+/gm, '');
  text = text.replace(/^\s*\d+[.)]\s+/gm, '');
  // Tables and stray HTML.
  text = text.replace(/\|/g, ', ');
  text = text.replace(/<[^>]+>/g, ' ');
  // Normalize.
  return text.replace(/\s+/g, ' ').replace(/\s+([.,!?;:])/g, '$1').trim();
}

/** Preferred voice names, most natural first. */
const VOICE_PREFERENCES = [
  'google us english',
  'google uk english',
  'microsoft aria',
  'microsoft guy',
  'microsoft jenny',
  'samantha',
];

/**
 * Pick a clear natural English voice: preferred named voices first,
 * then en-US/en-GB/en by language tag, then the system default/first.
 */
export function pickSpeechVoice(
  voices: SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;
  const byName = (needle: string) =>
    voices.find((v) => v.name.toLowerCase().includes(needle));
  for (const pref of VOICE_PREFERENCES) {
    const hit = byName(pref);
    if (hit) return hit;
  }
  const byLang = (prefix: string) =>
    voices.find((v) => v.lang?.toLowerCase().startsWith(prefix));
  return (
    byLang('en-us') ??
    byLang('en-gb') ??
    byLang('en') ??
    voices.find((v) => v.default) ??
    voices[0] ??
    null
  );
}

export interface SpeakOptions {
  onEnd?: () => void;
  onError?: () => void;
  /** Speech rate; defaults to a natural 1.02. */
  rate?: number;
}

/**
 * Speak text aloud (markdown-stripped). Cancels any in-flight utterance
 * first. Returns false (no-op) when unsupported or the cleaned text is
 * empty.
 */
export function speakText(text: string, options?: SpeakOptions): boolean {
  if (!isSpeechSupported()) return false;
  const clean = stripMarkdownForSpeech(text);
  if (!clean) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.rate = options?.rate ?? 1.02;
    utterance.lang = 'en-US';
    const voice = pickSpeechVoice(window.speechSynthesis.getVoices());
    if (voice) utterance.voice = voice;
    if (options?.onEnd) utterance.onend = options.onEnd;
    if (options?.onError) utterance.onerror = options.onError;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/** Stop any in-flight speech immediately (no-op when unsupported). */
export function stopSpeaking(): void {
  if (!isSpeechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Already stopped.
  }
}
