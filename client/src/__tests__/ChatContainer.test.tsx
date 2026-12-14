/**
 * client/src/__tests__/ChatContainer.test.tsx
 * -------------------------------------------
 * Tests for the chat message list + citation rendering (requirement d):
 *   - empty state invite
 *   - user/assistant bubbles rendered in order
 *   - typing indicator while the assistant reply is pending
 *   - inline `[S#]` markers stay visible in the reply text
 *   - resolved document sources render as chips linking to the viewer
 *     with correct page/chunk/heading provenance
 *
 * The real Zustand chat store supplies the messages; no network involved.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import ChatContainer, { buildChatExportMarkdown } from '@/components/chat/ChatContainer';
import { useChatStore } from '@/store/useChatStore';
import type { ChatMessage, DocumentSource } from '@/types';

function setMessages(messages: ChatMessage[]): void {
  useChatStore.setState({ messages, isLoading: false, error: null });
}

describe('ChatContainer — message list', () => {
  beforeEach(() => {
    setMessages([]);
  });

  it('shows the empty state without the old greeting block or sub-navbar', () => {
    render(<ChatContainer />);

    // Redundant greeting/helper copy removed (the brief card greets).
    expect(screen.queryByText('Start a conversation')).not.toBeInTheDocument();
    expect(screen.queryByText(/Remind me to buy groceries/)).not.toBeInTheDocument();
    // No internal sub-header (History / Export Chat / + New Chat).
    expect(screen.queryByRole('button', { name: /Export Chat/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Chat/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Assistant is typing')).not.toBeInTheDocument();
  });

  it('renders user and assistant messages in order', () => {
    setMessages([
      { id: 'm1', role: 'user', content: 'Remind me to buy groceries tomorrow' },
      { id: 'm2', role: 'assistant', content: 'Done — I created a task for you.' },
    ]);

    render(<ChatContainer />);

    const userBubble = screen.getByText('Remind me to buy groceries tomorrow');
    const assistantBubble = screen.getByText('Done — I created a task for you.');
    expect(userBubble).toBeInTheDocument();
    expect(assistantBubble).toBeInTheDocument();

    // The assistant reply must come after the user message in DOM order.
    const position = userBubble.compareDocumentPosition(assistantBubble);
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the typing indicator while the assistant reply is pending', () => {
    setMessages([
      { id: 'm1', role: 'user', content: 'Create a task' },
      { id: 'm2', role: 'assistant', content: '', isLoading: true },
    ]);

    render(<ChatContainer />);

    expect(screen.getByLabelText('Assistant is typing')).toBeInTheDocument();
    expect(screen.queryByText('Create a task')).toBeInTheDocument();
  });
});

describe('ChatContainer — document citations ([S#])', () => {
  const sources: DocumentSource[] = [
    {
      marker: 'S1',
      document_id: 'doc-1',
      chunk_id: 'chunk-1',
      filename: 'report.pdf',
      page: 3,
      heading: 'Results',
      similarity: 0.91,
    },
    {
      marker: 'S2',
      document_id: 'doc-1',
      chunk_id: 'chunk-2',
      filename: 'report.pdf',
      page: null,
      heading: 'Appendix',
      similarity: 0.82,
    },
  ];

  beforeEach(() => {
    setMessages([]);
  });

  it('keeps inline [S#] markers visible in the reply text', () => {
    setMessages([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Revenue grew 12% in Q3 [S1]; the caveat is in the appendix [S2].',
        sources,
      },
    ]);

    render(<ChatContainer />);

    expect(
      screen.getByText((text) => text.includes('[S1]') && text.includes('[S2]')),
    ).toBeInTheDocument();
  });

  it('renders one citation chip per resolved source with page provenance', () => {
    setMessages([
      {
        id: 'm1',
        role: 'assistant',
        content: 'Revenue grew 12% in Q3 [S1]; see the appendix [S2].',
        sources,
      },
    ]);

    render(<ChatContainer />);

    const s1 = screen.getByRole('link', { name: 'S1: report.pdf p.3' });
    expect(s1).toHaveAttribute(
      'href',
      '/documents/doc-1?page=3&chunk=chunk-1&heading=Results',
    );
    expect(s1).toHaveAttribute('target', '_blank');
    expect(s1).toHaveAttribute('rel', 'noopener noreferrer');
    expect(s1).toHaveAttribute('title', 'Results');

    // No page → no invented `p.` suffix, heading drives the link instead.
    const s2 = screen.getByRole('link', { name: 'S2: report.pdf' });
    expect(s2).toHaveAttribute(
      'href',
      '/documents/doc-1?chunk=chunk-2&heading=Appendix',
    );
    expect(s2.getAttribute('href')).not.toContain('page=');

    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('renders no citation chips for a reply without sources', () => {
    setMessages([
      { id: 'm1', role: 'assistant', content: 'No documents were consulted.' },
    ]);

    render(<ChatContainer />);

    expect(screen.getByText('No documents were consulted.')).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

describe('ChatContainer — execution stage badges (Pass 1)', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: [
        { id: 'm1', role: 'user', content: 'Create a task' },
        { id: 'm2', role: 'assistant', content: '', isLoading: true },
      ],
      isLoading: true,
      chatStage: null,
      error: null,
    });
  });

  it.each([
    ['analyzing', 'Analyzing request…'],
    ['tools', 'Running tools…'],
    ['finalizing', 'Finalizing…'],
  ] as const)('shows the "%s" stage badge', (stage, label) => {
    useChatStore.setState({ chatStage: stage });

    render(<ChatContainer />);

    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('shows no stage badge when idle (chatStage null)', () => {
    useChatStore.setState({ chatStage: null, isLoading: false });

    render(<ChatContainer />);

    expect(screen.queryByText('Analyzing request…')).not.toBeInTheDocument();
    expect(screen.queryByText('Running tools…')).not.toBeInTheDocument();
    expect(screen.queryByText('Finalizing…')).not.toBeInTheDocument();
  });
});

describe('ChatContainer — no internal sub-navbar; export builder intact', () => {
  // The Export Chat button now lives ONLY in the global header (page.tsx);
  // ChatContainer keeps the pure Markdown builder it uses.
  it('builds export markdown with turns + resolved sources', () => {
    const markdown = buildChatExportMarkdown(
      [
        { id: 'm1', role: 'user', content: 'What is the launch code?', created_at: '2026-12-13T10:00:00.000Z' },
        {
          id: 'm2',
          role: 'assistant',
          content: 'The code is 77429 [S1].',
          created_at: '2026-12-13T10:00:05.000Z',
          sources: [
            {
              marker: 'S1',
              document_id: 'doc-1',
              chunk_id: 'c1',
              filename: 'plan.pdf',
              page: 2,
              heading: null,
              similarity: 0.9,
            },
          ],
        },
      ],
      null,
      new Date('2026-12-13T00:00:00.000Z'),
    );

    expect(markdown).toContain('# DEEKSH AI Chat');
    expect(markdown).toContain('## You');
    expect(markdown).toContain('What is the launch code?');
    expect(markdown).toContain('## DEEKSH AI');
    expect(markdown).toContain('The code is 77429 [S1].');
    expect(markdown).toContain('[S1](/documents/doc-1?page=2');
  });

  it('renders no Export Chat / New Chat buttons inside the chat pane', () => {
    setMessages([{ id: 'm1', role: 'user', content: 'hello there' }]);
    render(<ChatContainer />);
    expect(screen.queryByRole('button', { name: /Export Chat/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /New Chat/ })).not.toBeInTheDocument();
  });
});

describe('ChatContainer — empty state starter cards', () => {
  beforeEach(() => {
    useChatStore.setState({ composerText: '' });
  });

  it('shows shortened starter cards (no redundant greeting block)', () => {
    setMessages([]);

    render(<ChatContainer />);

    expect(screen.queryByText(/Good (morning|afternoon|evening)/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create a task/ })).toBeInTheDocument();
    expect(screen.getByText('Set priority & due date')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search the web/ })).toBeInTheDocument();
    expect(screen.getByText('Live answers with citations')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Play focus audio/ })).toBeInTheDocument();
    expect(screen.getByText('Lo-fi stream for deep work')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Ask my notes/ })).toBeInTheDocument();
    expect(screen.getByText('Search saved docs & memory')).toBeInTheDocument();
  });

  it('starter card click pre-fills the composer', () => {
    setMessages([]);

    render(<ChatContainer />);
    fireEvent.click(screen.getByRole('button', { name: /Create a task/ }));

    expect(useChatStore.getState().composerText).toBe('/todo Review the proposal !high');
  });
});
