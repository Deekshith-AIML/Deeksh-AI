/**
 * client/src/__tests__/EmailDraftCard.test.tsx
 * --------------------------------------------
 * Draft-first email confirmation tests:
 *   - a CONFIRM_EMAIL action renders editable To/Subject/Body fields
 *   - editing then pressing Send POSTs the EDITED values to
 *     /api/email/send and shows sent feedback
 *   - a failed send shows the server error and keeps the card
 *   - Cancel dismisses the card without any POST
 *
 * Rendered through ChatBubble (the real integration point); `@/lib/api`
 * is mocked.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { apiMock } = vi.hoisted(() => ({
  apiMock: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ default: apiMock }));

import ChatBubble from '@/components/chat/ChatBubble';
import type { ChatMessage } from '@/types';

const DRAFT_MESSAGE: ChatMessage = {
  id: 'm1',
  role: 'assistant',
  content: 'Draft ready — review it below and press Send when you\'re ready.',
  client_actions: [
    {
      type: 'CONFIRM_EMAIL',
      to: 'alex@example.com',
      subject: 'Friday deadline',
      body: 'Hi Alex, checking in on Friday.',
    },
  ],
};

beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.post.mockReset();
  apiMock.put.mockReset();
  apiMock.delete.mockReset();
});

describe('EmailDraftCard (in ChatBubble)', () => {
  it('renders the draft fields pre-filled from the action', () => {
    render(<ChatBubble message={DRAFT_MESSAGE} />);

    expect(screen.getByLabelText('Recipient email')).toHaveValue('alex@example.com');
    expect(screen.getByLabelText('Subject')).toHaveValue('Friday deadline');
    expect(screen.getByLabelText('Email body')).toHaveValue('Hi Alex, checking in on Friday.');
    expect(screen.getByRole('button', { name: /Send Email/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cancel/ })).toBeInTheDocument();
  });

  it('sends the EDITED values via POST /api/email/send and shows sent feedback', async () => {
    apiMock.post.mockResolvedValue({ data: { success: true, provider: 'mock' } });

    render(<ChatBubble message={DRAFT_MESSAGE} />);

    fireEvent.change(screen.getByLabelText('Subject'), {
      target: { value: 'Friday deadline — updated' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send Email/ }));

    await waitFor(() =>
      expect(apiMock.post).toHaveBeenCalledWith('/email/send', {
        to: 'alex@example.com',
        subject: 'Friday deadline — updated',
        body: 'Hi Alex, checking in on Friday.',
      }),
    );
    expect(await screen.findByText(/Email sent/)).toBeInTheDocument();
  });

  it('shows the server error and keeps the card when sending fails', async () => {
    apiMock.post.mockRejectedValue(new Error('SMTP rejected the message'));

    render(<ChatBubble message={DRAFT_MESSAGE} />);
    fireEvent.click(screen.getByRole('button', { name: /Send Email/ }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('SMTP rejected the message');
    // Card still present for correction + retry.
    expect(screen.getByRole('button', { name: /Send Email/ })).toBeInTheDocument();
  });

  it('Cancel dismisses the card without sending', () => {
    render(<ChatBubble message={DRAFT_MESSAGE} />);

    fireEvent.click(screen.getByRole('button', { name: /Cancel/ }));

    expect(screen.queryByLabelText('Recipient email')).not.toBeInTheDocument();
    expect(apiMock.post).not.toHaveBeenCalled();
  });
});
