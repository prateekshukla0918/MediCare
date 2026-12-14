import { Router, Response } from 'express';
import { enqueueAppointmentReminder } from '../modules/events/outbox';
import prisma from '../prisma';
import { advanceAppointment, beforeVisit } from '../modules/appointments/lifecycle';
import { verifiedDoctor } from '../modules/clinical/access';
import { HttpError } from '../http/errors';
import { resolveClinicSlot, translateSlotConflict } from '../modules/appointments/schedule';
import { findBookingConflict } from '../modules/appointments/booking.repository';
import { createAppointment } from '../modules/appointments/booking.controller';
import { authenticateToken, AuthRequest } from '../middleware/auth';

const router = Router();

// List appointments (role-scoped)
router.get('/', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { status, role } = req.query;
    const userRole = req.user!.role;
    const where: any = { status: { not: 'HELD' } };

    if (status && status !== 'ALL') {
      where.status = status === 'HELD' ? { in: [] } : String(status);
    }

    if (userRole === 'PATIENT') {
      const patient = await prisma.patientProfile.findUnique({
        where: { userId: req.user!.id },
      });
      if (!patient) {
        res.status(404).json({ error: 'Patient profile not found' });
        return;
      }
      where.patientId = patient.id;
    } else if (userRole === 'DOCTOR') {
      const doctor = await prisma.doctorProfile.findUnique({
        where: { userId: req.user!.id },
      });
      if (!doctor) {
        res.status(404).json({ error: 'Doctor profile not found' });
        return;
      }
      where.doctorId = doctor.id;
      if (doctor.verificationStatus !== 'VERIFIED') {
        res.json({ appointments: [] });
        return;
      }
    }
    // If ADMIN, sees all appointments

    const appointments = await prisma.appointment.findMany({
      where,
      orderBy: { dateTime: 'desc' },
      include: {
        patient: {
          include: {
            user: {
              select: { id: true, name: true, email: true, phone: true, avatar: true },
            },
          },
        },
        doctor: {
          include: {
            user: {
              select: { id: true, name: true, email: true, avatar: true },
            },
          },
        },
        consultation: {
          select: { id: true, status: true, clinicalNotes: true, diagnosis: true },
        },
      },
    });

    if (userRole === 'ADMIN') {
      res.json({ appointments: appointments.map(({ patient, doctor, consultation, symptoms: _symptoms, cancelReason: _reason, ...row }) => ({
        ...row, patient: { id: patient.id, user: { name: patient.user.name } },
        doctor: { id: doctor.id, specialization: doctor.specialization, user: { name: doctor.user.name } },
        consultation: consultation ? { id: consultation.id, status: consultation.status } : null,
      })) });
      return;
    }
    res.json({ appointments });
  } catch (err) {
    console.error('Error fetching appointments:', { type: err instanceof Error ? err.name : 'Unknown' });
    res.status(500).json({ error: 'Failed to retrieve appointments' });
  }
});

// Get single appointment details
router.get('/:id', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id: req.params.id, status: { not: 'HELD' } },
      include: {
        patient: {
          include: {
            user: {
              select: { id: true, name: true, email: true, phone: true, avatar: true },
            },

          },
        },
        doctor: {
          include: {
            user: {
              select: { id: true, name: true, email: true, avatar: true },
            },
          },
        },
        consultation: {
          include: {
            prescriptions: {
              include: { items: true },
            },
            followUps: true,
          },
        },
      },
    });

    if (!appointment) {
      res.status(404).json({ error: 'Appointment not found' });
      return;
    }

    // Role-based record protection
    const userRole = req.user!.role;
    if (userRole === 'PATIENT' && appointment.patient.userId !== req.user!.id) {
      res.status(403).json({ error: 'Unauthorized: You cannot access another patient’s appointment' });
      return;
    }
    if (userRole === 'ADMIN') {
      res.status(403).json({ error: 'Clinical visit details are unavailable for this role' });
      return;
    }
    if (userRole === 'DOCTOR' && (
      appointment.doctor.userId !== req.user!.id ||
      !await prisma.doctorProfile.findFirst({ where: verifiedDoctor(req.user!.id), select: { id: true } })
    )) {
      res.status(403).json({ error: 'Unauthorized: You cannot access an unrelated doctor’s appointment' });
      return;
    }

    res.json({ appointment });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve appointment details' });
  }
});

router.post('/', authenticateToken, createAppointment);

// Reschedule appointment (atomic release and re-reservation)
router.patch('/:id/reschedule', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { newDateTime } = req.body;
    if (typeof newDateTime !== 'string' || !newDateTime) {
      res.status(400).json({ error: 'New date and time required' });
      return;
    }

    const apptId = req.params.id;
    const appointment = await prisma.appointment.findUnique({
      where: { id: apptId },
      include: {
        patient: { select: { userId: true, user: { select: { id: true } } } },
        doctor: { select: { userId: true, timeZone: true, user: { select: { id: true } } } },
      },
    });

    if (!appointment) {
      res.status(404).json({ error: 'Appointment not found' });
      return;
    }

    if (appointment.status === 'COMPLETED') {
      res.status(400).json({ error: 'Completed appointments cannot be rescheduled' });
      return;
    }

    const isPatient = appointment.patient.userId === req.user!.id;
    const isDoctor = appointment.doctor.userId === req.user!.id;
    const isAdmin = req.user!.role === 'ADMIN';

    if (!isPatient && !isDoctor && !isAdmin) {
      res.status(403).json({ error: 'Unauthorized to reschedule this appointment' });
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const slot = await resolveClinicSlot(tx, appointment.doctorId, newDateTime, appointment.doctor.timeZone);
      const targetDate = slot.start;
      if (await findBookingConflict(tx, appointment.doctorId, slot.start, slot.blockedUntil, apptId)) {
        throw new HttpError(409, 'The chosen new time slot is no longer available.');
      }

      const resched = await advanceAppointment(tx, appointment, beforeVisit, {
        dateTime: targetDate,
        endTime: slot.end,
        blockedUntil: slot.blockedUntil,
        status: 'CONFIRMED',
      });

      await enqueueAppointmentReminder(tx, resched);

      // Notify the other party
      const notifyUserId = isPatient ? appointment.doctor.user.id : appointment.patient.user.id;
      await tx.notification.create({
        data: {
          userId: notifyUserId,
          title: 'Appointment Rescheduled',
          message: `Appointment ${appointment.referenceId} was rescheduled to ${targetDate.toLocaleDateString()} at ${targetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} by ${req.user!.name}.`,
          type: 'APPOINTMENT',
          link: isPatient ? '/doctor/appointments' : '/patient/appointments',
        },
      });

      // Audit log
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.name,
          action: 'RESCHEDULE_APPOINTMENT',
          resource: 'Appointment',
          resourceId: apptId,
          details: `Rescheduled from ${appointment.dateTime.toISOString()} to ${targetDate.toISOString()}`,
        },
      });

      return resched;
    });

    res.json({ message: 'Appointment rescheduled successfully', appointment: updated });
  } catch (error) {
    translateSlotConflict(error);
  }
});

// Cancel appointment
router.patch('/:id/cancel', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { reason } = req.body;
    const apptId = req.params.id;

    const appointment = await prisma.appointment.findUnique({
      where: { id: apptId },
      include: {
        patient: { select: { userId: true, user: { select: { id: true } } } },
        doctor: { select: { userId: true, timeZone: true, user: { select: { id: true } } } },
      },
    });

    if (!appointment) {
      res.status(404).json({ error: 'Appointment not found' });
      return;
    }

    if (appointment.status === 'COMPLETED') {
      res.status(400).json({ error: 'Cannot cancel an already completed appointment' });
      return;
    }

    const isPatient = appointment.patient.userId === req.user!.id;
    const isDoctor = appointment.doctor.userId === req.user!.id;
    const isAdmin = req.user!.role === 'ADMIN';

    if (!isPatient && !isDoctor && !isAdmin) {
      res.status(403).json({ error: 'Unauthorized to cancel this appointment' });
      return;
    }

    const cancelledBy = isPatient ? 'Patient' : isDoctor ? 'Doctor' : 'Administrator';

    const updated = await prisma.$transaction(async (tx) => {
      if (appointment.status === 'CANCELLED') return tx.appointment.findUniqueOrThrow({ where: { id: apptId } });
      const appt = await advanceAppointment(tx, appointment, beforeVisit, {
        status: 'CANCELLED',
        cancelReason: typeof reason === 'string' ? reason.slice(0, 1000) : 'Cancelled by user',
        cancelledBy,
      });
      await tx.outboxEvent.create({ data: { kind: 'WAITLIST_RELEASED', resourceId: appt.id, dueAt: new Date() } });
      await tx.consultation.updateMany({
        where: { appointmentId: apptId, status: 'SCHEDULED' },
        data: { status: 'CANCELLED' },
      });

      // Notify other party
      const notifyUserId = isPatient ? appointment.doctor.user.id : appointment.patient.user.id;
      await tx.notification.create({
        data: {
          userId: notifyUserId,
          title: 'Appointment Cancelled',
          message: `Appointment ${appointment.referenceId} was cancelled by ${req.user!.name}.`,
          type: 'APPOINTMENT',
          link: isPatient ? '/doctor/appointments' : '/patient/appointments',
        },
      });

      // Audit log
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.name,
          action: 'CANCEL_APPOINTMENT',
          resource: 'Appointment',
          resourceId: apptId,
          details: `Cancelled by ${cancelledBy}.`,
        },
      });

      return appt;
    });

    res.json({ message: 'Appointment cancelled successfully', appointment: updated });
  } catch (error) {
    translateSlotConflict(error);
  }
});

export default router;
