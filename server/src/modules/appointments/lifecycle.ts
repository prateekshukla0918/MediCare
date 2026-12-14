import { Prisma } from '@prisma/client';
import { HttpError } from '../../http/errors';

export const beforeVisit = ['CONFIRMED', 'PENDING'];

export async function advanceAppointment(
  tx: Prisma.TransactionClient,
  current: { id: string; status: string; version: number },
  allowedStates: string[],
  changes: Prisma.AppointmentUpdateManyMutationInput,
) {
  if (!allowedStates.includes(current.status)) {
    throw new HttpError(409, 'The appointment cannot be changed in its current state');
  }
  const updated = await tx.appointment.updateMany({
    where: { id: current.id, version: current.version, status: current.status },
    data: { ...changes, version: { increment: 1 } },
  });
  if (updated.count !== 1) throw new HttpError(409, 'The appointment changed. Refresh to try again.');
  return tx.appointment.findUniqueOrThrow({ where: { id: current.id } });
}
