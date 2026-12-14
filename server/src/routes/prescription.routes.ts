import { refreshMemoryAfterChange } from '../modules/memory/events';
import { Router, Response } from 'express';
import { z } from 'zod';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';

import { authorizesClinicalOrder, clinicalParticipant } from '../modules/clinical/access';

const router = Router();

function safeEncounter<T extends { doctorId: string; patientId: string; consultation: { doctorId: string; patientId: string } | null }>(row: T) {
  const encounter = row.consultation;
  return encounter && (encounter.doctorId !== row.doctorId || encounter.patientId !== row.patientId)
    ? { ...row, consultation: null }
    : row;
}

const createPrescriptionSchema = z.object({
  patientId: z.string().min(1, 'Patient is required'),
  consultationId: z.string().optional(),
  advice: z.string().optional(),
  items: z.array(
    z.object({
      medicationName: z.string().min(1, 'Medication name is required'),
      dosage: z.string().min(1, 'Dosage is required'),
      frequency: z.string().min(1, 'Frequency is required'),
      duration: z.string().min(1, 'Duration is required'),
      instructions: z.string().min(1, 'Instructions are required'),
    })
  ).min(1, 'At least one medication item is required'),
});

// List prescriptions (scoped by role)
router.get('/', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const prescriptions = await prisma.prescription.findMany({
      where: clinicalParticipant(req.user!),
      orderBy: { issuedAt: 'desc' },
      include: {
        items: true,
        doctor: {
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        },
        patient: {
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        },
        consultation: {
          select: {
            id: true,
            doctorId: true,
            patientId: true,
            appointment: {
              select: { referenceId: true, dateTime: true, consultationType: true },
            },
          },
        },
      },
    });

    res.json({ prescriptions: prescriptions.map(safeEncounter) });
  } catch (err) {
    console.error('Error fetching prescriptions:', { type: err instanceof Error ? err.name : 'Unknown' });
    res.status(500).json({ error: 'Failed to retrieve prescriptions' });
  }
});

// Get single prescription
router.get('/:id', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const prescription = await prisma.prescription.findFirst({
      where: { AND: [{ id: req.params.id }, clinicalParticipant(req.user!)] },
      include: {
        items: true,
        doctor: {
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        },
        patient: {
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        },
        consultation: {
          select: {
            id: true,
            doctorId: true,
            patientId: true,
            appointment: {
              select: { referenceId: true, dateTime: true, consultationType: true },
            },
          },
        },
      },
    });

    if (!prescription) {
      res.status(404).json({ error: 'Prescription not found' });
      return;
    }

    res.json({ prescription: safeEncounter(prescription) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve prescription' });
  }
});

// Issue new digital prescription (Doctor only)
router.post('/', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const data = createPrescriptionSchema.parse(req.body);

    const doctor = await prisma.doctorProfile.findUnique({
      where: { userId: req.user!.id },
      include: { user: { select: { name: true } } },
    });

    if (!doctor) {
      res.status(404).json({ error: 'Doctor profile not found' });
      return;
    }

    if (doctor.verificationStatus !== 'VERIFIED') {
      res.status(403).json({ error: 'Only verified doctors can issue digital prescriptions' });
      return;
    }

    const patient = await prisma.patientProfile.findUnique({
      where: { id: data.patientId },
      include: { user: { select: { name: true } } },
    });

    if (!patient) {
      res.status(404).json({ error: 'Patient not found' });
      return;
    }

    const referenceNo = `RX-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;

    const newPrescription = await prisma.$transaction(async (tx) => {
      if (!(await authorizesClinicalOrder(tx, req.user!.id, patient.id, data.consultationId))) return null;
      const rx = await tx.prescription.create({
        data: {
          referenceNo,
          doctorId: doctor.id,
          patientId: patient.id,
          consultationId: data.consultationId || null,
          advice: data.advice,
          version: 1,
          issuedAt: new Date(),
        },
      });

      for (const item of data.items) {
        await tx.prescriptionItem.create({
          data: {
            prescriptionId: rx.id,
            medicationName: item.medicationName,
            dosage: item.dosage,
            frequency: item.frequency,
            duration: item.duration,
            instructions: item.instructions,
          },
        });
      }

      // Notify Patient
      await tx.notification.create({
        data: {
          userId: patient.userId,
          title: 'Digital Prescription Issued',
          message: `${doctor.user.name} has issued digital prescription ${referenceNo}.`,
          type: 'PRESCRIPTION',
          link: '/patient/prescriptions',
        },
      });

      // Audit Log
      await tx.auditLog.create({
        data: {
          actorId: req.user!.id,
          actorName: req.user!.name,
          action: 'ISSUE_PRESCRIPTION',
          resource: 'Prescription',
          resourceId: rx.id,
          details: `Doctor issued prescription ${referenceNo} to ${patient.user.name}. Items count: ${data.items.length}`,
        },
      });

      await refreshMemoryAfterChange(tx, patient.id);
      return rx;
    });

    if (!newPrescription) {
      res.status(403).json({ error: 'No authorized encounter for this patient' });
      return;
    }

    const fullPrescription = await prisma.prescription.findUnique({
      where: { id: newPrescription.id },
      include: {
        items: true,
        doctor: { select: { id: true, specialization: true, qualifications: true, user: { select: { name: true } } } },
        patient: { select: { id: true, user: { select: { name: true } } } },
      },
    });

    res.status(201).json({
      message: 'Prescription issued successfully',
      prescription: fullPrescription,
    });
  } catch (err: any) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: err.issues[0].message });
      return;
    }
    console.error('Error issuing prescription:', { type: err instanceof Error ? err.name : 'Unknown' });
    res.status(500).json({ error: 'Failed to issue prescription' });
  }
});

export default router;
