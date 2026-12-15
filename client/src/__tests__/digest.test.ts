/**
 * client/src/__tests__/digest.test.ts
 * -----------------------------------
 * Client mirror of the server `/digest` builder: the Remembered context
 * section (pinned 📌 prefix + [category] lines, pinned→deadline→recent
 * ordering via selectDigestMemories, `- None` when empty).
 */

import { describe, it, expect } from 'vitest';
import { buildDigestMarkdown, selectDigestMemories } from '@/lib/digest';
import type { Memory } from '@/types';

function mem(overrides: Partial<Memory>): Memory {
  return {
    id: 'm1',
    content: 'User has a memory.',
    content_summary: null,
    category: 'fact',
    source_message_id: null,
    source_evidence: null,
    confidence: 'high',
    status: 'active',
    superseded_by: null,
    supersession_confirmed_by_user: false,
    conflict_with: null,
    sensitivity: 'normal',
    pinned: false,
    extraction_timestamp: '2026-12-01T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    expired_at: null,
    ...overrides,
  };
}

describe('client digest Remembered context', () => {
  it('renders pinned/deadline ordering with 📌 prefix and [category] lines', () => {
    const memories = selectDigestMemories([
      mem({ id: 'a', content: 'User likes tea.', category: 'preference', updated_at: '2026-12-12T00:00:00.000Z' }),
      mem({ id: 'b', content: 'User exam is on December 28, 2026.', category: 'deadline', updated_at: '2026-12-10T00:00:00.000Z' }),
      mem({ id: 'c', content: 'User lives in Hyderabad.', category: 'fact', pinned: true, updated_at: '2026-12-01T00:00:00.000Z' }),
    ]);
    const md = buildDigestMarkdown([], [], new Date('2026-12-14T00:00:00.000Z'), memories);

    expect(md).toContain('## Remembered context (3)');
    const pinnedIdx = md.indexOf('- 📌 [fact] User lives in Hyderabad.');
    const deadlineIdx = md.indexOf('- [deadline] User exam is on December 28, 2026.');
    const prefIdx = md.indexOf('- [preference] User likes tea.');
    expect(pinnedIdx).toBeGreaterThan(-1);
    expect(deadlineIdx).toBeGreaterThan(pinnedIdx);
    expect(prefIdx).toBeGreaterThan(deadlineIdx);
  });

  it('renders "- None" with no memories', () => {
    const md = buildDigestMarkdown([], [], new Date('2026-12-14T00:00:00.000Z'));
    expect(md).toContain('## Remembered context (0)\n- None');
  });
});
