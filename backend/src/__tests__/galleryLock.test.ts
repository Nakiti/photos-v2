import { describe, it, expect, vi, beforeEach } from 'vitest';
import { withGalleryLock } from '../../libs/galleryLock.js';

const db = { $transaction: vi.fn(), $queryRaw: vi.fn() } as any;
const deadlock = Object.assign(new Error('deadlock'), { code: 'P2034' });
const rawDeadlock = Object.assign(new Error('deadlock'), { code: 'P2010', meta: { code: '1213' } });

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation((fn: any) => fn(db));
});

describe('withGalleryLock', () => {
  it('locks the gallery row, then runs the callback and returns its result', async () => {
    const run = vi.fn().mockResolvedValue('done');
    expect(await withGalleryLock(db, 'g1', run)).toBe('done');
    const [sql, id] = db.$queryRaw.mock.calls[0];
    expect([sql.join('?'), id]).toEqual(['SELECT id FROM Gallery WHERE id = ? FOR UPDATE', 'g1']);
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(run.mock.invocationCallOrder[0]!);
  });

  it.each([['a query', deadlock], ['the lock itself', rawDeadlock]])('retries when %s deadlocks', async (_n, err) => {
    const run = vi.fn().mockRejectedValueOnce(err).mockResolvedValue('done');
    expect(await withGalleryLock(db, 'g1', run)).toBe('done');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('gives up after 4 attempts', async () => {
    const run = vi.fn().mockRejectedValue(deadlock);
    await expect(withGalleryLock(db, 'g1', run)).rejects.toBe(deadlock);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it.each(['P2002', 'P2010', 'P2028'])('does not retry %s', async (code) => {
    const err = Object.assign(new Error('other'), { code });
    const run = vi.fn().mockRejectedValue(err);
    await expect(withGalleryLock(db, 'g1', run)).rejects.toBe(err);
    expect(run).toHaveBeenCalledOnce();
  });
});
