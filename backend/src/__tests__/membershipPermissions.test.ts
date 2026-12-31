import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { serve } from './testServer.js';

const h = vi.hoisted(() => ({ leaveRoom: vi.fn() }));

vi.mock('@prisma/client', () => {
  const model = () => ({
    findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), upsert: vi.fn(),
    create: vi.fn(), createMany: vi.fn(), update: vi.fn(), delete: vi.fn(),
  });
  const instance: any = {
    userBlock: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    gallery: model(), membership: model(), community: model(), communityMembership: model(),
    $transaction: vi.fn((fn: any) => fn(instance)),
    $queryRaw: vi.fn(),
  };
  return { PrismaClient: vi.fn(() => instance) };
});
vi.mock('../../libs/socket.manager.js', () => ({
  broadcastGalleryUpdated: vi.fn(),
  removeUserFromGalleryRoom: h.leaveRoom,
}));

import { PrismaClient } from '@prisma/client';
import * as galleryMembers from '../api/galleries/members/members.controller.js';
import * as groupMembers from '../api/groups/members/members.controller.js';
import { updateGallerySchema } from '../api/galleries/galleries.validation.js';

const db = new PrismaClient() as any;
const OWNER = 'owner';
const TARGET = '11111111-1111-4111-8111-111111111111';

type Role = 'ADMIN' | 'MEMBER';
let roles: Record<string, Role>;
let addPermission: 'ANYONE' | 'ADMIN';
let groupRoles: Record<string, Role>;

const app = express();
const server = serve(app);
app.use(express.json());
app.use((req: any, _res, next) => { req.user = { id: req.headers['x-user'] }; next(); });
app.post('/galleries/:galleryId/members', galleryMembers.addMember);
app.post('/galleries/:galleryId/members/bulk', galleryMembers.addCommunityMembersToGallery);
app.delete('/galleries/:galleryId/members/:userId', galleryMembers.removeMember);
app.put('/galleries/:galleryId/members/:userId/promote', galleryMembers.promoteMember);
app.delete('/galleries/:galleryId/leave', galleryMembers.leaveGallery);
app.post('/groups/:groupId/members', groupMembers.addMember);
app.delete('/groups/:groupId/members/:userId', groupMembers.removeMember);
app.put('/groups/:groupId/members/:userId/promote', groupMembers.promoteMember);
app.delete('/groups/:groupId/leave', groupMembers.leaveGroup);

const as = (user: string, method: 'post' | 'put' | 'delete', path: string, body?: object) =>
  request(server)[method](path).set('x-user', user).send(body);

beforeEach(() => {
  vi.clearAllMocks();
  roles = { [OWNER]: 'ADMIN', admin: 'ADMIN', member: 'MEMBER' };
  groupRoles = { ...roles };
  addPermission = 'ADMIN';

  const membership = (userId: string) =>
    roles[userId] ? { id: `m-${userId}`, userId, role: roles[userId], gallery: { ownerId: OWNER, addPermission } } : null;
  db.gallery.findUnique.mockImplementation(async () => ({ ownerId: OWNER, addPermission }));
  db.gallery.findFirst.mockImplementation(async ({ where }: any) =>
    roles[where.OR[0].ownerId] ? { id: 'g', ownerId: OWNER, memberships: [], _count: { memberships: 3 } } : null);
  db.membership.findUnique.mockImplementation(async ({ where }: any) => membership(where.userId_galleryId.userId));
  db.membership.findFirst.mockImplementation(async ({ where }: any) => membership(where.userId));
  db.membership.upsert.mockResolvedValue({ id: 'new' });
  db.membership.delete.mockResolvedValue({ id: 'gone' });
  db.membership.update.mockResolvedValue({ id: 'promoted' });

  const groupMembership = (userId: string) =>
    groupRoles[userId] ? { id: `gm-${userId}`, role: groupRoles[userId], community: { addPermission } } : null;
  db.community.findUnique.mockImplementation(async () => ({ ownerId: OWNER }));
  db.community.findFirst.mockResolvedValue(null);
  db.communityMembership.findUnique.mockImplementation(async ({ where }: any) => groupMembership(where.userId_communityId.userId));
  db.communityMembership.findMany.mockResolvedValue([]);
  db.communityMembership.upsert.mockResolvedValue({ id: 'new' });
  db.communityMembership.update.mockResolvedValue({ id: 'promoted' });
});

describe.each([
  ['gallery', '/galleries/g', () => db.membership],
  ['group', '/groups/g', () => db.communityMembership],
])('%s membership', (_name, base, model) => {
  it.each([
    ['ADMIN', 'member', 403],
    ['ADMIN', 'admin', 201],
    ['ADMIN', OWNER, 201],
    ['ANYONE', 'member', 201],
    ['ANYONE', 'stranger', 403],
  ] as const)('with addPermission %s, %s adding a member gets %i', async (permission, user, status) => {
    addPermission = permission;
    const res = await as(user, 'post', `${base}/members`, { userId: TARGET });
    expect(res.status).toBe(status);
    expect(model().upsert).toHaveBeenCalledTimes(status === 201 ? 1 : 0);
  });

  it('does not let the owner leave or be removed', async () => {
    expect((await as(OWNER, 'delete', `${base}/leave`)).status).toBe(400);
    expect((await as('admin', 'delete', `${base}/members/${OWNER}`)).status).toBe(400);
    expect(model().delete).not.toHaveBeenCalled();
  });

  it('lets members leave and admins remove them', async () => {
    expect((await as('member', 'delete', `${base}/leave`)).status).toBe(204);
    expect((await as('admin', 'delete', `${base}/members/member`)).status).toBe(204);
    expect(model().delete).toHaveBeenCalledTimes(2);
  });

  it('answers 404 when removing or promoting someone who is not a member', async () => {
    expect((await as('admin', 'delete', `${base}/members/stranger`)).status).toBe(404);
    expect((await as('admin', 'put', `${base}/members/stranger/promote`)).status).toBe(404);
    expect((await as('admin', 'put', `${base}/members/member/promote`)).status).toBe(200);
  });
});

it('takes removed and departed users out of the live gallery room', async () => {
  await as('admin', 'delete', '/galleries/g/members/member');
  await as('member', 'delete', '/galleries/g/leave');
  expect(h.leaveRoom.mock.calls).toEqual([['member', 'g'], ['member', 'g']]);
});

it('only bulk-adds members of a group the requester belongs to', async () => {
  groupRoles = { [OWNER]: 'ADMIN' };
  const res = await as('admin', 'post', '/galleries/g/members/bulk', { communityId: TARGET });
  expect(res.status).toBe(404);
  expect(db.communityMembership.findMany).not.toHaveBeenCalled();
});

it('rejects unknown gallery permission values', () => {
  const ok = (body: object) => updateGallerySchema.safeParse({ body }).success;
  expect(ok({ addPermission: 'ANYONE', deletePermission: 'ADMINS_AUTHORS' })).toBe(true);
  expect(ok({ addPermission: 'BOGUS' })).toBe(false);
  expect(ok({ deletePermission: 'ANYONE' })).toBe(false);
});
