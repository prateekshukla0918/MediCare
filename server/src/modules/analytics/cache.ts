import { createHash } from 'node:crypto';
import { RequestHandler } from 'express';
import IORedis from 'ioredis';
import { Counter } from 'prom-client';
import { registry } from '../../ops/telemetry';

const cacheEvents = new Counter({
  name: 'mediconnect_analytics_cache_total', help: 'Analytics cache decisions', labelNames: ['result'],
  registers: [registry],
});

const versionKey = 'mediconnect:analytics:version';
const url = process.env.ANALYTICS_REDIS_URL ?? process.env.REDIS_URL;
const cache = url ? new IORedis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 250 }) : null;
cache?.on('error', () => {});

export async function cachedAnalytics<T>(actorId: string, endpoint: string, filters: object, load: () => Promise<T>) {
  if (!cache || cache.status !== 'ready') {
    cacheEvents.inc({ result: 'fallback' });
    return load();
  }
  let key: string;
  try {
    const version = await cache.get(versionKey) ?? '0';
    const scope = createHash('sha256').update(JSON.stringify([actorId, endpoint, filters])).digest('hex');
    key = `mediconnect:analytics:${version}:${scope}`;
    const found = await cache.get(key);
    if (found !== null) {
      const value = JSON.parse(found) as T;
      cacheEvents.inc({ result: 'hit' });
      return value;
    }
  } catch {
    cacheEvents.inc({ result: 'fallback' });
    return load();
  }
  cacheEvents.inc({ result: 'miss' });
  const value = await load();
  await cache.set(key, JSON.stringify(value), 'EX', 30).catch(() => {});
  return value;
}

export const invalidateAnalyticsOnWrite: RequestHandler = (req, res, next) => {
  if (cache && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      /^\/api\/(auth\/register|admin\/doctors|appointments|consultations|doctors|waitlist)(\/|$)/.test(req.path)) {
    res.once('finish', () => {
      if (res.statusCode < 300 && cache.status === 'ready') {
        void cache.incr(versionKey).catch(() => {});
      }
    });
  }
  next();
};

export function disconnectAnalyticsCache() {
  cache?.disconnect();
}
