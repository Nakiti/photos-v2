import { PrismaClient } from '@prisma/client';

/**
 * The process's only database client. Every PrismaClient opens its own connection
 * pool, so creating one per file exhausts the database's connection limit.
 * To change the pool size, add `connection_limit` to DATABASE_URL.
 */
export const prisma = new PrismaClient();
