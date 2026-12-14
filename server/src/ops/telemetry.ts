import { SpanStatusCode } from '@opentelemetry/api';
import { startHttpSpan } from './tracing';
import prisma from '../prisma';
import { randomUUID } from 'node:crypto';
import { RequestHandler } from 'express';
import pino from 'pino';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? 'info',
  base: { service: 'mediconnect-api' },
  redact: ['authorization', 'cookie', 'headers', '*.authorization', '*.cookie', '*.password', '*.token', '*.transcript'],
});

export const registry = new Registry();
collectDefaultMetrics({ register: registry });
const requests = new Counter({
  name: 'mediconnect_http_requests_total', help: 'Handled HTTP requests', labelNames: ['module', 'method', 'status'],
  registers: [registry],
});
const duration = new Histogram({
  name: 'mediconnect_http_request_duration_seconds', help: 'HTTP request duration', labelNames: ['module', 'method', 'status'],
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5], registers: [registry],
});
new Gauge({
  name: 'mediconnect_outbox_oldest_due_seconds', help: 'Age of the oldest due unprocessed background event',
  registers: [registry],
  async collect() {
    try {
      const event = await prisma.outboxEvent.findFirst({
        where: { dueAt: { lte: new Date() }, processed: null },
        orderBy: { dueAt: 'asc' }, select: { dueAt: true },
      });
      this.set(event ? Math.max(0, (Date.now() - event.dueAt.getTime()) / 1000) : 0);
    } catch {
      this.set(NaN);
    }
  },
});

const routeGroups = new Set([
  'health', 'ready', 'auth', 'appointments', 'waitlist', 'doctors', 'consultations', 'prescriptions',
  'medical-records', 'follow-ups', 'notifications', 'admin', 'timeline', 'history',
]);

export const observeHttp: RequestHandler = (req, res, next) => {
  const id = randomUUID();
  const end = duration.startTimer();
  const segment = req.path.split('/')[2] ?? '';
  const module = routeGroups.has(segment) ? segment : 'other';
  const span = startHttpSpan(module, req.method);
  const traceId = span?.spanContext().traceId;
  res.setHeader('X-Request-Id', id);
  res.once('close', () => {
    if (!res.writableFinished && span) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
  });
  res.once('finish', () => {
    const labels = { module, method: req.method, status: String(res.statusCode) };
    requests.inc(labels);
    const elapsed = end(labels);
    span?.setAttribute('http.response.status_code', res.statusCode);
    if (res.statusCode >= 500) span?.setStatus({ code: SpanStatusCode.ERROR });
    span?.end();
    if (res.statusCode >= 500) logger.error({ id, traceId, ...labels, elapsed }, 'HTTP request failed');
    else logger.info({ id, traceId, ...labels, elapsed }, 'HTTP request complete');
  });
  next();
};
