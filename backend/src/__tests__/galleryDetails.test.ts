import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { serve } from './testServer.js';

const h = vi.hoisted(() => ({ sign: vi.fn() }));

vi.mock('@prisma/client', async (original) => {
  const instance: any = {
    gallery: { create: vi.fn(), update: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn() },
    community: { findUnique: vi.fn() },
    membership: { create: vi.fn() },
  };
  instance.$transaction = vi.fn((fn: any) => fn(instance));
  return { ...(await original<object>()), PrismaClient: vi.fn(() => instance) };
});
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: h.sign }));
vi.mock('../../libs/s3.js', () => ({ s3Client: {} }));
vi.mock('../../libs/queue.js', () => ({ photoQueue: { addBulk: vi.fn() } }));
vi.mock('../../libs/redis.js', () => ({ redis: {}, redisConnection: {} }));
vi.mock('../../libs/socket.manager.js', () => ({ broadcastGalleryUpdated: vi.fn() }));

import { PrismaClient } from '@prisma/client';
import * as galleries from '../api/galleries/galleries.controller.js';
import * as groups from '../api/groups/groups.controller.js';

const db = new PrismaClient() as any;
const app = express();
const server = serve(app);
app.use(express.json());
app.use((req: any, _res, next) => { req.user = { id: req.headers['x-user'] ?? 'owner' }; next(); });
app.post('/galleries', galleries.createGallery);
app.put('/galleries/:galleryId', galleries.updateGallery);
app.post('/galleries/:galleryId/icon', galleries.requestIconUpload);
app.post('/groups/:groupId/icon', groups.requestIconUpload);

beforeEach(() => {
  vi.clearAllMocks();
  h.sign.mockResolvedValue('https://signed');
  db.gallery.create.mockResolvedValue({ id: 'g' });
  db.gallery.update.mockResolvedValue({ id: 'g', ownerId: 'owner' });
  db.gallery.findFirst.mockResolvedValue({ id: 'g', ownerId: 'owner', memberships: [], _count: { memberships: 1 } });
  db.gallery.findUnique.mockResolvedValue({ ownerId: 'owner' });
  db.community.findUnique.mockResolvedValue({ ownerId: 'owner' });
});

describe('gallery description', () => {
  it('is saved on creation', async () => {
    const res = await request(server).post('/galleries').send({ name: 'Trip', type: 'GROUP', description: '  Our summer  ' });
    expect(res.status).toBe(201);
    expect(db.gallery.create.mock.calls[0][0].data.description).toBe('Our summer');
  });

  it('can be changed, cleared and left alone', async () => {
    await request(server).put('/galleries/g').send({ description: 'New' });
    await request(server).put('/galleries/g').send({ description: null });
    await request(server).put('/galleries/g').send({ name: 'Trip' });
    const saved = db.gallery.update.mock.calls.map((c: any) => c[0].data);
    expect(saved[0].description).toBe('New');
    expect(saved[1].description).toBeNull();
    expect(saved[2]).not.toHaveProperty('description');
  });

  it('is limited to 500 characters', async () => {
    const res = await request(server).put('/galleries/g').send({ description: 'x'.repeat(501) });
    expect(res.status).toBe(400);
  });
});

describe.each(['/galleries/g/icon', '/groups/g/icon'])('POST %s', (path) => {
  it.each([['image/png', '.png'], ['image/jpeg', '.jpg']])('signs %s uploads for that type', async (contentType, extension) => {
    const res = await request(server).post(path).send({ contentType });
    expect(res.status).toBe(200);
    expect(res.body.finalUrl.endsWith(extension)).toBe(true);
    expect(h.sign.mock.calls[0]![1].input.ContentType).toBe(contentType);
    // Nothing has been uploaded yet, so the current icon must stay.
    expect(db.gallery.update).not.toHaveBeenCalled();
  });

  it('refuses other file types and people who are not the owner', async () => {
    expect((await request(server).post(path).send({ contentType: 'text/html' })).status).toBe(400);
    expect((await request(server).post(path).set('x-user', 'other').send({})).status).toBe(403);
    expect(h.sign).not.toHaveBeenCalled();
  });
});
