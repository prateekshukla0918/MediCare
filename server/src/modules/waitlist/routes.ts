import { Temporal } from '@js-temporal/polyfill';
import { Router, Response } from 'express';
import { z } from 'zod';
import { authenticateToken, AuthRequest, requireRole } from '../../middleware/auth';
import { HttpError } from '../../http/errors';
import prisma from '../../prisma';
import { advanceAppointment } from '../appointments/lifecycle';
import { enqueueAppointmentReminder } from '../events/outbox';
import { releaseWaitlistOffer } from './offers';

const router = Router();

router.use(authenticateToken, requireRole(['PATIENT']));

const requestedWindow = z.object({ doctorId: z.string().min(1) }).and(z.union([
  z.object({ date: z.iso.date() }),
  z.object({ earliest: z.iso.datetime(), latest: z.iso.datetime() }),
]));

router.get('/', async (req: AuthRequest, res: Response) => {
  const entries = await prisma.waitlistEntry.findMany({
    where: { patient: { userId: req.user!.id } },
    include: {
      doctor: { select: { user: { select: { name: true } }, timeZone: true } },
      offers: {
        where: { status: 'OPEN', expiresAt: { gt: new Date() } },
        include: { appointment: { select: { dateTime: true } } },
      },
    },
    orderBy: { createdAt: 'desc' },
  });
  res.set('Cache-Control', 'no-store').json({ entries });
});

router.post('/', async (req: AuthRequest, res: Response) => {
  const input = requestedWindow.parse(req.body);
  const patientId = req.user!.patientProfileId;
  if (!patientId) throw new HttpError(403, 'Patient profile is unavailable');
  const entry = await prisma.$transaction(async (tx) => {
    const doctor = await tx.doctorProfile.findFirst({
      where: { id: input.doctorId, verificationStatus: 'VERIFIED', user: { status: 'ACTIVE' } }, select: { id: true, timeZone: true },
    });
    if (!doctor) throw new HttpError(404, 'Doctor is unavailable');
    const day = 'date' in input ? Temporal.PlainDate.from(input.date) : null;
    const earliest = day
      ? new Date(day.toZonedDateTime(doctor.timeZone).epochMilliseconds)
      : new Date('earliest' in input ? input.earliest : '');
    const latest = day
      ? new Date(day.add({ days: 1 }).toZonedDateTime(doctor.timeZone).epochMilliseconds - 1)
      : new Date('latest' in input ? input.latest : '');
    if (latest <= earliest || latest <= new Date() || latest.getTime() - earliest.getTime() > 90 * 86400000) {
      throw new HttpError(400, 'Choose a future waitlist window of up to 90 days');
    }
    const where = { patientId_doctorId: { patientId, doctorId: doctor.id } };
    const current = await tx.waitlistEntry.findUnique({ where });
    if (current?.status === 'OFFERED') throw new HttpError(409, 'Review the current offer first');
    const keptPriority = current?.status === 'PENDING' && current.earliest.getTime() === earliest.getTime()
      && current.latest.getTime() === latest.getTime();
    return tx.waitlistEntry.upsert({
      where, create: { patientId, doctorId: doctor.id, earliest, latest },
      update: { earliest, latest, status: 'PENDING', createdAt: keptPriority ? undefined : new Date() },
    });
  });
  res.status(201).json({ entry });
});

router.post('/offers/:id/:action', async (req: AuthRequest, res: Response) => {
  const action = z.enum(['claim', 'decline']).parse(req.params.action);
  const appointment = await prisma.$transaction(async (tx) => {
    const offer = await tx.waitlistOffer.findFirst({
      where: { id: req.params.id, entry: { patient: { userId: req.user!.id } } },
      include: { appointment: true },
    });
    if (!offer) throw new HttpError(404, 'Waitlist offer is unavailable');
    if (offer.status === 'CLAIMED' && action === 'claim') return offer.appointment;
    if (offer.status !== 'OPEN' || offer.expiresAt <= new Date()) throw new HttpError(409, 'Waitlist offer has expired');
    if (action === 'decline') {
      await releaseWaitlistOffer(tx, offer, 'DECLINED');
      return null;
    }
    const appointment = await advanceAppointment(tx, offer.appointment, ['HELD'], { status: 'CONFIRMED' });
    await tx.waitlistOffer.update({ where: { id: offer.id }, data: { status: 'CLAIMED' } });
    await tx.waitlistEntry.update({ where: { id: offer.entryId }, data: { status: 'CLAIMED' } });
    await tx.consultation.create({
      data: { appointmentId: appointment.id, doctorId: appointment.doctorId, patientId: appointment.patientId },
    });
    await enqueueAppointmentReminder(tx, appointment);
    return appointment;
  });
  res.json({ appointment });
});

export default router;
