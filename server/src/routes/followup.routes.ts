import { Router, Response } from 'express';
import { z } from 'zod';
import { authorizesClinicalOrder, clinicalParticipant } from '../modules/clinical/access';
import { enqueueFollowUpReminder } from '../modules/events/outbox';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';

const router = Router();

// List follow-ups
router.get('/', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const followUps = await prisma.followUp.findMany({
      where: clinicalParticipant(req.user!),
      orderBy: { recommendedDate: 'asc' },
      include: {
        doctor: {
          include: {
            user: { select: { name: true, email: true, avatar: true } },
          },
        },
        patient: {
          include: {
            user: { select: { name: true, email: true, phone: true } },
          },
        },
      },
    });

    res.json({ followUps });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve follow-ups' });
  }
});

// Create follow-up recommendation (Doctor only)
router.post('/', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = z.object({
      patientId: z.string().min(1),
      consultationId: z.string().min(1).nullish(),
      recommendedDate: z.string().refine((value) => Number.isFinite(Date.parse(value))),
      instructions: z.string().trim().min(1).max(10000),
    }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A patient, valid date and instructions are required' });
      return;
    }

    const actor = req.user!;
    const { patientId, consultationId, recommendedDate, instructions } = parsed.data;
    const followUp = await prisma.$transaction(async (tx) => {
      if (!actor.doctorProfileId || !(await authorizesClinicalOrder(tx, actor.id, patientId, consultationId ?? undefined))) {
        return null;
      }
      const patient = await tx.patientProfile.findUniqueOrThrow({ where: { id: patientId }, select: { userId: true } });
      const followUp = await tx.followUp.create({
        data: {
          patientId, doctorId: actor.doctorProfileId, consultationId,
          recommendedDate: new Date(recommendedDate), instructions,
        },
      });
      await tx.notification.create({
        data: {
          userId: patient.userId,
          title: 'Follow-Up Recommended',
          message: `${actor.name} recommended a follow-up consultation. Open Follow-Up Care for details.`,
          type: 'FOLLOW_UP',
          link: '/patient/follow-ups',
        },
      });
      await enqueueFollowUpReminder(tx, followUp);
      return followUp;
    });
    if (!followUp) {
      res.status(403).json({ error: 'No authorized encounter for this patient' });
      return;
    }

    res.status(201).json({ message: 'Follow-up created successfully', followUp });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create follow-up' });
  }
});

// Update follow-up status (e.g. mark SCHEDULED or COMPLETED)
router.patch('/:id/status', authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const parsed = z.object({ status: z.enum(['PENDING', 'SCHEDULED', 'OVERDUE', 'COMPLETED']) }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid follow-up status' });
      return;
    }
    const actor = req.user!;
    const where = { AND: [{ id: req.params.id }, clinicalParticipant(actor)] };
    const followUp = await prisma.$transaction(async (tx) => {
      const current = await tx.followUp.findFirst({ where });
      if (!current) return null;
      const status = parsed.data.status;
      if (current.status === status) return current;
      const canSchedule = status === 'SCHEDULED' && ['PENDING', 'OVERDUE'].includes(current.status);
      const canComplete = actor.role === 'DOCTOR' && status === 'COMPLETED' && current.status !== 'COMPLETED';
      if (!canSchedule && !canComplete) return false;

      const updated = await tx.followUp.updateMany({
        where: { AND: [where, { status: current.status }] },
        data: { status },
      });
      return updated.count ? { ...current, status } : false;
    });
    if (!followUp) {
      res.status(followUp === null ? 404 : 409).json({ error: 'Follow-up or status change unavailable' });
      return;
    }
    res.json({ followUp, message: 'Follow-up status updated' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update follow-up' });
  }
});

export default router;
