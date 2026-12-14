import { Prisma } from '@prisma/client';
import { activeAppointmentStatuses } from './schedule';

export function findBookingConflict(tx: Prisma.TransactionClient, doctorId: string, start: Date, end: Date, ignoreAppointmentId?: string) {
  return tx.appointment.findFirst({
    where: {
      doctorId,
      status: { in: activeAppointmentStatuses },
      ...(ignoreAppointmentId ? { id: { not: ignoreAppointmentId } } : {}),
      dateTime: { lt: end },
      OR: [{ blockedUntil: { gt: start } }, { blockedUntil: null, endTime: { gt: start } }],
    },
    select: { id: true },
  });
}
