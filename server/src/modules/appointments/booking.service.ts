import { createHash } from 'node:crypto';
import { enqueueAppointmentReminder } from '../events/outbox';
import { HttpError } from '../../http/errors';
import { AuthRequest } from '../../middleware/auth';
import prisma from '../../prisma';
import { findBookingConflict } from './booking.repository';
import { resolveClinicSlot, translateSlotConflict } from './schedule';
import { BookingInput } from './booking.schema';

export async function bookAppointment(actor: NonNullable<AuthRequest['user']>, data: BookingInput, requestKey?: string) {
  if (actor.role !== 'PATIENT') throw new HttpError(400, 'Only registered patients can book consultations');
  const digest = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const where = requestKey ? { userId_key: { userId: actor.id, key: requestKey } } : undefined;
  const replay = (stored: { digest: string; response: string }) => {
    if (stored.digest !== digest) throw new HttpError(409, 'This booking key was already used with different details');
    return JSON.parse(stored.response) as Awaited<ReturnType<typeof prisma.appointment.findUniqueOrThrow>>;
  };

  try {
    return await prisma.$transaction(async (tx) => {
      if (where) {
        const stored = await tx.bookingRequest.findUnique({ where });
        if (stored) return replay(stored);
      }
      const doctor = await tx.doctorProfile.findFirst({
        where: { id: data.doctorId, verificationStatus: 'VERIFIED' },
        select: { userId: true, timeZone: true, user: { select: { name: true } } },
      });
      if (!doctor) throw new HttpError(400, 'Selected doctor is not available for bookings');

      const { start: apptDateTime, end: apptEndTime, blockedUntil } = await resolveClinicSlot(tx, data.doctorId, data.dateTime, doctor.timeZone);
      if (await findBookingConflict(tx, data.doctorId, apptDateTime, blockedUntil)) {
        throw new HttpError(409, 'This time slot was just booked by another patient. Please select another slot.');
      }
      const patient = await tx.patientProfile.upsert({
        where: { userId: actor.id },
        update: {},
        create: { userId: actor.id },
        select: { id: true },
      });

      const referenceId = `APT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;

      const newAppointment = await tx.appointment.create({
        data: {
          referenceId,
          patientId: patient.id,
          doctorId: data.doctorId,
          dateTime: apptDateTime,
          endTime: apptEndTime,
          blockedUntil,
          status: 'CONFIRMED',
          consultationType: data.consultationType,
          symptoms: data.symptoms,
        },
      });

      // Create linked consultation entry
      await tx.consultation.create({
        data: {
          appointmentId: newAppointment.id,
          doctorId: data.doctorId,
          patientId: patient.id,
          status: 'SCHEDULED',
        },
      });

      // Notification for Doctor
      await tx.notification.create({
        data: {
          userId: doctor.userId,
          title: 'New Appointment Booked',
          message: `${actor.name} booked an appointment for ${apptDateTime.toLocaleDateString()} at ${apptDateTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
          type: 'APPOINTMENT',
          link: '/doctor/calendar',
        },
      });

      // Notification for Patient
      await tx.notification.create({
        data: {
          userId: actor.id,
          title: 'Appointment Confirmed',
          message: `Your appointment with ${doctor.user.name} is confirmed for ${apptDateTime.toLocaleDateString()} at ${apptDateTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
          type: 'APPOINTMENT',
          link: '/patient/appointments',
        },
      });

      // Audit Log
      await tx.auditLog.create({
        data: {
          actorId: actor.id,
          actorName: actor.name,
          action: 'BOOK_APPOINTMENT',
          resource: 'Appointment',
          resourceId: newAppointment.id,
          details: `Booked appointment ${referenceId} with ${doctor.user.name}.`,
        },
      });

      await enqueueAppointmentReminder(tx, newAppointment);
      if (where) {
        await tx.bookingRequest.create({
          data: { ...where.userId_key, digest, response: JSON.stringify(newAppointment) },
        });
      }
      return newAppointment;
    });
  } catch (error) {
    if (where) {
      const stored = await prisma.bookingRequest.findUnique({ where });
      if (stored) return replay(stored);
    }
    translateSlotConflict(error);
  }
}
