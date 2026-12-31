import type { Prisma, PrismaClient } from '@prisma/client';
import { createLogger } from './logger.js';

const log = createLogger('galleryLock');

const MAX_ATTEMPTS = 4;
const BACKOFF_MS = 20;

// Changes to one gallery queue up on its row, so allow for a burst of them.
// Not above CHANGES_OVERLAP_MS (photos.service.ts), which relies on rows
// committing within that long of getting their updatedAt.
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 10_000 };

/** P2034 from model queries; P2010 with MySQL's own error number from raw ones. */
function isDeadlock(err: unknown): boolean {
  const { code, meta } = (err ?? {}) as { code?: string; meta?: { code?: string | number } };
  return code === 'P2034' || (code === 'P2010' && String(meta?.code) === '1213');
}

/**
 * Runs `run` in a transaction that first locks the gallery's row. Use it for any
 * change to a gallery's photos or members that also updates the gallery itself.
 *
 * Inserting a Photo or Membership takes a shared lock on the Gallery row (foreign
 * key), so two transactions that insert and then update the gallery deadlock.
 * Locking first makes them take turns, and lets `run` rely on what it reads.
 *
 * Other lock conflicts are possible but rare, so a deadlock is retried a few
 * times. `run` may run more than once: no side effects outside the transaction,
 * and nothing slow, since it holds up every other upload to the gallery.
 */
export async function withGalleryLock<T>(
  prisma: PrismaClient,
  galleryId: string,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM Gallery WHERE id = ${galleryId} FOR UPDATE`;
        return run(tx);
      }, TRANSACTION_OPTIONS);
    } catch (err) {
      if (attempt >= MAX_ATTEMPTS || !isDeadlock(err)) throw err;
      log.warn({ galleryId, attempt }, 'deadlock, retrying transaction');
      await new Promise((resolve) => setTimeout(resolve, BACKOFF_MS * attempt * (1 + Math.random())));
    }
  }
}
