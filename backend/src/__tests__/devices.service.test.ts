import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ db: { device: { upsert: vi.fn(), deleteMany: vi.fn() } } }));
vi.mock('@prisma/client', () => ({ PrismaClient: vi.fn(() => h.db) }));
vi.mock('../../libs/s3.js', () => ({ s3Client: {} }));

import { registerDevice, removeDevice } from '../api/users/user.service.js';

beforeEach(() => vi.clearAllMocks());

describe('device tokens', () => {
  it('moves a known token to the user who is signed in now', async () => {
    await registerDevice('second-user', 'token', 'ios');
    expect(h.db.device.upsert).toHaveBeenCalledWith({
      where: { token: 'token' },
      update: { userId: 'second-user', platform: 'ios' },
      create: { userId: 'second-user', token: 'token', platform: 'ios' },
    });
  });

  it("only removes the caller's own token", async () => {
    await removeDevice('user', 'token');
    expect(h.db.device.deleteMany).toHaveBeenCalledWith({ where: { token: 'token', userId: 'user' } });
  });
});
