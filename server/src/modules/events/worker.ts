import 'dotenv/config';
import { stopTracing, traceWorker } from '../../ops/tracing';
import { setTimeout as delay } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { processMemoryEvent } from '../memory/repository';
import { processSoapEvent } from '../copilot/soap';
import { processAudioEvent } from '../copilot/transcription';
import prisma from '../../prisma';
import { notificationChannel } from './redis';
import { consumeOutboxEvent, publishOutboxBatch } from './outbox';

export const queueName = 'mediconnect-outbox';

async function main() {
  const url = process.env.REDIS_URL;
  if (!url) throw new Error('REDIS_URL is required for the background worker');
  const producer = new IORedis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  const subscriber = new IORedis(url, { maxRetriesPerRequest: null });
  const onConnectionError = () => console.error('Background queue connection unavailable');
  producer.on('error', onConnectionError);
  subscriber.on('error', onConnectionError);
  const queue = new Queue<{ eventId: string }>(queueName, { connection: producer });
  const worker = new Worker<{ eventId: string }>(queueName, ({ data }) => traceWorker(async () => {
    if (await processAudioEvent(data.eventId) || await processSoapEvent(data.eventId) || await processMemoryEvent(data.eventId)) return;
    const notification = await consumeOutboxEvent(data.eventId);
    if (notification) {
      await producer.publish(notificationChannel, JSON.stringify({
        userId: notification.userId, notificationId: notification.id,
      })).catch(() => console.error('Notification fanout deferred to history'));
    }
  }), {
    connection: subscriber,
    concurrency: 4,
  });
  queue.on('error', onConnectionError);
  worker.on('error', onConnectionError);
  worker.on('failed', (job) => {
    console.error('Background job attempt failed', { jobId: job?.id, attempts: job?.attemptsMade });
    if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void prisma.outboxEvent.findUnique({ where: { id: job.data.eventId } }).then((event) =>
        event?.kind === 'SOAP_DRAFT'
          ? prisma.soapDraft.updateMany({ where: { id: event.resourceId, status: 'PENDING' }, data: { status: 'FAILED' } })
          : undefined
      ).catch(() => console.error('Failed to reconcile background job state'));
    }
  });

  let quitting = false;
  process.once('SIGTERM', () => { quitting = true; });
  process.once('SIGINT', () => { quitting = true; });

  try {
    while (!quitting) {
      try {
        await publishOutboxBatch((eventId, date) => queue.add('deliver', { eventId }, {
          jobId: eventId,
          delay: Math.max(0, date.getTime() - Date.now()),
          attempts: 5,
          backoff: { type: 'exponential', delay: 2000 },
        }));
      } catch {
        console.error('Outbox relay deferred publication');
      }
      if (!quitting) await delay(1000);
    }
  } finally {
    await worker.close();
    await queue.close();
    producer.disconnect();
    subscriber.disconnect();
    await Promise.allSettled([prisma.$disconnect(), stopTracing()]);
  }
}

void main().catch(() => {
  console.error('Background worker could not start');
  process.exitCode = 1;
});
