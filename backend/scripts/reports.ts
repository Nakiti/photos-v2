// Operator tool for user reports. See docs/moderation.md.
//
//   npx tsx scripts/reports.ts list
//   npx tsx scripts/reports.ts status <reportId> <REVIEWED|ACTIONED|DISMISSED>
//   npx tsx scripts/reports.ts remove-photo <reportId>
import type { Job } from 'bullmq';
import { photoQueue } from '../libs/queue.js';
import {
  ReportError,
  listOpenReports,
  removeReportedPhoto,
  setReportStatus,
} from '../src/api/reports/reports.service.js';

const USAGE = `Usage:
  reports.ts list
  reports.ts status <reportId> <REVIEWED|ACTIONED|DISMISSED>
  reports.ts remove-photo <reportId>`;

const CLOSED_STATUSES = ['REVIEWED', 'ACTIONED', 'DISMISSED'] as const;
const QUEUE_TIMEOUT_MS = 10_000;

/** deletePhoto queues the file deletion without waiting for it, so don't exit before it is queued. */
function waitForFileDeletionJob(): Promise<boolean> {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), QUEUE_TIMEOUT_MS);
    photoQueue.on('waiting', (job: Job) => {
      if (job.name !== 'delete-photo-files') return;
      clearTimeout(timeout);
      resolve(true);
    });
  });
}

async function main([command, reportId, status]: string[]): Promise<number> {
  if (command === 'list') {
    const reports = await listOpenReports();
    // JSON keeps control characters in user-written details from reaching the terminal.
    for (const { openKey: _openKey, updatedAt: _updatedAt, ...report } of reports) {
      const ageHours = Math.floor((Date.now() - report.createdAt.getTime()) / 3_600_000);
      console.log(JSON.stringify({ ageHours, ...report }, null, 2));
    }
    console.log(`${reports.length} open report(s)`);
    return 0;
  }

  if (command === 'status' && reportId) {
    const newStatus = CLOSED_STATUSES.find((s) => s === status);
    if (!newStatus) {
      console.error(USAGE);
      return 1;
    }
    if (!(await setReportStatus(reportId, newStatus))) {
      console.error('Report not found');
      return 1;
    }
    console.log(`Report ${reportId} is now ${newStatus}`);
    return 0;
  }

  if (command === 'remove-photo' && reportId) {
    const fileDeletionQueued = waitForFileDeletionJob();
    const { deleted } = await removeReportedPhoto(reportId);
    if (!deleted) {
      console.log('The photo was already deleted. Report marked ACTIONED');
      return 0;
    }
    console.log('Photo removed. Report marked ACTIONED');
    if (!(await fileDeletionQueued)) {
      console.error('Its files could not be queued for deletion: check Redis, then delete them from S3 by hand');
      return 1;
    }
    return 0;
  }

  console.error(USAGE);
  return 1;
}

main(process.argv.slice(2))
  .catch((error: unknown) => {
    console.error(error instanceof ReportError ? error.message : error);
    return 1;
  })
  // Redis and queue connections would otherwise keep the process alive.
  .then((code) => process.exit(code));
