import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => {
  class KnownError extends Error {
    code: string;
    constructor(code: string) { super(code); this.code = code; }
  }
  return {
    KnownError,
    db: {
      user: { findUnique: vi.fn() },
      photo: { findFirst: vi.fn(), findUnique: vi.fn() },
      gallery: { findUnique: vi.fn() },
      report: { findUnique: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    } as any,
    isGalleryMember: vi.fn(),
    deletePhoto: vi.fn(),
    log: { warn: vi.fn(), error: vi.fn() },
    eval: vi.fn(),
  };
});

vi.mock('@prisma/client', () => ({
  PrismaClient: vi.fn(() => h.db),
  Prisma: { PrismaClientKnownRequestError: h.KnownError },
}));
vi.mock('../../libs/logger.js', () => ({ createLogger: () => h.log }));
vi.mock('../../libs/redis.js', () => ({ redis: { eval: h.eval } }));
vi.mock('../api/galleries/permission.service.js', () => ({ isGalleryMember: h.isGalleryMember }));
vi.mock('../api/galleries/photos/photos.service.js', () => ({ deletePhoto: h.deletePhoto }));

import { createReport } from '../api/reports/reports.controller.js';
import { removeReportedPhoto, setReportStatus } from '../api/reports/reports.service.js';
import { reportRateLimit } from '../middleware/reportRateLimit.middleware.js';

const TARGET = '22222222-2222-4222-8222-222222222222';
const makeRes = () => ({
  headers: {} as any,
  setHeader(name: string, value: string) { this.headers[name] = value; },
  status(code: number) { this.statusCode = code; return this; },
  json(data: any) { this.body = data; return this; },
}) as any;
const report = async (body: any) => {
  const res = makeRes();
  await createReport({ user: { id: 'me' }, body: { targetType: 'PHOTO', targetId: TARGET, reason: 'SPAM', ...body } } as any, res);
  return res;
};

beforeEach(() => {
  vi.resetAllMocks();
  h.isGalleryMember.mockResolvedValue(true);
  h.db.photo.findFirst.mockResolvedValue({ uploaderId: 'them', galleryId: 'g' });
  h.db.gallery.findUnique.mockResolvedValue({ ownerId: 'them' });
  h.db.user.findUnique.mockResolvedValue({ id: TARGET });
  h.db.report.findUnique.mockResolvedValue(null);
  h.db.report.create.mockResolvedValue({ id: 'r1' });
});

describe('POST /reports', () => {
  it.each([
    ['PHOTO', { reportedUserId: 'them', galleryId: 'g' }],
    ['GALLERY', { reportedUserId: 'them', galleryId: TARGET }],
    ['USER', { reportedUserId: TARGET, galleryId: null }],
  ])('records who and where for a %s', async (targetType, expected) => {
    expect((await report({ targetType })).statusCode).toBe(201);
    expect(h.db.report.create.mock.calls[0][0].data).toMatchObject({
      reporterId: 'me', targetType, targetId: TARGET, openKey: `me:${targetType}:${TARGET}`, ...expected,
    });
  });

  it('warns with ids, never the free text', async () => {
    await report({ details: 'private words' });
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(h.log.warn.mock.calls[0]![0]).toMatchObject({ reportId: 'r1', targetId: TARGET });
    expect(JSON.stringify(h.log.warn.mock.calls)).not.toContain('private words');
  });

  it.each(['PHOTO', 'GALLERY'])('hides a %s the reporter has no access to', async (targetType) => {
    h.isGalleryMember.mockResolvedValue(false);
    expect((await report({ targetType })).statusCode).toBe(404);
    expect(h.db.report.create).not.toHaveBeenCalled();
  });

  it('rejects reports on your own content', async () => {
    h.db.photo.findFirst.mockResolvedValue({ uploaderId: 'me', galleryId: 'g' });
    expect((await report({})).statusCode).toBe(400);
  });

  it.each([
    [{ details: 'x'.repeat(1001) }],
    [{ reason: 'BORED' }],
    [{ targetType: 'COMMENT' }],
    [{ targetId: 'nope' }],
  ])('rejects invalid input %#', async (body) => {
    expect((await report(body)).statusCode).toBe(400);
  });

  it('returns the open report instead of creating another', async () => {
    h.db.report.findUnique.mockResolvedValue({ id: 'old' });
    const res = await report({});
    expect([res.statusCode, res.body.id]).toEqual([200, 'old']);
    expect(h.db.report.create).not.toHaveBeenCalled();
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it('returns the winner when two identical reports race', async () => {
    h.db.report.create.mockRejectedValue(new h.KnownError('P2002'));
    h.db.report.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'winner' });
    const res = await report({});
    expect([res.statusCode, res.body.id]).toEqual([200, 'winner']);
  });
});

describe('report rate limit', () => {
  const run = async () => {
    const res = makeRes();
    const next = vi.fn();
    await reportRateLimit({ user: { id: 'me' } } as any, res, next);
    return { res, next };
  };

  it('allows 20 per hour, per user', async () => {
    h.eval.mockResolvedValueOnce([20, 100]).mockResolvedValueOnce([21, 100]);
    expect((await run()).next).toHaveBeenCalledOnce();
    const { res, next } = await run();
    expect(next).not.toHaveBeenCalled();
    expect([res.statusCode, res.headers['Retry-After']]).toEqual([429, '100']);
    expect(h.eval.mock.calls[0]![2]).toBe('report:ratelimit:me');
  });

  it('lets reports through when Redis is down', async () => {
    h.eval.mockRejectedValue(new Error('down'));
    expect((await run()).next).toHaveBeenCalledOnce();
  });
});

describe('operator actions', () => {
  const photoReport = { id: 'r1', targetType: 'PHOTO', targetId: 'p1' };
  const livePhoto = { galleryId: 'g', deletedAt: null, gallery: { ownerId: 'owner' } };

  it('closing a report frees the target to be reported again', async () => {
    h.db.report.updateMany.mockResolvedValue({ count: 1 });
    expect(await setReportStatus('r1', 'DISMISSED')).toBe(true);
    expect(h.db.report.updateMany).toHaveBeenCalledWith({ where: { id: 'r1' }, data: { status: 'DISMISSED', openKey: null } });
  });

  it('removes the photo as its gallery owner and closes every open report on it', async () => {
    h.db.report.findUnique.mockResolvedValue(photoReport);
    h.db.photo.findUnique.mockResolvedValue(livePhoto);
    h.deletePhoto.mockResolvedValue(true);
    expect(await removeReportedPhoto('r1')).toEqual({ deleted: true });
    expect(h.deletePhoto).toHaveBeenCalledWith('owner', 'g', 'p1');
    expect(h.db.report.updateMany.mock.calls[0][0]).toMatchObject({
      where: { targetType: 'PHOTO', targetId: 'p1' },
      data: { status: 'ACTIONED', openKey: null },
    });
  });

  it('closes the report when the photo is already gone', async () => {
    h.db.report.findUnique.mockResolvedValue(photoReport);
    h.db.photo.findUnique.mockResolvedValue(null);
    expect(await removeReportedPhoto('r1')).toEqual({ deleted: false });
    expect(h.deletePhoto).not.toHaveBeenCalled();
    expect(h.db.report.updateMany).toHaveBeenCalled();
  });

  it('leaves the report open when the deletion fails', async () => {
    h.db.report.findUnique.mockResolvedValue(photoReport);
    h.db.photo.findUnique.mockResolvedValue(livePhoto);
    h.deletePhoto.mockResolvedValue(false);
    await expect(removeReportedPhoto('r1')).rejects.toThrow('could not be deleted');
    expect(h.db.report.updateMany).not.toHaveBeenCalled();
  });

  it('refuses reports that are not about a photo', async () => {
    h.db.report.findUnique.mockResolvedValue({ ...photoReport, targetType: 'USER' });
    await expect(removeReportedPhoto('r1')).rejects.toThrow('not about a photo');
  });
});
