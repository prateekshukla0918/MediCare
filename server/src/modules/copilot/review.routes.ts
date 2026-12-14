import { refreshMemoryAfterChange } from '../memory/events';
import { Router, Response } from 'express';
import { authenticateToken, AuthRequest, requireRole } from '../../middleware/auth';
import { HttpError } from '../../http/errors';
import prisma from '../../prisma';
import { verifiedDoctor } from '../clinical/access';
import { sections, soapProvider, soapSchema } from './soap';

const router = Router({ mergeParams: true });
router.use(authenticateToken, requireRole(['DOCTOR']));

function encounter(req: AuthRequest) {
  return { id: req.params.appointmentId, status: 'COMPLETED', doctor: verifiedDoctor(req.user!.id) };
}

router.get('/', async (req: AuthRequest, res: Response) => {
  const appointment = await prisma.appointment.findFirst({
    where: encounter(req), select: {
      capture: { select: { patientAllows: true, doctorAllows: true, revision: true } },
      soapDrafts: { orderBy: { createdAt: 'desc' }, take: 10 },
      signedNotes: { orderBy: { version: 'desc' }, take: 10 },
    },
  });
  if (!appointment) throw new HttpError(404, 'Review is unavailable');
  const capture = appointment.capture;
  const active = !!(capture?.patientAllows && capture.doctorAllows);
  const sources = active ? await prisma.captureSegment.findMany({
    where: { appointmentId: req.params.appointmentId, revision: capture.revision, state: 'TRANSCRIBED' },
    select: { id: true, transcript: true, speakerRole: true, provider: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 120,
  }) : [];
  res.set('Cache-Control', 'no-store').json({
    provider: soapProvider(), sources,
    drafts: appointment.soapDrafts.map((draft) => ({
      ...draft, content: active && draft.sourceRevision === capture.revision ? draft.content : null,
    })),
    signedNotes: appointment.signedNotes,
  });
});

router.post('/', async (req: AuthRequest, res: Response) => {
  const provider = soapProvider();
  if (!provider) throw new HttpError(503, 'Draft generation is unavailable');
  const draft = await prisma.$transaction(async (tx) => {
    const gate = await tx.appointment.updateMany({ where: encounter(req), data: { version: { increment: 0 } } });
    if (!gate.count) throw new HttpError(404, 'Review is unavailable');
    const appointmentId = req.params.appointmentId;
    const capture = await tx.consultationCapture.findUnique({ where: { appointmentId } });
    if (!capture?.patientAllows || !capture.doctorAllows) throw new HttpError(409, 'Recording consent is inactive');
    const pending = await tx.soapDraft.findFirst({ where: { appointmentId, sourceRevision: capture.revision, status: 'PENDING' } });
    if (pending) return pending;
    const sources = await tx.captureSegment.count({
      where: { appointmentId, revision: capture.revision, state: 'TRANSCRIBED', ...(provider === 'synthetic' ? {} : { provider: { not: 'synthetic' } }) },
    });
    if (!sources) throw new HttpError(409, 'No verified transcription segments are ready');
    const draft = await tx.soapDraft.create({ data: { appointmentId, sourceRevision: capture.revision, provider } });
    await tx.outboxEvent.create({ data: { kind: 'SOAP_DRAFT', resourceId: draft.id, dueAt: new Date() } });
    return draft;
  });
  res.status(202).json({ draft });
});

router.post('/:draftId/approve', async (req: AuthRequest, res: Response) => {
  const content = soapSchema.parse(req.body);
  if (!sections.some((section) => content[section].length)) throw new HttpError(400, 'Clinical note cannot be empty');
  const actor = req.user!;
  const signed = await prisma.$transaction(async (tx) => {
    const gate = await tx.appointment.updateMany({ where: encounter(req), data: { version: { increment: 0 } } });
    if (!gate.count) throw new HttpError(404, 'Review is unavailable');
    const draft = await tx.soapDraft.findFirst({ where: { id: req.params.draftId, appointmentId: req.params.appointmentId } });
    if (!draft || draft.status !== 'READY') throw new HttpError(409, 'Draft is no longer ready for review');
    const consent = await tx.consultationCapture.updateMany({
      where: { appointmentId: draft.appointmentId, revision: draft.sourceRevision, patientAllows: true, doctorAllows: true },
      data: { revision: { increment: 0 } },
    });
    if (!consent.count) throw new HttpError(409, 'Recording consent is inactive');
    if (draft.provider === 'synthetic') throw new HttpError(409, 'Synthetic review drafts cannot be signed');
    const ids = new Set<string>(JSON.parse(draft.sourceIds ?? '[]'));
    if (sections.some((section) => content[section].some((item) => item.sourceIds.some((id) => !ids.has(id))))) {
      throw new HttpError(400, 'Citation does not belong to this draft');
    }

    await tx.soapDraft.update({ where: { id: draft.id }, data: { status: 'APPROVED' } });
    const latest = await tx.signedClinicalNote.findFirst({
      where: { appointmentId: draft.appointmentId }, orderBy: { version: 'desc' }, select: { version: true },
    });
    const signed = await tx.signedClinicalNote.create({
      data: {
        appointmentId: draft.appointmentId, draftId: draft.id, signedBy: actor.id,
        version: (latest?.version ?? 0) + 1, content: JSON.stringify(content),
      },
    });
    await tx.auditLog.create({
      data: {
        actorId: actor.id, actorName: actor.name, resource: 'SignedClinicalNote', resourceId: signed.id,
        action: 'APPROVE_CLINICAL_NOTE',
      },
    });
    const appointment = await tx.appointment.findUniqueOrThrow({ where: { id: draft.appointmentId }, select: { patientId: true } });
    await refreshMemoryAfterChange(tx, appointment.patientId);
    return signed;
  });
  res.status(201).set('Cache-Control', 'no-store').json({ signed });
});

export default router;
