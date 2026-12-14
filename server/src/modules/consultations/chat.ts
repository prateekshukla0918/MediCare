import { ConsultationMessage } from '@prisma/client';
import { z } from 'zod';
import { clinicalParticipant } from '../clinical/access';
import prisma from '../../prisma';
import { AuthRequest } from '../../middleware/auth';
import { HttpError } from '../../http/errors';

export const chatInput = z.object({
  clientId: z.uuid(),
  text: z.string().trim().min(1).max(2000),
});

function publicMessage(message: ConsultationMessage) {
  return {
    id: message.id, appointmentId: message.appointmentId, clientId: message.clientId,
    sender: message.senderName, text: message.text,
    time: message.createdAt.toISOString(), isDoctor: message.senderRole === 'DOCTOR',
  };
}

type Actor = NonNullable<AuthRequest['user']>;

export async function persistChat(appointmentId: string, actor: Pick<Actor, 'id' | 'role' | 'name'>, input: z.infer<typeof chatInput>) {
  return prisma.$transaction(async (tx) => {
    // Hold the appointment row until the message commits so a later message
    // cannot overtake it and invalidate the reconnect cursor.
    const locked = await tx.appointment.updateMany({
      where: { AND: [{ id: appointmentId, status: 'IN_PROGRESS' }, clinicalParticipant(actor)] },
      data: { version: { increment: 0 } },
    });
    if (!locked.count) throw new HttpError(409, 'Chat is only available during the active consultation');
    const key = { appointmentId, senderId: actor.id, clientId: input.clientId };
    const message = await tx.consultationMessage.upsert({
      where: { appointmentId_senderId_clientId: key },
      create: { ...key, senderName: actor.name, senderRole: actor.role, text: input.text },
      update: {},
    });
    if (message.text !== input.text) throw new HttpError(409, 'This message ID was already used');
    return publicMessage(message);
  });
}

export async function readChat(appointmentId: string, actor: Actor, after?: number) {
  const appointment = await prisma.appointment.findFirst({
    where: { AND: [{ id: appointmentId, status: { in: ['IN_PROGRESS', 'COMPLETED'] } }, clinicalParticipant(actor)] },
    select: { id: true },
  });
  if (!appointment) throw new HttpError(404, 'Consultation history is unavailable');
  const rows = await prisma.consultationMessage.findMany({
    where: { appointmentId, ...(after === undefined ? {} : { id: { gt: after } }) },
    orderBy: { id: after === undefined ? 'desc' : 'asc' },
    take: 101,
  });
  const hasMore = after !== undefined && rows.length > 100;
  const page = rows.slice(0, 100);
  if (after === undefined) page.reverse();
  return { messages: page.map(publicMessage), hasMore };
}
