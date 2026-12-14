import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { findBookingConflict } from '../appointments/booking.repository';
import { advanceAppointment } from '../appointments/lifecycle';

export async function offerReleasedSlot(tx: Prisma.TransactionClient, appointmentId: string) {
  const released = await tx.appointment.findFirst({
    where: { id: appointmentId, status: 'CANCELLED', dateTime: { gt: new Date() }, doctor: { verificationStatus: 'VERIFIED' } },
  });
  if (!released) return;
  const blockedUntil = released.blockedUntil ?? released.endTime;
  if (await findBookingConflict(tx, released.doctorId, released.dateTime, blockedUntil)) return;
  const candidate = await tx.waitlistEntry.findFirst({
    where: {
      doctorId: released.doctorId, status: 'PENDING',
      earliest: { lte: released.dateTime }, latest: { gte: released.dateTime },
      patient: { user: { status: 'ACTIVE' } },
    },
    include: { patient: { select: { userId: true } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!candidate) return;
  const assigned = await tx.waitlistEntry.updateMany({
    where: { id: candidate.id, status: 'PENDING' }, data: { status: 'OFFERED' },
  });
  if (!assigned.count) throw new Error('Waitlist candidate changed during assignment');

  const hold = await tx.appointment.create({
    data: {
      referenceId: `WAIT-${randomUUID()}`, patientId: candidate.patientId, doctorId: candidate.doctorId,
      dateTime: released.dateTime, endTime: released.endTime, blockedUntil,
      consultationType: released.consultationType, status: 'HELD',
    },
  });
  const expiresAt = new Date(Math.min(Date.now() + 15 * 60000, hold.dateTime.getTime()));
  const offer = await tx.waitlistOffer.create({
    data: { entryId: candidate.id, appointmentId: hold.id, expiresAt },
  });
  await tx.outboxEvent.create({
    data: { kind: 'WAITLIST_EXPIRED', resourceId: offer.id, dueAt: expiresAt },
  });
  return tx.notification.create({
    data: {
      userId: candidate.patient.userId, type: 'APPOINTMENT', title: 'Waitlist slot available',
      message: 'A slot opened for your waitlist request. Open My Appointments to claim it before it expires.',
      link: '/patient/appointments',
    },
  });
}

export async function releaseWaitlistOffer(
  tx: Prisma.TransactionClient,
  offer: { id: string; entryId: string; appointment: { id: string; status: string; version: number } },
  state: 'EXPIRED' | 'DECLINED',
) {
  await advanceAppointment(tx, offer.appointment, ['HELD'], { status: 'CANCELLED' });
  await tx.waitlistOffer.update({ where: { id: offer.id }, data: { status: state } });
  await tx.waitlistEntry.update({ where: { id: offer.entryId }, data: { status: state } });
  await tx.outboxEvent.create({
    data: { kind: 'WAITLIST_RELEASED', resourceId: offer.appointment.id, dueAt: new Date() },
  });
}

export async function expireWaitlistOffer(tx: Prisma.TransactionClient, offerId: string) {
  const offer = await tx.waitlistOffer.findFirst({
    where: { id: offerId, status: 'OPEN', expiresAt: { lte: new Date() } },
    include: { appointment: true },
  });
  if (offer) await releaseWaitlistOffer(tx, offer, 'EXPIRED');
}
