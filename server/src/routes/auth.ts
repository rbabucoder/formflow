import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { createSession, destroySession, requireAuth } from '../auth.js';
import { isUniqueViolation, prisma } from '../db.js';
import { hashPassword, verifyPassword } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';

const loginBody = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email').max(254)),
  password: z.string().min(1, 'Password is required').max(200),
});

const registerBody = loginBody.extend({
  name: z.string().trim().min(1, 'Name is required').max(80),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

// Used when the email doesn't exist, so login takes the same time either way (no user enumeration by timing).
let dummyHash: Promise<string> | undefined;

const publicUser = (u: { id: string; email: string; name: string }) => ({ id: u.id, email: u.email, name: u.name });

export const authRoutes: FastifyPluginAsync = async (app) => {
  const strictLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };

  app.post('/register', { config: strictLimit }, async (req, reply) => {
    const body = registerBody.parse(req.body);
    try {
      const user = await prisma.user.create({
        data: { email: body.email, name: body.name, passwordHash: await hashPassword(body.password) },
      });
      await createSession(reply, user.id);
      return reply.status(201).send({ user: publicUser(user) });
    } catch (err) {
      if (isUniqueViolation(err)) throw new HttpError(409, 'An account with this email already exists');
      throw err;
    }
  });

  app.post('/login', { config: strictLimit }, async (req, reply) => {
    const body = loginBody.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (!user) {
      dummyHash ??= hashPassword('timing-equalizer-password');
      await verifyPassword(body.password, await dummyHash);
      throw new HttpError(401, 'Invalid email or password');
    }
    if (!(await verifyPassword(body.password, user.passwordHash))) {
      throw new HttpError(401, 'Invalid email or password');
    }
    await createSession(reply, user.id);
    return { user: publicUser(user) };
  });

  app.post('/logout', async (req, reply) => {
    await destroySession(req, reply);
    return reply.status(204).send();
  });

  app.get('/me', { preHandler: requireAuth }, async (req) => ({ user: req.user }));
};
