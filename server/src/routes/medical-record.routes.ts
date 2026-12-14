import { refreshMemoryAfterChange } from '../modules/memory/events';
import { z } from 'zod';
import { Router, Response } from 'express';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';

import { HttpError } from '../http/errors';
import {
  decodeDocument, documentKey, maxDocumentBytes, putDocument, readDocument, removeDocument,
  scanDocument, signDocument, storedKey, verifyDocumentLink,
} from '../modules/records/documents';
import { patientInCare } from '../modules/clinical/access';

const router = Router();
type Actor = NonNullable<AuthRequest['user']>;

function visibleRecords(actor: Actor) {
  return { patient: patientInCare(actor), ...(actor.role === 'DOCTOR' ? { doctorAccess: true } : {}) };
}

function documentSummary<T extends { id: string; fileUrl: string }>(record: T) {
  return { ...record, fileUrl: `/api/medical-records/${encodeURIComponent(record.id)}/download` };
}

async function accessibleDocument(actor: Actor, id: string) {
  const record = await prisma.medicalRecord.findFirst({ where: { id, ...visibleRecords(actor) } });
  if (!record) throw new HttpError(404, 'Document is unavailable');
  return record;
}

// List records
router.get('/', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const actor = req.user!;
    const targetId = actor.role === 'PATIENT' ? actor.patientProfileId : req.query.patientId;
    if (!targetId || typeof targetId !== 'string') {
      res.status(400).json({ error: 'Patient ID is required' });
      return;
    }

    const patientProfile = await prisma.patientProfile.findFirst({
      where: { AND: [{ id: targetId }, patientInCare(actor)] },
      include: {
        user: { select: { name: true, email: true, phone: true } },
      },
    });
    if (!patientProfile) {
      res.status(403).json({ error: 'Patient records are unavailable' });
      return;
    }

    const records = await prisma.medicalRecord.findMany({
      where: {
        patientId: targetId,
        ...visibleRecords(actor),
      },
      orderBy: { createdAt: 'desc' },
    });

    res.set('Cache-Control', 'no-store').json({ records: records.map(documentSummary), profile: patientProfile });
  } catch (err) {
    console.error('Error fetching medical records:', { type: err instanceof Error ? err.name : 'Unknown' });
    res.status(500).json({ error: 'Failed to retrieve medical records' });
  }
});

const uploadInput = z.object({
  title: z.string().trim().min(1).max(200),
  category: z.enum(['LAB_REPORT', 'PRESCRIPTION', 'IMAGING', 'DISCHARGE_SUMMARY', 'OTHER']),
  fileName: z.string().trim().min(1).max(200).regex(/^[^\\/\x00-\x1f]+$/, 'Invalid file name'),
  base64Preview: z.string().max(Math.ceil(maxDocumentBytes / 3) * 4 + 64),
  doctorAccess: z.boolean().default(true),
});

router.post('/upload', authenticateToken, requireRole(['PATIENT']), async (req: AuthRequest, res: Response) => {
  const data = uploadInput.parse(req.body);
  const { bytes, mime } = decodeDocument(data.base64Preview, data.fileName);
  const actor = req.user!;
  if (!actor.patientProfileId) throw new HttpError(403, 'Patient profile is unavailable');

  // Quarantine in request memory until validation and scanning succeed.
  await scanDocument(bytes);
  const key = documentKey();
  await putDocument(key, bytes, mime);
  try {
    const record = await prisma.$transaction(async (tx) => {
      const record = await tx.medicalRecord.create({
        data: {
          patientId: actor.patientProfileId!,
          title: data.title, category: data.category, fileName: data.fileName,
          fileUrl: `private:${key}`, fileSize: `${(bytes.length / 1024).toFixed(1)} KB`,
          uploadedBy: actor.name, doctorAccess: data.doctorAccess,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.id, actorName: actor.name, action: 'UPLOAD_MEDICAL_RECORD',
          resource: 'MedicalRecord', resourceId: record.id,
        },
      });
      await refreshMemoryAfterChange(tx, actor.patientProfileId!);
      return record;
    });
    res.status(201).set('Cache-Control', 'no-store').json({ message: 'Medical document uploaded successfully', record: documentSummary(record) });
  } catch (error) {
    await removeDocument(key).catch(() => console.error('Document compensation failed'));
    throw error;
  }
});

router.get('/:id/download', authenticateToken, async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const record = await accessibleDocument(actor, req.params.id);
  const { expires, proof } = signDocument(record.id, actor.id);
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
    .redirect(303, `/api/medical-records/${encodeURIComponent(record.id)}/file?expires=${expires}&proof=${proof}`);
});

router.get('/:id/file', authenticateToken, async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  if (!verifyDocumentLink(req.params.id, actor.id, Number(req.query.expires), String(req.query.proof ?? ''))) {
    throw new HttpError(403, 'Document link is invalid or expired');
  }
  const record = await accessibleDocument(actor, req.params.id);
  const key = storedKey(record.fileUrl);
  let bytes: Buffer;
  if (key) {
    bytes = await readDocument(key);
  } else if (record.fileUrl.startsWith('data:')) {
    bytes = decodeDocument(record.fileUrl, record.fileName).bytes;
    await scanDocument(bytes);
  } else {
    throw new HttpError(404, 'Document is unavailable');
  }
  await prisma.auditLog.create({
    data: {
      actorId: actor.id, actorName: actor.name, action: 'DOWNLOAD_MEDICAL_RECORD',
      resource: 'MedicalRecord', resourceId: record.id,
    },
  });
  res.set({
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox',
  }).attachment(record.fileName).type('application/octet-stream').send(bytes);
});

// Update patient health history (Allergies, chronic conditions, blood group)
router.patch('/profile-history', authenticateToken, requireRole(['PATIENT']), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { allergies, chronicConditions, bloodGroup, emergencyContact } = req.body;

    const patient = await prisma.patientProfile.findUnique({
      where: { userId: req.user!.id },
    });

    if (!patient) {
      res.status(404).json({ error: 'Patient profile not found' });
      return;
    }

    const updated = await prisma.patientProfile.update({
      where: { id: patient.id },
      data: {
        allergies,
        chronicConditions,
        bloodGroup,
        emergencyContact,
      },
    });

    res.json({ profile: updated, message: 'Health history updated successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update health history' });
  }
});

// Delete medical record
router.delete('/:id', authenticateToken, requireRole(['PATIENT']), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const deleted = await prisma.$transaction(async (tx) => {
      const where = { id: req.params.id, patient: { userId: req.user!.id } };
      const record = await tx.medicalRecord.findFirst({ where, select: { fileUrl: true } });
      if (!record || !(await tx.medicalRecord.deleteMany({ where })).count) return null;
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.name,
          action: 'DELETE_MEDICAL_RECORD',
          resource: 'MedicalRecord',
          resourceId: req.params.id,
        },
      });
      if (storedKey(record.fileUrl)) {
        await tx.outboxEvent.create({ data: { kind: 'DOCUMENT_PURGE', resourceId: record.fileUrl, dueAt: new Date() } });
      }
      await refreshMemoryAfterChange(tx, req.user!.patientProfileId!);
      return record;
    });
    if (!deleted) {
      res.status(404).json({ error: 'Record not found' });
      return;
    }

    const key = storedKey(deleted.fileUrl);
    if (key) await removeDocument(key).catch(() => console.error('Document storage cleanup failed'));
    res.json({ message: 'Medical record deleted' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete record' });
  }
});

export default router;
