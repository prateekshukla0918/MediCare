import IORedis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server } from 'socket.io';
import { z } from 'zod';
import prisma from '../../prisma';
import { isSessionActive } from '../identity/session';

export const notificationChannel = 'mediconnect:notification-ready';
const signal = z.object({ userId: z.string(), notificationId: z.string() });
const session = z.object({ sub: z.string(), jti: z.string(), exp: z.number() });

export function connectSocketRedis(io: Server, url: string) {
  const publisher = new IORedis(url);
  const subscriber = publisher.duplicate();
  const notifications = publisher.duplicate();
  const warn = () => console.error('Socket Redis connection unavailable');
  publisher.on('error', warn);
  subscriber.on('error', warn);
  notifications.on('error', warn);

  let attached = false;
  function attachAdapter() {
    if (attached || publisher.status !== 'ready' || subscriber.status !== 'ready') return;
    // Preserve rooms for clients that connected while Redis was starting.
    const adapter = createAdapter(publisher, subscriber, { requestsTimeout: 2000 });
    const namespace = io.of('/');
    const previous = namespace.adapter;
    const next = adapter(namespace);
    next.rooms = previous.rooms;
    next.sids = previous.sids;
    namespace.adapter = next;
    attached = true;
    console.log('Redis Socket.IO adapter active');
  }
  publisher.on('ready', attachAdapter);
  subscriber.on('ready', attachAdapter);

  notifications.on('message', async (_channel, data) => {
    try {
      const parsed = signal.parse(JSON.parse(data));
      const notification = await prisma.notification.findFirst({
        where: { id: parsed.notificationId, userId: parsed.userId },
      });
      if (!notification) return;
      const recipients = await io.local.in(`user:${parsed.userId}`).fetchSockets();
      await Promise.all(recipients.map(async (peer) => {
        const identified = session.safeParse(peer.data.identity);
        if (!identified.success) return;
        const { sub, jti, exp } = identified.data;
        if (sub === parsed.userId && exp > Date.now() / 1000 && await isSessionActive(jti, sub)) {
          peer.emit('new_notification', notification);
        }
      }));
    } catch {
      console.error('Notification fanout deferred to history');
    }
  });
  void notifications.subscribe(notificationChannel).catch(warn);
  return () => {
    publisher.disconnect();
    subscriber.disconnect();
    notifications.disconnect();
  };
}
