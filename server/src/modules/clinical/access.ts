import { Prisma } from '@prisma/client';
import { AuthRequest } from '../../middleware/auth';

type Actor = NonNullable<AuthRequest['user']>;

export const careAppointment: Prisma.AppointmentWhereInput = {
  status: { in: ['CONFIRMED', 'IN_PROGRESS', 'COMPLETED'] },
};

export function verifiedDoctor(userId: string): Prisma.DoctorProfileWhereInput {
  return { userId, verificationStatus: 'VERIFIED' };
}

export function clinicalParticipant(actor: Pick<Actor, 'role' | 'id'>) {
  if (actor.role === 'PATIENT') return { patient: { userId: actor.id } };
  if (actor.role === 'DOCTOR') return { doctor: verifiedDoctor(actor.id) };
  return { id: { in: [] as string[] } };
}

export function patientInCare(actor: Actor): Prisma.PatientProfileWhereInput {
  if (actor.role === 'PATIENT') return { userId: actor.id };
  if (actor.role === 'DOCTOR') {
    return { appointments: { some: { ...careAppointment, doctor: verifiedDoctor(actor.id) } } };
  }
  return { id: { in: [] } };
}

export async function authorizesClinicalOrder(
  tx: Prisma.TransactionClient,
  userId: string,
  patientId: string,
  consultationId?: string,
) {
  const doctor = verifiedDoctor(userId);
  if (consultationId) {
    return !!await tx.consultation.findFirst({
      where: {
        id: consultationId, patientId, doctor,
        appointment: { ...careAppointment, patientId, doctor },
      },
      select: { id: true },
    });
  }
  return !!await tx.appointment.findFirst({
    where: { ...careAppointment, patientId, doctor },
    select: { id: true },
  });
}
