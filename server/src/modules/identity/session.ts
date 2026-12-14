import { randomUUID } from 'node:crypto';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { authConfig } from '../../config/auth';
import prisma from '../../prisma';

const name = 'mediconnect_session';
const lifetime = 60 * 60 * 24;
const cookie = { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' } as const;
const claims = z.object({ sub: z.string(), jti: z.string(), exp: z.number() });

export function sessionCookie(header?: string) {
  return header?.split(';').map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function readCredential(req: Request['headers']) {
  return sessionCookie(req.cookie) ?? /^Bearer (\S+)$/i.exec(req.authorization ?? '')?.[1];
}

export async function verifySession(token: unknown) {
  if (typeof token !== 'string') return null;
  let session;
  try {
    session = claims.parse(jwt.verify(token, authConfig.jwtSecret, { algorithms: ['HS256'] }));
  } catch {
    return null;
  }
  return await isSessionActive(session.jti, session.sub) ? session : null;
}

export async function isSessionActive(id: string, userId: string) {
  return !!await prisma.authSession.findFirst({
    where: { id, userId, expiresAt: { gt: new Date() }, user: { status: { not: 'SUSPENDED' } } },
    select: { id: true },
  });
}

export async function issueSession(req: Request['headers'], res: Response, userId: string) {
  const previous = sessionCookie(req.cookie);
  const previousSession = previous ? await verifySession(previous) : null;
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + lifetime * 1000);
  await prisma.$transaction(async (tx) => {
    if (previousSession) await tx.authSession.deleteMany({ where: { id: previousSession.jti } });
    await tx.authSession.create({ data: { id, userId, expiresAt } });
  });
  const token = jwt.sign({}, authConfig.jwtSecret, { subject: userId, jwtid: id, expiresIn: lifetime });
  res.set('Cache-Control', 'no-store');
  if (req['x-mediconnect-session'] === 'cookie') {
    res.cookie(name, token, { ...cookie, maxAge: lifetime * 1000 });
    return {};
  }
  return { token };
}

export async function revokeSession(headers: Request['headers'], res: Response) {
  const session = await verifySession(readCredential(headers));
  if (session) await prisma.authSession.deleteMany({ where: { id: session.jti } });
  res.set('Cache-Control', 'no-store');
  res.clearCookie(name, cookie);
}
