import { Prisma, PrismaClient } from '@prisma/client';

/**
 * SQLite allows one writer at a time. With several pooled connections, concurrent writes fight over the
 * file lock and time out under load. One connection queues every query inside the process instead, and a
 * longer socket timeout lets a burst drain rather than fail. Both can still be set in DATABASE_URL.
 */
function sqliteUrl(): string | undefined {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith('file:')) return undefined;
  const [base, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  if (!params.has('connection_limit')) params.set('connection_limit', '1');
  if (!params.has('socket_timeout')) params.set('socket_timeout', '20');
  return `${base}?${params.toString()}`;
}

const url = sqliteUrl();
export const isSqlite = url !== undefined;
export const prisma = new PrismaClient(url ? { datasources: { db: { url } } } : undefined);

/** WAL lets reads run while a write is in progress and makes each write much cheaper. Persists in the file. */
export async function tuneDatabase(): Promise<void> {
  if (!isSqlite) return;
  await prisma.$queryRawUnsafe('PRAGMA journal_mode = WAL;');
  await prisma.$queryRawUnsafe('PRAGMA synchronous = NORMAL;');
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
