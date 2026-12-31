import type { Express } from 'express';
import { afterAll, beforeAll } from 'vitest';
import { createServer } from 'http';

/**
 * Serves `app` on one 127.0.0.1 port for the whole test file. Pass the result to
 * supertest instead of the app: given an app, supertest opens a new port on all
 * interfaces for every request, and another program using the same port on
 * 127.0.0.1 then receives the request (seen as ECONNRESET or a parse error).
 */
export function serve(app: Express) {
  const server = createServer(app);
  beforeAll(() => new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); }));
  afterAll(() => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }));
  return server;
}
