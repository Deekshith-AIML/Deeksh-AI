/**
 * client/src/__tests__/byok.test.tsx
 * ----------------------------------
 * BYOK (Bring Your Own Key) client behavior:
 *   - lib/byok localStorage helpers (get/set/clear round-trip)
 *   - ApiKeySettings trigger badge: "Local / Default" vs
 *     "Gemini: Connected (BYOK)" from stored state
 *   - Password-masked input with show/hide eye toggle
 *   - Verify & Save: success stores the key locally; failure shows the
 *     backend error and stores nothing
 *   - Clear removes the stored key and flips the badge back
 *
 * `@/lib/api` is mocked (no network); the real localStorage helpers and
 * component render under jsdom.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));

vi.mock('@/lib/api', () => ({ default: { post: postMock } }));

import ApiKeySettings from '@/components/ApiKeySettings';
import {
  GEMINI_API_KEY_STORAGE_KEY,
  getStoredGeminiApiKey,
  setStoredGeminiApiKey,
  clearStoredGeminiApiKey,
} from '@/lib/byok';

const KEY = 'AIzaClientTestKey1234567890';

beforeEach(() => {
  window.localStorage.clear();
  postMock.mockReset();
});

describe('lib/byok storage helpers', () => {
  it('round-trips set → get → clear under deeksh_gemini_api_key', () => {
    expect(getStoredGeminiApiKey()).toBeNull();

    setStoredGeminiApiKey(`  ${KEY}  `);
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBe(KEY);
    expect(getStoredGeminiApiKey()).toBe(KEY);

    clearStoredGeminiApiKey();
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBeNull();
    expect(getStoredGeminiApiKey()).toBeNull();
  });
});

describe('ApiKeySettings', () => {
  function openPanel() {
    fireEvent.click(screen.getByRole('button', { name: /API Key settings/i }));
    return screen.getByLabelText(/Your Gemini API key/i);
  }

  it('shows "Local / Default" when no key is stored', () => {
    render(<ApiKeySettings />);
    expect(screen.getByRole('button', { name: /API Key settings/i })).toHaveTextContent(
      'Local / Default',
    );
  });

  it('shows "Gemini: Connected (BYOK)" when a key is stored', () => {
    setStoredGeminiApiKey(KEY);
    render(<ApiKeySettings />);
    expect(screen.getByRole('button', { name: /API Key settings/i })).toHaveTextContent(
      'Gemini: Connected (BYOK)',
    );
  });

  it('popover has masked input, eye toggle, AI Studio link and tip', () => {
    render(<ApiKeySettings />);
    const input = openPanel() as HTMLInputElement;

    expect(input.type).toBe('password');
    fireEvent.click(screen.getByRole('button', { name: /Show API key/i }));
    expect(input.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: /Hide API key/i }));
    expect(input.type).toBe('password');

    const link = screen.getByRole('link', { name: /aistudio\.google\.com\/apikey/i });
    expect(link).toHaveAttribute('href', 'https://aistudio.google.com/apikey');
    expect(screen.getByText(/Free tier available/i)).toBeInTheDocument();
  });

  it('Verify & Save stores the key locally on backend-validated success', async () => {
    postMock.mockResolvedValue({ data: { valid: true, model: 'gemini-test' } });
    render(<ApiKeySettings />);
    const input = openPanel();

    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Save/i }));

    expect(await screen.findByText(/Connected — gemini-test key verified/i)).toBeInTheDocument();
    expect(postMock).toHaveBeenCalledWith('/settings/verify-gemini-key', { apiKey: KEY });
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBe(KEY);
    expect(screen.getByRole('button', { name: /API Key settings/i })).toHaveTextContent(
      'Gemini: Connected (BYOK)',
    );
  });

  it('Verify & Save shows the backend error and stores nothing on failure', async () => {
    postMock.mockRejectedValue(new Error('Invalid API key. Check the key and try again.'));
    render(<ApiKeySettings />);
    const input = openPanel();

    fireEvent.change(input, { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: /Verify & Save/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid API key/i);
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBeNull();
    expect(screen.getByRole('button', { name: /API Key settings/i })).toHaveTextContent(
      'Local / Default',
    );
  });

  it('Clear removes the stored key and flips the badge back', async () => {
    setStoredGeminiApiKey(KEY);
    render(<ApiKeySettings />);
    openPanel();

    fireEvent.click(screen.getByRole('button', { name: /^Clear$/i }));

    expect(await screen.findByText(/cleared from this device/i)).toBeInTheDocument();
    expect(window.localStorage.getItem(GEMINI_API_KEY_STORAGE_KEY)).toBeNull();
    expect(screen.getByRole('button', { name: /API Key settings/i })).toHaveTextContent(
      'Local / Default',
    );
  });
});
