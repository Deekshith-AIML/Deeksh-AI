/**
 * tests/email-send.test.ts
 * ------------------------
 * Safe outbound email dispatch (POST /api/email/send):
 *   - requires authentication (401 without a bearer token)
 *   - validates the payload (400: bad recipient / missing subject / body)
 *   - dispatches via the mock provider in the test env (200, provider mock)
 *   - with EMAIL_PROVIDER=gmail + credentials, dispatches via nodemailer
 *     Gmail SMTP (smtp.gmail.com:465, secure) — transport mocked, no network
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

const { sendMailMock, createTransportMock } = vi.hoisted(() => ({
  sendMailMock: vi.fn(),
  createTransportMock: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: { createTransport: createTransportMock },
}));

vi.mock('../src/services/supabase.service.js', async () => {
  const { fakeCreateUserScopedClient } = await import('./helpers/fakeSupabase.js');
  return {
    createUserScopedClient: fakeCreateUserScopedClient,
    createAdminClient: () => {
      throw new Error('admin client unavailable in tests');
    },
  };
});

import app from '../src/app.js';
import { registerUser, resetFakeSupabase } from './helpers/fakeSupabase.js';
import { setEmailProvider } from '../src/services/email/index.js';

const TOKEN = 'headerE.payloadE.signatureE';
const USER = '11111111-1111-4111-8111-111111111111';
const auth = () => ({ Authorization: `Bearer ${TOKEN}` });

const VALID = { to: 'alex@example.com', subject: 'Hello', body: 'Hi there.' };

describe('POST /api/email/send', () => {
  beforeEach(() => {
    resetFakeSupabase();
    registerUser(TOKEN, USER, 'sender@example.com');
    sendMailMock.mockReset();
    createTransportMock.mockReset();
    sendMailMock.mockResolvedValue({ messageId: 'gmail-msg-1' });
    createTransportMock.mockReturnValue({ sendMail: sendMailMock });
    // The shared provider factory caches process-wide — clear per test.
    setEmailProvider(null);
  });

  afterEach(() => {
    setEmailProvider(null);
    vi.unstubAllEnvs();
  });

  it('rejects unauthenticated requests (401)', async () => {
    const res = await request(app).post('/api/email/send').send(VALID);
    expect(res.status).toBe(401);
  });

  it('rejects an invalid recipient (400)', async () => {
    const res = await request(app)
      .post('/api/email/send')
      .set(auth())
      .send({ ...VALID, to: 'not-an-email' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/invalid email payload/i);
  });

  it('rejects a missing subject (400)', async () => {
    const res = await request(app)
      .post('/api/email/send')
      .set(auth())
      .send({ to: 'alex@example.com', body: 'Hi' });

    expect(res.status).toBe(400);
  });

  it('dispatches via the mock provider in the test env (200)', async () => {
    const res = await request(app).post('/api/email/send').set(auth()).send(VALID);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.provider).toBe('mock');
    expect(createTransportMock).not.toHaveBeenCalled();
  });

  it('dispatches via Gmail SMTP when EMAIL_PROVIDER=gmail with credentials', async () => {
    vi.stubEnv('EMAIL_PROVIDER', 'gmail');
    vi.stubEnv('GMAIL_USER', 'me@gmail.com');
    vi.stubEnv('GMAIL_APP_PASSWORD', 'app-password-xyz');

    const res = await request(app).post('/api/email/send').set(auth()).send(VALID);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, provider: 'gmail', messageId: 'gmail-msg-1' });

    expect(createTransportMock).toHaveBeenCalledTimes(1);
    const transportOpts = createTransportMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(transportOpts).toMatchObject({ host: 'smtp.gmail.com', port: 465, secure: true });
    expect(transportOpts.auth).toMatchObject({ user: 'me@gmail.com' });

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    const mail = sendMailMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(mail).toMatchObject({
      from: 'me@gmail.com',
      to: 'alex@example.com',
      subject: 'Hello',
      text: 'Hi there.',
    });
  });
});
