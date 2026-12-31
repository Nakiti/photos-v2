import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'events';

const h = vi.hoisted(() => ({
  onConnection: undefined as any,
  counts: new Map<string, number>(),
  isMember: vi.fn(),
}));

vi.mock('socket.io', () => ({
  Server: vi.fn(() => ({
    adapter: vi.fn(),
    use: vi.fn(),
    on: (_event: string, handler: any) => { h.onConnection = handler; },
  })),
}));
vi.mock('@socket.io/redis-adapter', () => ({ createAdapter: vi.fn() }));
vi.mock('ioredis', () => ({ Redis: vi.fn(() => ({ duplicate: vi.fn() })) }));
vi.mock('../../libs/redis.js', () => ({
  redisConnection: {},
  redis: {
    hincrby: vi.fn(async (room: string, user: string, by: number) => {
      h.counts.set(`${room}|${user}`, (h.counts.get(`${room}|${user}`) ?? 0) + by);
    }),
    expire: vi.fn(async () => 1),
    // Stands in for the leave script: decrement, remove at zero.
    eval: vi.fn(async (_script: string, _keys: number, room: string, user: string) => {
      const next = (h.counts.get(`${room}|${user}`) ?? 0) - 1;
      if (next <= 0) h.counts.delete(`${room}|${user}`);
      else h.counts.set(`${room}|${user}`, next);
    }),
  },
}));
vi.mock('../api/galleries/permission.service.js', () => ({ isGalleryMember: h.isMember }));

import { initializeSocket } from '../../libs/socket.manager.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const count = () => h.counts.get('gallery:g1:users|u1');

function connect() {
  const rooms = new Set<string>(['self']);
  const socket: any = Object.assign(new EventEmitter(), {
    id: 'self', userId: 'u1', rooms,
    join: (r: string) => rooms.add(r),
    leave: (r: string) => rooms.delete(r),
  });
  h.onConnection(socket);
  return {
    send: async (event: string, arg?: string) => { socket.emit(event, arg); await flush(); },
    // Same order as Socket.IO: 'disconnecting', rooms emptied, then 'disconnect'.
    close: async () => {
      socket.emit('disconnecting');
      rooms.clear();
      socket.emit('disconnect');
      await flush();
    },
  };
}

describe('gallery presence', () => {
  beforeEach(() => {
    h.counts.clear();
    h.isMember.mockReset().mockResolvedValue(true);
    initializeSocket({} as any);
  });

  it('is cleared when the socket disconnects', async () => {
    const s = connect();
    await s.send('join_gallery', 'g1');
    expect(count()).toBe(1);
    await s.close();
    expect(count()).toBeUndefined();
  });

  it('counts a socket once however often it joins', async () => {
    const s = connect();
    await s.send('join_gallery', 'g1');
    await s.send('join_gallery', 'g1');
    expect(count()).toBe(1);
    await s.send('leave_gallery', 'g1');
    expect(count()).toBeUndefined();
  });

  it("a socket that never joined can't remove another device's presence", async () => {
    const phone = connect();
    const tablet = connect();
    await phone.send('join_gallery', 'g1');
    await tablet.send('leave_gallery', 'g1');
    await tablet.close();
    expect(count()).toBe(1);
  });

  it.each(['leave', 'close'])('is not recorded when the socket goes (%s) before the join finishes', async (how) => {
    let allow: (v: boolean) => void = () => {};
    h.isMember.mockReturnValue(new Promise(r => { allow = r; }));
    const s = connect();
    await s.send('join_gallery', 'g1');
    await (how === 'leave' ? s.send('leave_gallery', 'g1') : s.close());
    allow(true);
    await flush();
    expect(count()).toBeUndefined();
  });

  it('survives a failed membership check', async () => {
    h.isMember.mockRejectedValue(new Error('db down'));
    const s = connect();
    await s.send('join_gallery', 'g1');
    expect(count()).toBeUndefined();
  });
});
