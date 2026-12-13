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

import ChatContainer from '@/components/chat/ChatContainer';
import { useChatStore } from '@/store/useChatStore';
import type { ChatMessage, DocumentSource } from '@/types';

function setMessages(messages: ChatMessage[]): void {
  useChatStore.setState({ messages, isLoading: false, error: null });
}

describe('ChatContainer — message list', () => {
  beforeEach(() => {
    setMessages([]);
  });

  it('shows the empty-state invite when there are no messages', () => {
    render(<ChatContainer />);

    expect(screen.getByText('Start a conversation')).toBeInTheDocument();
    expect(screen.getByText(/Remind me to buy groceries/)).toBeInTheDocument();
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

describe('ChatContainer — Export Chat (Markdown download)', () => {
  it('downloads the thread as deeksh-chat-YYYY-MM-DD.md with turns + sources', async () => {
    setMessages([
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
    ]);
    useChatStore.setState({ threads: [], threadId: null });

    let capturedBlob: Blob | null = null;
    let capturedName = '';
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:fake-chat-export';
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        capturedName = this.download;
      });

    try {
      render(<ChatContainer />);
      fireEvent.click(screen.getByRole('button', { name: /Export Chat/ }));

      expect(capturedName).toMatch(/^deeksh-chat-\d{4}-\d{2}-\d{2}\.md$/);
      expect(capturedBlob).not.toBeNull();
      const text = await (capturedBlob as unknown as Blob).text();
      expect(text).toContain('# DEEKSH AI Chat');
      expect(text).toContain('## You');
      expect(text).toContain('What is the launch code?');
      expect(text).toContain('## DEEKSH AI');
      expect(text).toContain('The code is 77429 [S1].');
      expect(text).toContain('[S1](/documents/doc-1?page=2');
    } finally {
      URL.createObjectURL = originalCreate;
      URL.revokeObjectURL = originalRevoke;
      anchorClick.mockRestore();
    }
  });

  it('disables Export Chat when there are no messages', () => {
    setMessages([]);

    render(<ChatContainer />);

    expect(screen.getByRole('button', { name: /Export Chat/ })).toBeDisabled();
  });
});

describe('ChatContainer — DEEKSH AI welcome hero', () => {
  beforeEach(() => {
    useChatStore.setState({ composerText: '' });
  });

  it('shows the hero with starter prompt cards on an empty thread', () => {
    setMessages([]);

    render(<ChatContainer />);

    expect(screen.getByText(/Good (morning|afternoon|evening)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add a high-priority task/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Search the web with citations/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Play lo-fi focus music/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Query my saved notes/ })).toBeInTheDocument();
  });

  it('starter card click pre-fills the composer', () => {
    setMessages([]);

    render(<ChatContainer />);
    fireEvent.click(screen.getByRole('button', { name: /Add a high-priority task/ }));

    expect(useChatStore.getState().composerText).toBe('/todo Review the proposal !high');
  });
});
