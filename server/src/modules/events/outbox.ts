import { Prisma } from '@prisma/client';
import { expireWaitlistOffer, offerReleasedSlot } from '../waitlist/offers';
import { removeDocument, storedKey } from '../records/documents';
import prisma from '../../prisma';

const minute = 60000;

export function enqueueAppointmentReminder(tx: Prisma.TransactionClient, appointment: { id: string; version: number; dateTime: Date }) {
  return tx.outboxEvent.create({
    data: {
      kind: 'APPOINTMENT_REMINDER', resourceId: appointment.id, revision: appointment.version,
      dueAt: new Date(appointment.dateTime.getTime() - 60 * minute),
    },
  });
}

export function enqueueFollowUpReminder(tx: Prisma.TransactionClient, followUp: { id: string; recommendedDate: Date }) {
  return tx.outboxEvent.create({
    data: {
      kind: 'FOLLOW_UP_REMINDER', resourceId: followUp.id,
      dueAt: new Date(followUp.recommendedDate.getTime() - 24 * 60 * minute),
    },
  });
}

export async function consumeOutboxEvent(eventId: string, db = prisma) {
  try {
    return await db.$transaction(async (tx) => {
      const event = await tx.outboxEvent.findUnique({ where: { id: eventId }, include: { processed: true } });
      if (!event || event.processed) return;
      await tx.processedEvent.create({ data: { eventId } });

      if (event.kind === 'APPOINTMENT_REMINDER') {
        const appointment = await tx.appointment.findFirst({
          where: { id: event.resourceId, version: event.revision ?? undefined, status: 'CONFIRMED', dateTime: { gt: new Date() } },
          select: { patient: { select: { userId: true } } },
        });
        if (appointment) {
          return tx.notification.create({ data: {
            userId: appointment.patient.userId, type: 'APPOINTMENT', title: 'Upcoming Appointment',
            message: 'You have an upcoming appointment. Open your portal to view the details.', link: '/patient/appointments',
          } });
        }
        return;
      }

      if (event.kind === 'FOLLOW_UP_REMINDER') {
        const followUp = await tx.followUp.findFirst({
          where: { id: event.resourceId, status: { in: ['PENDING', 'SCHEDULED'] } },
          select: { patient: { select: { userId: true } } },
        });
        if (followUp) {
          return tx.notification.create({ data: {
            userId: followUp.patient.userId, type: 'FOLLOW_UP', title: 'Upcoming Follow-Up',
            message: 'You have a recommended follow-up. Open your portal to review it.', link: '/patient/follow-ups',
          } });
        }
        return;
      }

      if (event.kind === 'DOCUMENT_PURGE') {
        const key = storedKey(event.resourceId);
        if (!key) throw new Error('Invalid document cleanup reference');
        await removeDocument(key);
        return;
      }
      if (event.kind === 'WAITLIST_RELEASED') return offerReleasedSlot(tx, event.resourceId);
      if (event.kind === 'WAITLIST_EXPIRED') return expireWaitlistOffer(tx, event.resourceId);
      throw new Error('Unknown outbox event type');
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' &&
        await db.processedEvent.findUnique({ where: { eventId } })) return;
    throw error;
  }
}

export async function publishOutboxBatch(
  enqueue: (eventId: string, dueAt: Date) => Promise<unknown>,
  db = prisma,
) {
  const pending = await db.outboxEvent.findMany({
    where: { publishedAt: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 50,
  });
  for (const event of pending) {
    await enqueue(event.id, event.dueAt);
    await db.outboxEvent.updateMany({
      where: { id: event.id, publishedAt: null },
      data: { publishedAt: new Date() },
    });
  }
  return pending.length;
}
