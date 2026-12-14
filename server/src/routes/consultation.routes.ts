import { refreshMemoryAfterChange } from '../modules/memory/events';
import { createHmac } from 'node:crypto';
import { Router, Response } from 'express';
import { z } from 'zod';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';
import { careAppointment, clinicalParticipant, verifiedDoctor } from '../modules/clinical/access';
import { advanceAppointment, beforeVisit } from '../modules/appointments/lifecycle';
import reviewRoutes from '../modules/copilot/review.routes';
import captureRoutes from '../modules/copilot/capture.routes';
import { readChat } from '../modules/consultations/chat';
import { HttpError } from '../http/errors';

const router = Router();
router.use('/:appointmentId/capture', captureRoutes);
router.use('/:appointmentId/soap', reviewRoutes);

const notesInput = z.object({
  clinicalNotes: z.string().max(20000).optional(),
  diagnosis: z.string().max(2000).optional(),
});

router.get('/:appointmentId/messages', authenticateToken, async (req: AuthRequest, res: Response) => {
  const after = z.coerce.number().int().nonnegative().max(2147483647).optional().parse(req.query.after);
  const result = await readChat(req.params.appointmentId, req.user!, after);
  res.set('Cache-Control', 'no-store').json(result);
});

router.get('/:appointmentId/ice', authenticateToken, async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const appointment = await prisma.appointment.findFirst({
    where: { AND: [{ id: req.params.appointmentId, status: 'IN_PROGRESS' }, clinicalParticipant(actor)] },
    select: { id: true },
  });
  if (!appointment) throw new HttpError(404, 'Active consultation is unavailable');
  const stun = process.env.STUN_URLS?.split(',').map((url) => url.trim()).filter((url) => /^stuns?:/.test(url));
  const turn = process.env.TURN_URLS?.split(',').map((url) => url.trim()).filter((url) => /^turns?:/.test(url));
  const secret = process.env.TURN_SECRET;
  const iceServers: { urls: string[]; username?: string; credential?: string }[] = [];
  if (stun?.length) iceServers.push({ urls: stun });
  if (turn?.length && secret) {
    const username = `${Math.floor(Date.now() / 1000) + 3600}:${actor.id}`;
    iceServers.push({ urls: turn, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
  }
  const iceTransportPolicy = process.env.TURN_RELAY_ONLY === 'true' ? 'relay' : 'all';
  if (iceTransportPolicy === 'relay' && !iceServers.some((server) => server.credential)) {
    throw new HttpError(503, 'TURN relay is unavailable');
  }
  res.set('Cache-Control', 'no-store').json({ iceServers, iceTransportPolicy });
});

router.post('/:appointmentId/start', authenticateToken, async (req: AuthRequest, res: Response) => {
  const result = await prisma.$transaction(async (tx) => {
    const appointment = await tx.appointment.findFirst({
      where: { AND: [{ id: req.params.appointmentId }, clinicalParticipant(req.user!)] },
      include: {
        patient: { select: { id: true, userId: true, user: { select: { name: true } } } },
        doctor: { select: { id: true, userId: true, specialization: true, qualifications: true, user: { select: { name: true } } } },
        consultation: true,
      },
    });
    if (!appointment) throw new HttpError(404, 'Appointment not found');
    if (['IN_PROGRESS', 'COMPLETED'].includes(appointment.status) && appointment.consultation) {
      return { appointment, consultation: appointment.consultation };
    }

    const started = await advanceAppointment(tx, appointment, beforeVisit, { status: 'IN_PROGRESS' });
    const consultation = await tx.consultation.upsert({
      where: { appointmentId: appointment.id },
      update: { status: 'IN_PROGRESS', startedAt: appointment.consultation?.startedAt ?? new Date() },
      create: {
        appointmentId: appointment.id, doctorId: appointment.doctorId, patientId: appointment.patientId,
        status: 'IN_PROGRESS', startedAt: new Date(),
      },
    });
    return { appointment: { ...appointment, ...started, consultation }, consultation };
  });
  res.json({ message: 'Consultation active', ...result });
});

router.patch('/:id/notes', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response) => {
  const notes = notesInput.parse(req.body ?? {});
  const consultation = await prisma.$transaction(async (tx) => {
    const updated = await tx.consultation.updateMany({
      where: {
        id: req.params.id, status: 'IN_PROGRESS', doctor: verifiedDoctor(req.user!.id),
        appointment: { ...careAppointment, status: 'IN_PROGRESS', doctor: verifiedDoctor(req.user!.id) },
      },
      data: notes,
    });
    if (!updated.count) throw new HttpError(409, 'Consultation notes cannot be updated');
    return tx.consultation.findUniqueOrThrow({ where: { id: req.params.id } });
  });
  res.json({ consultation, message: 'Consultation notes updated' });
});

router.post('/:appointmentId/end', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response) => {
  const notes = notesInput.parse(req.body ?? {});
  const actor = req.user!;
  const result = await prisma.$transaction(async (tx) => {
    const appointment = await tx.appointment.findFirst({
      where: { AND: [{ id: req.params.appointmentId }, clinicalParticipant(actor)] },
      include: { patient: { select: { userId: true } }, consultation: true },
    });
    if (!appointment) throw new HttpError(404, 'Appointment not found');
    if (appointment.status === 'COMPLETED' && appointment.consultation?.status === 'COMPLETED') {
      const { patient: _patient, consultation, ...completed } = appointment;
      return { appointment: completed, consultation };
    }
    if (appointment.consultation?.status !== 'IN_PROGRESS') {
      throw new HttpError(409, 'Start the consultation before ending it');
    }
    const updated = await advanceAppointment(tx, appointment, ['IN_PROGRESS'], { status: 'COMPLETED' });
    const consultation = await tx.consultation.update({
      where: { appointmentId: appointment.id },
      data: { ...notes, status: 'COMPLETED', endedAt: new Date() },
    });

    await tx.notification.create({
      data: {
        userId: appointment.patient.userId,
        title: 'Consultation Completed',
        message: `Your consultation with ${actor.name} has concluded. Visit your portal for next steps.`,
        type: 'APPOINTMENT',
        link: '/patient/appointments',
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id, actorName: actor.name, action: 'COMPLETE_CONSULTATION',
        resource: 'Consultation', resourceId: consultation.id,
        details: `Completed appointment ${appointment.referenceId}`,
      },
    });
    await refreshMemoryAfterChange(tx, updated.patientId);
    return { appointment: updated, consultation };
  });
  res.json({ message: 'Consultation successfully ended and saved', ...result });
});

export default router;
