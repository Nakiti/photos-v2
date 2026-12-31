import { Prisma, type ReportStatus } from '@prisma/client';
import { prisma } from '../../../libs/prisma.js';
import { createLogger } from '../../../libs/logger.js';
import { isGalleryMember } from '../galleries/permission.service.js';
import { deletePhoto } from '../galleries/photos/photos.service.js';
import type { CreateReportDto } from './reports.validation.js';

const log = createLogger('reports');

const REPORT_SELECT = {
  id: true,
  targetType: true,
  targetId: true,
  reason: true,
  status: true,
  createdAt: true,
} as const;

/** The report can't be filed. The controller maps it to `status`. */
export class ReportError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ReportError';
    this.status = status;
  }
}

/** Who and where the target belongs to, or null if the reporter can't access it. */
async function resolveTarget(
  reporterId: string,
  targetType: CreateReportDto['targetType'],
  targetId: string,
): Promise<{ reportedUserId: string | null; galleryId: string | null } | null> {
  if (targetType === 'USER') {
    // Anyone can be found through user search. A block (either way) must not
    // prevent a report: people often block first and report afterwards.
    const user = await prisma.user.findUnique({ where: { id: targetId }, select: { id: true } });
    return user && { reportedUserId: user.id, galleryId: null };
  }

  if (targetType === 'PHOTO') {
    const photo = await prisma.photo.findFirst({
      where: { id: targetId, deletedAt: null },
      select: { uploaderId: true, galleryId: true },
    });
    if (!photo || !(await isGalleryMember(reporterId, photo.galleryId))) return null;
    return { reportedUserId: photo.uploaderId, galleryId: photo.galleryId };
  }

  const gallery = await prisma.gallery.findUnique({ where: { id: targetId }, select: { ownerId: true } });
  if (!gallery || !(await isGalleryMember(reporterId, targetId))) return null;
  return { reportedUserId: gallery.ownerId, galleryId: targetId };
}

/**
 * Files a report. If the reporter already has an open report on the same target,
 * returns that one with `created: false`.
 */
export async function createReport(reporterId: string, data: CreateReportDto) {
  const { targetType, targetId, reason, details } = data;

  const target = await resolveTarget(reporterId, targetType, targetId);
  if (!target) throw new ReportError(404, 'Content not found');
  if (target.reportedUserId === reporterId) throw new ReportError(400, 'You cannot report yourself or your own content');

  const openKey = `${reporterId}:${targetType}:${targetId}`;
  const existing = await prisma.report.findUnique({ where: { openKey }, select: REPORT_SELECT });
  if (existing) return { report: existing, created: false };

  try {
    const report = await prisma.report.create({
      data: { reporterId, targetType, targetId, ...target, reason, details: details || null, openKey },
      select: REPORT_SELECT,
    });
    // Alert on this line (docs/moderation.md). Never log the free-text details.
    log.warn({ reportId: report.id, reporterId, targetType, targetId, ...target, reason }, 'report created');
    return { report, created: true };
  } catch (error) {
    // A simultaneous request created it first.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const report = await prisma.report.findUnique({ where: { openKey }, select: REPORT_SELECT });
      if (report) return { report, created: false };
    }
    throw error;
  }
}

// --- Operator actions, used by scripts/reports.ts ---

/** Open reports, oldest first. */
export async function listOpenReports() {
  return prisma.report.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'asc' } });
}

/** Closes a report. Returns false if there is no such report. */
export async function setReportStatus(reportId: string, status: Exclude<ReportStatus, 'OPEN'>): Promise<boolean> {
  const { count } = await prisma.report.updateMany({ where: { id: reportId }, data: { status, openKey: null } });
  return count > 0;
}

/**
 * Deletes the photo a report is about, through the same path as a deletion by the
 * gallery's owner, then marks every open report on that photo as actioned.
 */
export async function removeReportedPhoto(reportId: string): Promise<{ deleted: boolean }> {
  const report = await prisma.report.findUnique({ where: { id: reportId } });
  if (!report) throw new ReportError(404, 'Report not found');
  if (report.targetType !== 'PHOTO') throw new ReportError(400, 'This report is not about a photo');

  const photo = await prisma.photo.findUnique({
    where: { id: report.targetId },
    select: { galleryId: true, deletedAt: true, gallery: { select: { ownerId: true } } },
  });
  const isLive = !!photo && photo.deletedAt === null;
  const deleted = isLive && (await deletePhoto(photo.gallery.ownerId, photo.galleryId, report.targetId));
  if (isLive && !deleted) throw new ReportError(409, 'The photo could not be deleted, try again');

  await prisma.report.updateMany({
    where: { targetType: 'PHOTO', targetId: report.targetId, OR: [{ status: 'OPEN' }, { id: reportId }] },
    data: { status: 'ACTIONED', openKey: null },
  });
  return { deleted };
}
