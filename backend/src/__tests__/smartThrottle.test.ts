import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('firebase-admin', () => ({ default: { apps: [{}] } }));
vi.mock('@prisma/client', () => ({ Prisma: {}, PrismaClient: vi.fn(() => ({})) }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { add: vi.fn(), getJob: vi.fn() } }));
vi.mock('../../libs/redis.js', () => ({
  redis: { get: vi.fn(), set: vi.fn(), del: vi.fn(), expire: vi.fn(), eval: vi.fn() },
}));

import { redis } from '../../libs/redis.js';
import { photoQueue } from '../../libs/queue.js';
import { smartThrottleNewPhoto, takeBufferedUploads } from '../api/notifications/notifications.service.js';

const r = redis as any;
const q = photoQueue as any;
const jobNames = () => q.add.mock.calls.map((c: any[]) => c[0]);

beforeEach(() => {
  vi.resetAllMocks();
  q.add.mockResolvedValue({ id: 'job-1' });
  r.del.mockResolvedValue(1);
});

describe('smartThrottleNewPhoto', () => {
  it('opens the window atomically and sends one immediate notification for simultaneous uploads', async () => {
    let held = false;
    r.set.mockImplementation(async (key: string, ...args: any[]) => {
      if (!key.startsWith('photo:lock:')) return 'OK';
      expect(args).toContain('NX');
      expect(args).toContain('EX');
      if (held) return null;
      held = true;
      return 'OK';
    });

    await Promise.all([
      smartThrottleNewPhoto('g', 'alice', 'Alice', 'Trip', 'p1'),
      smartThrottleNewPhoto('g', 'bob', 'Bob', 'Trip', 'p2'),
    ]);

    expect(jobNames().filter((n: string) => n === 'process-new-photo')).toHaveLength(1);
    expect(q.add.mock.calls[0][1].photo.uploaderId).toBe('alice');
    // The other upload is buffered under its uploader rather than dropped.
    expect(r.eval).toHaveBeenCalledOnce();
    expect(r.eval.mock.calls[0]).toContain('bob');
  });

  it('replaces the pending trailing check when buffering', async () => {
    r.set.mockImplementation(async (key: string) => (key.startsWith('photo:lock:') ? null : 'OK'));
    r.get.mockResolvedValue('old-job');
    const remove = vi.fn().mockResolvedValue(undefined);
    q.getJob.mockResolvedValue({ remove });

    await smartThrottleNewPhoto('g', 'bob', 'Bob');

    expect(remove).toHaveBeenCalledOnce();
    expect(jobNames()).toEqual(['check-buffer']);
    expect(r.set).toHaveBeenCalledWith('photo:buffer:job:g', 'job-1', 'EX', 3600);
  });

  it('releases the window if the immediate notification cannot be queued', async () => {
    r.set.mockResolvedValue('OK');
    q.add.mockRejectedValue(new Error('queue down'));

    await expect(smartThrottleNewPhoto('g', 'alice', 'Alice')).rejects.toThrow('queue down');
    expect(r.del).toHaveBeenCalledWith('photo:lock:g');
  });
});

describe('takeBufferedUploads', () => {
  it('parses per-uploader counts', async () => {
    r.eval.mockResolvedValue(['alice', '3', 'bob', '1']);
    expect(await takeBufferedUploads('g', '7')).toEqual(new Map([['alice', 3], ['bob', 1]]));
  });

  it('returns an empty map when nothing is buffered', async () => {
    r.eval.mockResolvedValue([]);
    expect((await takeBufferedUploads('g', '7')).size).toBe(0);
  });
});
