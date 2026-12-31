import NetInfo from '@react-native-community/netinfo';
import ImageResizer from 'react-native-image-resizer';
import RNFS from 'react-native-fs';
import { makeTestDatabase } from './testDatabase';
import { uploadPhotoFlow } from '../services/api/photos.service';
import { discardUnsyncedPhoto } from '../services/localPhoto.service';
import { setPreference } from '../services/preferences.service';
import { UploadQueue } from '../services/uploadQueue.service';
import * as photosSync from '../services/sync/photos.sync';

jest.mock('../services/api/photos.service', () => ({ uploadPhotoFlow: jest.fn() }));

const HOUR = 60 * 60 * 1000;
const flow = uploadPhotoFlow as jest.Mock;
const resize = ImageResizer.createResizedImage as jest.Mock;
const unlink = RNFS.unlink as jest.Mock;
const exists = RNFS.exists as jest.Mock;

let db: ReturnType<typeof makeTestDatabase>;
let queue: UploadQueue;
let setNetwork: (type: string) => void;
let prefsFile: string;

const tick = (ms = 200) => jest.advanceTimersByTimeAsync(ms);

const succeed = async (galleryId: string, _full: string, _thumb: string, _tags: string[], id: string, onPresign?: any, assertActive?: any) => {
  await onPresign?.(`key-${id}`);
  await new Promise<void>(r => setTimeout(() => r(), 20));
  assertActive?.();
  return { id: `server-${id}`, galleryId, uploaderId: 'u1', s3Key: `key-${id}`, s3Url: 'url', createdAt: new Date().toISOString() };
};
const httpError = (status: number, data: object = {}, headers: object = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data, headers } });

const seed = (count: number, over: { status?: string; uploaderId?: string; prefix?: string; localUri?: string } = {}) =>
  db.write(async () => {
    await db.batch(...Array.from({ length: count }, (_, i) =>
      db.get('photos').prepareCreate((r: any) => {
        r._raw.id = `${over.prefix ?? 'p'}${i}`;
        r.galleryId = 'g';
        r.uploaderId = over.uploaderId ?? 'u1';
        r.localUri = over.localUri ?? `file:///mock/documents/photo_${over.prefix ?? 'p'}${i}.jpg`;
        r.status = over.status ?? 'queued';
        r._raw.created_at = i;
      })));
  });

const counts = async () => {
  const result: Record<string, number> = {};
  for (const p of (await db.get('photos').query().fetch()) as any[]) result[p.status] = (result[p.status] ?? 0) + 1;
  return result;
};

const startQueue = async (user: string | null = 'u1') => {
  queue = new UploadQueue(db);
  queue.start();
  await queue.setUser(user);
  await tick();
};

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  ['log', 'warn', 'error'].forEach(m => jest.spyOn(console, m as any).mockImplementation(() => {}));
  db = makeTestDatabase();
  prefsFile = '{}';
  flow.mockReset().mockImplementation(succeed);
  resize.mockReset().mockImplementation(async () => ({ uri: 'file:///mock/resized.jpg' }));
  unlink.mockReset().mockResolvedValue(undefined);
  exists.mockReset().mockResolvedValue(true);
  (RNFS.readFile as jest.Mock).mockImplementation(async () => prefsFile);
  (RNFS.writeFile as jest.Mock).mockImplementation(async (_p: string, s: string) => { prefsFile = s; });
  let listener: any = () => {};
  (NetInfo.addEventListener as jest.Mock).mockImplementation(l => { listener = l; return () => {}; });
  (NetInfo.fetch as jest.Mock).mockResolvedValue({ type: 'wifi', isConnected: true });
  setNetwork = type => listener({ type, isConnected: type !== 'none' });
});

afterEach(() => {
  queue?.stop();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('draining', () => {
  it('uploads a batch larger than the concurrency limit, three at a time', async () => {
    let active = 0; let peak = 0;
    flow.mockImplementation(async (...args: any[]) => {
      peak = Math.max(peak, ++active);
      try { return await (succeed as any)(...args); } finally { active--; }
    });
    await seed(10);
    await startQueue();
    await tick(1000);
    expect(await counts()).toEqual({ synced: 10 });
    expect(peak).toBe(3);
  });

  it('keeps full concurrency for later batches', async () => {
    await seed(3);
    await startQueue();
    await tick(500);
    flow.mockClear().mockImplementation(() => new Promise(() => {}));
    await seed(3, { prefix: 'n' });
    await tick();
    expect(flow).toHaveBeenCalledTimes(3);
  });

  it('skips a waiting photo the user deletes', async () => {
    await seed(4);
    queue = new UploadQueue(db);
    queue.start();
    await queue.setUser('u1');
    await tick(5); // three uploading, p3 waiting
    await discardUnsyncedPhoto(db, 'p3');
    await tick(1000);
    expect(await counts()).toEqual({ synced: 3 });
    expect(flow).toHaveBeenCalledTimes(3);
  });

  it('skips a photo deleted between being picked and being claimed', async () => {
    await seed(1);
    queue = new UploadQueue(db);
    const claim = jest.spyOn(queue as any, 'claim');
    const original = (UploadQueue.prototype as any).claim;
    claim.mockImplementation(async (id: any) => {
      await discardUnsyncedPhoto(db, id);
      return original.call(queue, id);
    });
    queue.start();
    await queue.setUser('u1');
    await tick(1000);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(flow).not.toHaveBeenCalled();
    expect(await counts()).toEqual({});
  });
});

describe('failures', () => {
  it('retries a transient failure when its backoff ends, with the same client ID', async () => {
    flow.mockRejectedValueOnce(new Error('Network Error'));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ upload_failed: 1 });
    await tick(1000);
    expect(flow).toHaveBeenCalledTimes(1);
    await tick(1500);
    expect(await counts()).toEqual({ synced: 1 });
    expect(flow.mock.calls.map(c => c[4])).toEqual(['p0', 'p0']);
  });

  it('retries after a resize error, then gives up', async () => {
    resize.mockRejectedValue(new Error('corrupt'));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ upload_failed: 1 });
    await tick(20_000);
    expect(await counts()).toEqual({ failed_permanent: 1 });
    expect(resize).toHaveBeenCalledTimes(3);
  });

  it.each([
    [400, undefined], [403, undefined], [404, undefined], [413, 'UPLOAD_TOO_LARGE'], [409, 'UPLOAD_CONFLICT'],
  ])('stops for good on HTTP %i %s, including after a restart', async (status, code) => {
    flow.mockRejectedValue(httpError(status, { code }));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ failed_permanent: 1 });
    queue.stop();
    await startQueue();
    await tick(HOUR);
    expect(flow).toHaveBeenCalledTimes(1);
  });

  it.each([[400, 'INVALID_UPLOAD_KEY'], [409, 'UPLOAD_NOT_FOUND']])('retries HTTP %i %s from the start', async (status, code) => {
    flow.mockRejectedValueOnce(httpError(status, { code }));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ upload_failed: 1 });
    await tick(3000);
    expect(await counts()).toEqual({ synced: 1 });
    expect(flow).toHaveBeenCalledTimes(2);
  });

  it('gives up after repeated INVALID_UPLOAD_KEY, not counting earlier network errors', async () => {
    flow
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValue(httpError(400, { code: 'INVALID_UPLOAD_KEY' }));
    await seed(1);
    await startQueue();
    await tick(HOUR);
    expect(flow).toHaveBeenCalledTimes(5);
    expect(await counts()).toEqual({ failed_permanent: 1 });
  });

  it('removes every local trace of a photo the server says was deleted', async () => {
    flow.mockRejectedValue(httpError(410, { code: 'PHOTO_DELETED' }));
    await seed(1);
    await db.write(async () => {
      await db.get('photo_tags').create((r: any) => { r.photoId = 'p0'; r.tagId = 't'; });
      await db.get('photo_attempts').create((r: any) => { r.photoId = 'p0'; r.galleryId = 'g'; r.userId = 'u1'; r.status = 'pending'; r.attemptedAt = Date.now(); });
    });
    await startQueue();
    for (const table of ['photos', 'photo_tags', 'photo_attempts']) {
      expect(await db.get(table).query().fetchCount()).toBe(0);
    }
    expect(unlink).toHaveBeenCalledWith('/mock/documents/photo_p0.jpg');
  });

  it('stops for good when the original file is gone', async () => {
    exists.mockImplementation(async (p: string) => p.endsWith('.json'));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ failed_permanent: 1 });
    expect(flow).not.toHaveBeenCalled();
  });

  it('removes resized files after a failure but keeps the original', async () => {
    flow.mockRejectedValue(new Error('Network Error'));
    await seed(1);
    await startQueue();
    expect(unlink.mock.calls.map(c => c[0])).toEqual(['/mock/resized.jpg', '/mock/resized.jpg']);
  });

  it('keeps the original and retries when the local record cannot be replaced', async () => {
    jest.spyOn(photosSync, 'updateOptimisticPhoto').mockRejectedValueOnce(new Error('disk full'));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ upload_failed: 1 });
    expect(unlink).not.toHaveBeenCalledWith('/mock/documents/photo_p0.jpg');
    await tick(3000);
    expect(await counts()).toEqual({ synced: 1 });
    expect(unlink).toHaveBeenCalledWith('/mock/documents/photo_p0.jpg');
  });
});

describe('recovery', () => {
  it('resumes uploads interrupted when the app was killed', async () => {
    await seed(1, { status: 'uploading' });
    await startQueue();
    await tick();
    expect(await counts()).toEqual({ synced: 1 });
  });

  it('does not restart an upload still running in this process', async () => {
    flow.mockImplementation(() => new Promise(() => {}));
    await seed(1);
    await startQueue();
    queue.stop();
    await startQueue();
    expect(flow).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({ uploading: 1 });
  });

  it('finds the file when the app container has moved', async () => {
    exists.mockImplementation(async (p: string) => p.startsWith('/mock/documents/'));
    await seed(1, { localUri: 'file:///old-container/Documents/photo_a.jpg' });
    await startQueue();
    await tick();
    expect(await counts()).toEqual({ synced: 1 });
    expect(resize.mock.calls[0][0]).toBe('file:///mock/documents/photo_a.jpg');
  });
});

describe('upload limit', () => {
  const setLimit = (limit: number) => db.write(async () => {
    await db.get('galleries').create((r: any) => { r._raw.id = 'g'; r.uploadLimitPerHour = limit; });
  });

  it('uploads exactly the limit', async () => {
    await setLimit(5);
    await seed(5);
    await startQueue();
    await tick(1000);
    expect(await counts()).toEqual({ synced: 5 });
  });

  it('holds back only the overflow, then uploads it when the window frees up', async () => {
    await setLimit(5);
    await seed(7);
    await startQueue();
    await tick(1000);
    expect(await counts()).toEqual({ synced: 5, sync_pending: 2 });
    await tick(HOUR - 60_000);
    expect(await counts()).toEqual({ synced: 5, sync_pending: 2 });
    await tick(62_000);
    expect(await counts()).toEqual({ synced: 7 });
  });

  it('defers the gallery when the server reports the upload limit', async () => {
    flow.mockRejectedValue(httpError(429, { limit: 5, currentCount: 5 }, { 'retry-after': '3600' }));
    await seed(6);
    await startQueue();
    await tick(1000);
    expect(await counts()).toEqual({ sync_pending: 6 });
    expect(flow).toHaveBeenCalledTimes(3);
    flow.mockImplementation(succeed);
    await tick(HOUR);
    await tick(1000);
    expect(await counts()).toEqual({ synced: 6 });
  });

  it('treats any other 429 as a short pause for the whole queue', async () => {
    flow.mockRejectedValueOnce(httpError(429, { retryAfterSeconds: 30 }, { 'retry-after': '30' }));
    await seed(1);
    await startQueue();
    expect(await counts()).toEqual({ upload_failed: 1 });
    await seed(1, { prefix: 'n' });
    await tick(20_000);
    expect(flow).toHaveBeenCalledTimes(1);
    await tick(11_000);
    expect(await counts()).toEqual({ synced: 2 });
  });

  it('clears attempts that have left the window', async () => {
    await db.write(async () => {
      for (const age of [2 * HOUR, 1000]) {
        await db.get('photo_attempts').create((r: any) => {
          r.galleryId = 'g'; r.userId = 'u1'; r.status = 'confirmed'; r.attemptedAt = Date.now() - age;
        });
      }
    });
    await startQueue();
    expect(await db.get('photo_attempts').query().fetchCount()).toBe(1);
  });
});

describe('network', () => {
  it.each(['queued', 'upload_failed', 'sync_pending'])('keeps %s photos off cellular until allowed', async status => {
    (NetInfo.fetch as jest.Mock).mockResolvedValue({ type: 'cellular', isConnected: true });
    await seed(1, { status });
    await startQueue();
    expect(flow).not.toHaveBeenCalled();
    await setPreference('syncOverCellular', true);
    await tick();
    expect(await counts()).toEqual({ synced: 1 });
  });

  it('waits until the network type is known', async () => {
    (NetInfo.fetch as jest.Mock).mockReturnValue(new Promise(() => {}));
    await seed(1);
    await startQueue();
    expect(flow).not.toHaveBeenCalled();
    setNetwork('wifi');
    await tick();
    expect(flow).toHaveBeenCalledTimes(1);
  });

  it('does not try while offline and resumes on reconnect', async () => {
    (NetInfo.fetch as jest.Mock).mockResolvedValue({ type: 'none', isConnected: false });
    await seed(1);
    await startQueue();
    expect(flow).not.toHaveBeenCalled();
    setNetwork('wifi');
    await tick();
    expect(await counts()).toEqual({ synced: 1 });
  });
});

describe('accounts', () => {
  it('uploads nothing while signed out', async () => {
    await seed(1);
    await startQueue(null);
    expect(flow).not.toHaveBeenCalled();
  });

  it("never uploads another user's photos", async () => {
    await seed(1, { uploaderId: 'someone-else' });
    await seed(1, { prefix: 'mine' });
    await startQueue();
    await tick();
    expect(flow.mock.calls.map(c => c[4])).toEqual(['mine0']);
  });

  it('abandons an upload when the user changes before it is confirmed', async () => {
    await seed(1);
    queue = new UploadQueue(db);
    queue.start();
    await queue.setUser('u1');
    await tick(5);
    expect(flow).toHaveBeenCalledTimes(1);
    await queue.setUser('u2');
    await tick();
    expect(await counts()).toEqual({ queued: 1 });
  });
});
