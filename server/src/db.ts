import { Prisma, PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient();

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
