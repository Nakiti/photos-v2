import { it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

const root = join(__dirname, '../..');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sourceFiles(path);
    return entry.name.endsWith('.ts') ? [path] : [];
  });

it('only libs/prisma.ts creates a database client, since each one has its own connection pool', () => {
  const files = [join(root, 'index.ts'), join(root, 'server.ts'), ...['src', 'libs', 'scripts'].flatMap(d => sourceFiles(join(root, d)))];
  const creators = files.filter(f => /new PrismaClient\(/.test(readFileSync(f, 'utf8'))).map(f => relative(root, f));
  expect(creators).toEqual(['libs/prisma.ts']);
});
