import { Router, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../http/errors';
import { authenticateToken, AuthRequest } from '../../middleware/auth';
import prisma from '../../prisma';
import { patientInCare } from '../clinical/access';
import { memoryEnabled } from './providers';
import { retrieveHistory } from './repository';

const router = Router();
router.use(authenticateToken);
router.get('/status', (_req, res) => { res.json({ enabled: memoryEnabled() }); });

async function authorizedPatient(req: AuthRequest) {
  const actor = req.user!;
  const id = actor.role === 'PATIENT' ? actor.patientProfileId : req.params.patientId;
  if (!id || id !== req.params.patientId) throw new HttpError(404, 'Patient history is unavailable');
  if (!await prisma.patientProfile.findFirst({
    where: { AND: [{ id }, patientInCare(actor)] }, select: { id: true },
  })) throw new HttpError(404, 'Patient history is unavailable');
  if (!memoryEnabled()) throw new HttpError(503, 'Medical memory is unavailable');
  return { id, doctorId: actor.role === 'DOCTOR' ? actor.doctorProfileId! : null };
}

router.post('/:patientId/index', async (req: AuthRequest, res: Response) => {
  const { id } = await authorizedPatient(req);
  await prisma.outboxEvent.create({ data: { kind: 'RAG_REINDEX', resourceId: id, dueAt: new Date() } });
  res.sendStatus(202);
});

router.post('/:patientId/search', async (req: AuthRequest, res: Response) => {
  const patient = await authorizedPatient(req);
  const { query } = z.object({ query: z.string().trim().min(2).max(200) }).parse(req.body);
  const passages = await retrieveHistory(patient.id, patient.doctorId, query);
  // Return extractive evidence. Source text is never interpreted as model instructions.
  const evidence = passages.map((passage) => ({
    ...passage,
    text: passage.text.slice(0, 550),
    citation: passage.sourceType === 'RECORD' ? `/api/medical-records/${passage.sourceId}/download`
      : passage.sourceType === 'PRESCRIPTION' ? `/api/prescriptions/${passage.sourceId}`
      : `/api/history/${patient.id}/source/${passage.sourceType}/${passage.sourceId}`,
  }));
  res.set('Cache-Control', 'no-store').json({
    evidence, summary: evidence.length
      ? evidence.slice(0, 3).map(({ text, citation }) => ({ text, citation }))
      : null,
    message: evidence.length ? undefined : 'Insufficient authorized evidence for this search.',
  });
});

router.get('/:patientId/source/:kind/:sourceId', async (req: AuthRequest, res: Response) => {
  const patient = await authorizedPatient(req);
  const doctor = patient.doctorId ? { doctorId: patient.doctorId } : {};
  const id = req.params.sourceId;
  if (req.params.kind === 'VISIT') {
    const visit = await prisma.consultation.findFirst({
      where: { id, patientId: patient.id, status: 'COMPLETED', ...doctor, appointment: { patientId: patient.id, status: 'COMPLETED', ...doctor } },
      select: { id: true, endedAt: true, clinicalNotes: true, diagnosis: true },
    });
    if (visit) {
      res.set('Cache-Control', 'no-store').json({ visit });
      return;
    }
  }
  if (req.params.kind === 'SIGNED_NOTE') {
    const note = await prisma.signedClinicalNote.findFirst({
      where: { id, appointment: { patientId: patient.id, status: 'COMPLETED', ...doctor } },
      select: { id: true, signedAt: true, version: true, content: true },
    });
    if (note) {
      res.set('Cache-Control', 'no-store').json({ note });
      return;
    }
  }
  throw new HttpError(404, 'History source is unavailable');
});

export default router;
