import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@sentry/node', () => ({ captureException: vi.fn() }));

const captured = vi.hoisted(() => ({ processJob: null as any }));
const processJob = (job: any): Promise<void> => captured.processJob(job);
vi.mock('bullmq', () => ({
  Worker: vi.fn((_name: string, fn: any) => {
    captured.processJob = fn;
    return { on: vi.fn() };
  }),
}));

vi.mock('@prisma/client', () => {
  const instance = { membership: { findMany: vi.fn() }, device: { deleteMany: vi.fn() }, userBlock: { findMany: vi.fn() } };
  return { PrismaClient: vi.fn(() => instance) };
});

vi.mock('../../libs/redis.js', () => ({ redis: { hkeys: vi.fn() }, redisConnection: {} }));

vi.mock('../api/notifications/notifications.service.js', () => ({
  sendPushNotifications: vi.fn(),
  createNotificationRecord: vi.fn(),
  takeBufferedUploads: vi.fn(),
}));

import { PrismaClient } from '@prisma/client';
import { redis } from '../../libs/redis.js';
import {
  sendPushNotifications,
  createNotificationRecord,
  takeBufferedUploads,
} from '../api/notifications/notifications.service.js';
import '../workers/photo.worker.js';

const db = new PrismaClient() as any;
const push = vi.mocked(sendPushNotifications);
const record = vi.mocked(createNotificationRecord);
const MEMBERS = ['alice', 'bob', 'carol', 'dave'];

beforeEach(() => {
  vi.clearAllMocks();
  (redis as any).hkeys.mockResolvedValue([]);
  push.mockResolvedValue([]);
  record.mockResolvedValue({} as any);
  db.userBlock.findMany.mockResolvedValue([]);
  db.membership.findMany.mockImplementation(async ({ where }: any) =>
    MEMBERS.filter(id => !where.userId.notIn.includes(id)).map(id => ({
      id: `m-${id}`,
      userId: id,
      user: { devices: [{ token: `t-${id}` }] },
    })),
  );
});

const pushedTo = () => push.mock.calls.flatMap(c => c[0]);
const bodyFor = (id: string) => push.mock.calls.find(c => c[0].includes(`t-${id}`))?.[2];

describe('process-new-photo', () => {
  const job = (photo: any) => ({ id: '1', name: 'process-new-photo', data: { galleryId: 'g', photo } });

  it('notifies everyone but the uploader, with the uploader as actor', async () => {
    await processJob(job({ id: 'p', uploaderId: 'alice', uploaderName: 'Alice', galleryName: 'Trip' }));

    expect(pushedTo()).toEqual(['t-bob', 't-carol', 't-dave']);
    expect(record.mock.calls.map(c => [c[0], c[1]])).toEqual([
      ['bob', 'alice'], ['carol', 'alice'], ['dave', 'alice'],
    ]);
  });

  it('still processes a job queued before uploaderId was in the payload', async () => {
    await processJob(job({ id: 'p', uploaderName: 'Alice', galleryName: 'Trip' }));

    expect(pushedTo()).toHaveLength(4);
    expect(record.mock.calls[0]!.slice(0, 2)).toEqual(['alice', 'alice']);
  });
});

describe('check-buffer', () => {
  const job = { id: '7', name: 'check-buffer', data: { galleryId: 'g', galleryName: 'Trip' } };

  it("leaves each recipient's own uploads out of their count", async () => {
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map([['alice', 3], ['bob', 1]]));

    await processJob(job);

    expect(takeBufferedUploads).toHaveBeenCalledWith('g', '7');
    expect(bodyFor('alice')).toBe('1 new photo was added to Trip');
    expect(bodyFor('bob')).toBe('3 new photos were added to Trip');
    expect(bodyFor('carol')).toBe('4 new photos were added to Trip');
    expect(record.mock.calls.find(c => c[0] === 'alice')![3]).toMatchObject({ previewText: '1 new photo' });
  });

  it('sends nothing to someone who made every buffered upload', async () => {
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map([['alice', 5]]));

    await processJob(job);

    expect(pushedTo()).toEqual(['t-bob', 't-carol', 't-dave']);
    expect(record.mock.calls.map(c => c[0])).not.toContain('alice');
  });

  it('skips people viewing the gallery', async () => {
    (redis as any).hkeys.mockResolvedValue(['carol']);
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map([['alice', 1]]));

    await processJob(job);

    expect(pushedTo()).toEqual(['t-bob', 't-dave']);
  });

  it('does nothing when the buffer is empty', async () => {
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map());

    await processJob(job);

    expect(db.membership.findMany).not.toHaveBeenCalled();
  });
});

describe('blocked users', () => {
  // bob blocked alice; alice blocked carol
  beforeEach(() => {
    db.userBlock.findMany.mockResolvedValue([
      { blockerId: 'bob', blockedId: 'alice' },
      { blockerId: 'alice', blockedId: 'carol' },
    ]);
  });

  it('does not tell either side about a new photo', async () => {
    await processJob({ id: '1', name: 'process-new-photo', data: { galleryId: 'g', photo: { id: 'p', uploaderId: 'alice', uploaderName: 'Alice' } } });
    expect(pushedTo()).toEqual(['t-dave']);
    expect(record.mock.calls.map(c => c[0])).toEqual(['dave']);
  });

  it('leaves blocked uploaders out of the buffered count', async () => {
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map([['alice', 3], ['dave', 2]]));
    await processJob({ id: '1', name: 'check-buffer', data: { galleryId: 'g', galleryName: 'Trip' } });
    expect(bodyFor('alice')).toContain('2 new photos');
    expect(bodyFor('bob')).toContain('2 new photos');
    expect(bodyFor('carol')).toContain('2 new photos');
    expect(bodyFor('dave')).toContain('3 new photos');
  });

  it('sends nothing when only blocked people uploaded', async () => {
    vi.mocked(takeBufferedUploads).mockResolvedValue(new Map([['alice', 3]]));
    await processJob({ id: '1', name: 'check-buffer', data: { galleryId: 'g', galleryName: 'Trip' } });
    expect(pushedTo()).toEqual(['t-dave']);
  });
});
