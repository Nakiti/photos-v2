import { Prisma, PrismaClient } from '@prisma/client';
import { generateJoinCode } from '../../../libs/joinCode.js';
import { toMediaUrl } from '../../../libs/media.js';
import * as galleryMembersService from '../galleries/members/members.service.js';
import * as groupMembersService from '../groups/members/members.service.js';
import type { InviteDto } from './join.validation.js';

const prisma = new PrismaClient();

export type InviteType = 'gallery' | 'group';

const MAX_CODE_ATTEMPTS = 5;

async function findByCode(joinCode: string): Promise<{ type: InviteType; id: string } | null> {
  const gallery = await prisma.gallery.findUnique({ where: { joinCode }, select: { id: true } });
  if (gallery) return { type: 'gallery', id: gallery.id };
  const group = await prisma.community.findUnique({ where: { joinCode }, select: { id: true } });
  return group ? { type: 'group', id: group.id } : null;
}

async function readJoinCode(type: InviteType, id: string): Promise<string | null> {
  const args = { where: { id }, select: { joinCode: true } };
  const row = type === 'gallery'
    ? await prisma.gallery.findUnique(args)
    : await prisma.community.findUnique(args);
  if (!row) throw new Error('Gallery or group not found');
  return row.joinCode;
}

/**
 * Return the join code of a gallery or group, creating one the first time.
 * Does not check access: callers must have done so.
 */
export async function ensureJoinCode(type: InviteType, id: string): Promise<string> {
  const current = await readJoinCode(type, id);
  if (current) return current;

  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
    const joinCode = generateJoinCode();
    // The unique indexes are per table; a code must not name both a gallery and a group.
    if (await findByCode(joinCode)) continue;
    try {
      // Only fills an empty code, so concurrent requests end up with the same one.
      const args = { where: { id, joinCode: null }, data: { joinCode } };
      if (type === 'gallery') await prisma.gallery.updateMany(args);
      else await prisma.community.updateMany(args);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') continue;
      throw error;
    }
    const saved = await readJoinCode(type, id);
    if (saved) return saved;
  }
  throw new Error('Could not generate a unique join code');
}

/** What someone holding an invite may see before joining. Returns null if it leads nowhere. */
export async function previewInvite(userId: string, invite: InviteDto) {
  const target = 'code' in invite ? await findByCode(invite.code) : invite;
  if (!target) return null;

  const args = {
    where: { id: target.id },
    select: {
      id: true,
      name: true,
      iconUrl: true,
      ownerId: true,
      memberships: { where: { userId }, select: { id: true } },
      _count: { select: { memberships: true } },
    },
  };
  const found = target.type === 'gallery'
    ? await prisma.gallery.findUnique(args)
    : await prisma.community.findUnique(args);
  if (!found) return null;

  return {
    type: target.type,
    id: found.id,
    name: found.name,
    iconUrl: toMediaUrl(found.iconUrl),
    memberCount: found._count.memberships,
    isMember: found.ownerId === userId || found.memberships.length > 0,
  };
}

/** Join the gallery or group an invite points to. Returns null if it leads nowhere. */
export async function joinByInvite(userId: string, invite: InviteDto) {
  const preview = await previewInvite(userId, invite);
  if (!preview) return null;

  const { type, id } = preview;
  if (type === 'gallery') await galleryMembersService.joinGallery(id, userId);
  else await groupMembersService.joinGroup(id, userId);
  return { type, id };
}
