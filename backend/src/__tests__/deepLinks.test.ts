import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';

// server.ts wires up the whole app; only the /.well-known routes matter here.
vi.mock('../api/index.js', async () => ({ default: (await import('express')).Router() }));
vi.mock('../../libs/socket.manager.js', () => ({ initializeSocket: vi.fn() }));
vi.mock('../../libs/health.js', () => ({ checkReadiness: vi.fn() }));
vi.mock('../middleware/apiRateLimit.middleware.js', () => ({
  apiRateLimit: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

const APP_ID = 'com.nikhilakiti.photos';
const UPLOAD_KEY = Array(32).fill('AA').join(':');
const PLAY_KEY = Array(32).fill('BB').join(':');
const DEEP_LINK_VARS = ['IOS_TEAM_ID', 'IOS_BUNDLE_ID', 'ANDROID_PACKAGE', 'ANDROID_SHA256_CERT'];

const saved = { ...process.env };

// config.ts reads the environment at import time, so load the server fresh.
async function loadServer(env: Record<string, string> = {}) {
  vi.resetModules();
  Object.assign(process.env, env);
  return (await import('../../server.js')).default;
}

beforeEach(() => {
  process.env = { ...saved };
  for (const name of DEEP_LINK_VARS) delete process.env[name];
});

afterEach(() => {
  process.env = { ...saved };
});

describe('deep link association files', () => {
  it('serves the real iOS app id by default', async () => {
    const server = await loadServer({ IOS_TEAM_ID: 'ABCDE12345' });
    const res = await request(server).get('/.well-known/apple-app-site-association');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.applinks.details[0].appIDs).toEqual([`ABCDE12345.${APP_ID}`]);
  });

  it('serves the real Android package and no fingerprints by default', async () => {
    const server = await loadServer();
    const res = await request(server).get('/.well-known/assetlinks.json');
    expect(res.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: APP_ID,
      sha256_cert_fingerprints: [],
    });
  });

  it('serves a single fingerprint', async () => {
    const server = await loadServer({ ANDROID_SHA256_CERT: UPLOAD_KEY });
    const res = await request(server).get('/.well-known/assetlinks.json');
    expect(res.body[0].target.sha256_cert_fingerprints).toEqual([UPLOAD_KEY]);
  });

  it('serves every fingerprint in a comma-separated list', async () => {
    const server = await loadServer({ ANDROID_SHA256_CERT: ` ${UPLOAD_KEY}, ${PLAY_KEY.toLowerCase()} ,` });
    const res = await request(server).get('/.well-known/assetlinks.json');
    expect(res.body[0].target.sha256_cert_fingerprints).toEqual([UPLOAD_KEY, PLAY_KEY]);
  });
});
