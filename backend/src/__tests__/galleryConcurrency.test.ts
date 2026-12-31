import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ order: [] as string[], db: {} as any }));

vi.mock('@prisma/client', () => {
  const op = (name: string, result: unknown) => vi.fn(async () => { h.order.push(name); return result; });
  Object.assign(h.db, {
    gallery: {
      create: op('gallery.create', { id: 'g1', iconUrl: null }),
      update: op('gallery.update', {}),
      findUnique: vi.fn(async () => ({ id: 'g1', iconUrl: null })),
    },
    membership: { create: op('membership.create', {}), findUnique: op('membership.findUnique', null) },
    community: { update: op('community.update', {}) },
    $queryRaw: op('lock', []),
    $transaction: vi.fn((fn: any) => fn(h.db)),
  });
  return { PrismaClient: vi.fn(() => h.db) };
});
vi.mock('../../libs/socket.manager.js', () => ({ broadcastGalleryUpdated: vi.fn() }));

import { createGallery, joinGalleryByLink } from '../api/galleries/galleries.service.js';

beforeEach(() => { h.order.length = 0; });

describe('lock order', () => {
  it('updates the community before creating a gallery in it', async () => {
    await createGallery('u1', { name: 'Trip', type: 'GROUP', communityId: 'c1' });
    expect(h.order).toEqual(['community.update', 'gallery.create', 'membership.create']);
  });

  it('locks the gallery before joining it by link', async () => {
    await joinGalleryByLink('u1', 'link');
    expect(h.order).toEqual(['lock', 'membership.findUnique', 'membership.create', 'gallery.update']);
  });
});
