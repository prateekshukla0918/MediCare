import { createHmac } from 'node:crypto';
import IORedis from 'ioredis';
import { authConfig } from '../../config/auth';
import { RequestHandler } from 'express';
import { sessionCookie } from './session';

const allowedOrigins = new Set(
  (process.env.APP_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',').map((origin) => origin.trim()).filter(Boolean),
);

export function isAllowedOrigin(origin: string) {
  return allowedOrigins.has(origin);
}

export const protectRequestOrigin: RequestHandler = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const usesCookie = sessionCookie(req.headers.cookie) || req.get('x-mediconnect-session') === 'cookie';
  if ((origin && !isAllowedOrigin(origin)) || (usesCookie && !origin)) {
    res.status(403).json({ error: 'Request origin is not allowed' });
    return;
  }
  next();
};

const windowMs = 60_000;
const limit = 30;
const maxEntries = 10_000;
const attempts = new Map<string, { expiresAt: number; count: number }>();

function localAttempt(address: string) {
  const now = Date.now();
  let entry = attempts.get(address);
  if (!entry || entry.expiresAt <= now) {
    if (attempts.size >= maxEntries) {
      for (const [key, value] of attempts) if (value.expiresAt <= now) attempts.delete(key);
    }
    if (attempts.size < maxEntries || attempts.has(address)) {
      entry = { expiresAt: now + windowMs, count: 0 };
      attempts.set(address, entry);
    }
  }
  if (!entry || entry.count >= limit) return Math.max(1, Math.ceil(((entry?.expiresAt ?? now + windowMs) - now) / 1000));
  entry.count++;
  return 0;
}

const limiter = process.env.REDIS_URL
  ? new IORedis(process.env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 0, commandTimeout: 250 })
  : undefined;
limiter?.on('error', () => {});

const incrementWindow = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

export const limitAuthentication: RequestHandler = async (req, res, next) => {
  const address = req.ip ?? 'unknown';
  // Enforce the local window even if Redis disconnects mid-window.
  let retry = localAttempt(address);
  if (!retry && limiter?.status === 'ready') {
    const digest = createHmac('sha256', authConfig.jwtSecret).update(address).digest('hex');
    try {
      const [count, ttl] = await limiter.eval(incrementWindow, 1, `mediconnect:auth-limit:${digest}`, windowMs) as [number, number];
      if (count > limit) retry = Math.max(1, Math.ceil(ttl / 1000));
    } catch {
      // The local window remains active while the shared limiter reconnects.
    }
  }
  if (retry) {
    res.set('Retry-After', String(retry));
    res.status(429).json({ error: 'Too many authentication requests' });
    return;
  }
  next();
};

export function disconnectAuthLimiter() {
  limiter?.disconnect();
}
