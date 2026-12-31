import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
  log: { error: vi.fn(), warn: vi.fn() },
  sendMail: vi.fn().mockResolvedValue({}),
  createTransport: vi.fn(),
}));
vi.mock('../../libs/logger.js', () => ({ createLogger: () => h.log }));
vi.mock('nodemailer', () => ({ default: { createTransport: h.createTransport } }));

const FULL = {
  EMAIL_SMTP_HOST: 'smtp.example.com',
  EMAIL_SMTP_USER: 'user',
  EMAIL_SMTP_PASS: 'pass',
  EMAIL_FROM: 'Focal <noreply@example.com>',
};
const savedEnv = { ...process.env };

const load = (env: Record<string, string>) => {
  for (const key of Object.keys(process.env)) if (key.startsWith('EMAIL_')) delete process.env[key];
  Object.assign(process.env, env);
  return import('../../libs/email.js');
};

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  h.createTransport.mockReturnValue({ sendMail: h.sendMail });
});
afterEach(() => { process.env = { ...savedEnv }; });

describe('email config', () => {
  it('logs an error naming the missing settings in production, without throwing', async () => {
    const { checkEmailConfig } = await load({ NODE_ENV: 'production', EMAIL_SMTP_HOST: 'smtp.example.com' });
    checkEmailConfig();
    expect(h.log.error).toHaveBeenCalledWith(
      { missing: ['EMAIL_SMTP_USER', 'EMAIL_SMTP_PASS', 'EMAIL_FROM'] },
      expect.any(String),
    );
  });

  it('only warns outside production, and is silent when configured', async () => {
    const { checkEmailConfig } = await load({});
    checkEmailConfig();
    expect(h.log.error).not.toHaveBeenCalled();
    expect(h.log.warn).toHaveBeenCalledTimes(1);

    Object.assign(process.env, FULL, { NODE_ENV: 'production' });
    checkEmailConfig();
    expect(h.log.error).not.toHaveBeenCalled();
    expect(h.log.warn).toHaveBeenCalledTimes(1);
  });

  it('refuses to send without a host instead of falling back to a default server', async () => {
    const { sendPasswordResetEmail } = await load({});
    await expect(sendPasswordResetEmail('a@example.com', '123456')).rejects.toMatchObject({ code: 'EMAIL_NOT_CONFIGURED' });
    expect(h.createTransport).not.toHaveBeenCalled();
  });

  it('sends through the configured server', async () => {
    const { sendPasswordResetEmail } = await load({ ...FULL, EMAIL_SMTP_PORT: '465', EMAIL_SMTP_SECURE: 'true' });
    await sendPasswordResetEmail('a@example.com', '123456');
    expect(h.createTransport).toHaveBeenCalledWith({
      host: 'smtp.example.com', port: 465, secure: true, auth: { user: 'user', pass: 'pass' },
    });
    expect(h.sendMail).toHaveBeenCalledWith(expect.objectContaining({ from: FULL.EMAIL_FROM, to: 'a@example.com' }));
  });
});
