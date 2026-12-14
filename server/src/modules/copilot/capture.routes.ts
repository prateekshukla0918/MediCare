import { raw, Router, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../http/errors';
import { authenticateToken, AuthRequest } from '../../middleware/auth';
import prisma from '../../prisma';
import { clinicalParticipant } from '../clinical/access';
import { documentKey, putDocument, removeDocument, scanDocument } from '../records/documents';
import { transcriptionProvider } from './transcription';

const router = Router({ mergeParams: true });
router.use(authenticateToken);

async function availableAppointment(req: AuthRequest, allowCompleted = false) {
  if (!(await prisma.appointment.findFirst({
    where: { AND: [{ id: req.params.appointmentId, status: { in: allowCompleted ? ['IN_PROGRESS', 'COMPLETED'] : ['IN_PROGRESS'] } }, clinicalParticipant(req.user!)] },
    select: { id: true },
  }))) throw new HttpError(404, 'Active consultation unavailable');
}

router.get('/', async (req: AuthRequest, res: Response) => {
  await availableAppointment(req, true);
  const capture = await prisma.consultationCapture.findUnique({
    where: { appointmentId: req.params.appointmentId },
    select: { patientAllows: true, doctorAllows: true, revision: true },
  });
  res.set('Cache-Control', 'no-store').json({
    provider: transcriptionProvider(),
    ...(capture ?? { patientAllows: false, doctorAllows: false, revision: 0 }),
  });
});

router.patch('/', async (req: AuthRequest, res: Response) => {
  const { allowed } = z.object({ allowed: z.boolean() }).parse(req.body);
  await availableAppointment(req, !allowed);
  const appointmentId = req.params.appointmentId;
  const actor = req.user!;
  const actorField = actor.role === 'PATIENT' ? 'patientAllows' : 'doctorAllows';
  if (allowed && !transcriptionProvider()) throw new HttpError(503, 'Transcription is unavailable');
  const capture = await prisma.$transaction(async (tx) => {
    await tx.consultationCapture.upsert({ where: { appointmentId }, create: { appointmentId }, update: {} });
    const changed = await tx.consultationCapture.updateMany({
      where: { appointmentId, [actorField]: !allowed },
      data: { [actorField]: allowed, revision: { increment: 1 } },
    });
    if (changed.count) {
      await tx.auditLog.create({
        data: {
          actorId: actor.id, actorName: actor.name, resource: 'Appointment', resourceId: appointmentId,
          action: allowed ? 'ALLOW_CONSULTATION_CAPTURE' : 'REVOKE_CONSULTATION_CAPTURE',
        },
      });
      if (!allowed) {
        const pending = await tx.captureSegment.findMany({
          where: { appointmentId, rawKey: { not: null }, state: 'PENDING' }, select: { id: true },
        });
        await tx.outboxEvent.createMany({ data: pending.map(({ id }) => ({ kind: 'AUDIO_PURGE', resourceId: id, dueAt: new Date() })) });
      }
    }
    return tx.consultationCapture.findUniqueOrThrow({ where: { appointmentId } });
  });
  res.set('Cache-Control', 'no-store').json({ provider: transcriptionProvider(), ...capture });
});

router.post('/segments', raw({ type: ['audio/webm', 'audio/ogg', 'audio/mp4'], limit: '2mb' }), async (req: AuthRequest, res: Response) => {
  await availableAppointment(req);
  if (!transcriptionProvider()) throw new HttpError(503, 'Transcription is unavailable');
  const appointmentId = req.params.appointmentId;
  const actor = req.user!;
  const clientId = z.uuid().parse(req.get('Capture-Id'));
  const revision = z.coerce.number().int().nonnegative().parse(req.get('Consent-Revision'));
  const mime = req.get('Content-Type')?.split(';')[0];
  const bytes: unknown = req.body;
  const containerMatches = Buffer.isBuffer(bytes) && (
    mime === 'audio/webm' && bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex')) ||
    mime === 'audio/ogg' && bytes.subarray(0, 4).toString() === 'OggS' ||
    mime === 'audio/mp4' && bytes.subarray(4, 8).toString() === 'ftyp'
  );
  if (!mime || !Buffer.isBuffer(bytes) || !containerMatches) throw new HttpError(400, 'Invalid audio segment');
  const currentConsent = { appointmentId, revision, patientAllows: true, doctorAllows: true };
  if (!(await prisma.consultationCapture.findFirst({ where: currentConsent }))) {
    throw new HttpError(409, 'Recording consent is inactive or changed');
  }
  const key = { appointmentId, speakerId: actor.id, clientId };
  if (await prisma.captureSegment.findUnique({ where: { appointmentId_speakerId_clientId: key } })) {
    res.sendStatus(202);
    return;
  }
  await scanDocument(bytes);
  const rawKey = documentKey();
  await putDocument(rawKey, bytes, mime);
  try {
    await prisma.$transaction(async (tx) => {
      const allowed = await tx.consultationCapture.updateMany({
        where: { ...currentConsent, appointment: { status: 'IN_PROGRESS' } },
        data: { revision: { increment: 0 } },
      });
      if (!allowed.count) throw new HttpError(409, 'Recording consent changed');
      if (await tx.captureSegment.count({ where: { appointmentId } }) >= 450) throw new HttpError(429, 'Recording limit reached');
      const saved = await tx.captureSegment.create({
        data: { ...key, speakerRole: actor.role, revision, rawKey, mime },
      });
      await tx.outboxEvent.createMany({ data: [
        { kind: 'AUDIO_TRANSCRIBE', resourceId: saved.id, dueAt: new Date() },
        { kind: 'AUDIO_PURGE', resourceId: saved.id, dueAt: new Date(Date.now() + 15 * 60000) },
      ] });
    });
    res.sendStatus(202);
  } catch (error) {
    await removeDocument(rawKey).catch(() => console.error('Audio compensation failed'));
    if (await prisma.captureSegment.findUnique({ where: { appointmentId_speakerId_clientId: key } })) {
      res.sendStatus(202);
      return;
    }
    throw error;
  }
});

export default router;
