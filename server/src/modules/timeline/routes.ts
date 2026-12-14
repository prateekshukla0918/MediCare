import { Router, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { HttpError } from '../../http/errors';
import { authenticateToken, AuthRequest } from '../../middleware/auth';
import prisma from '../../prisma';
import { patientInCare, verifiedDoctor } from '../clinical/access';

const router = Router();
const order = ['APPOINTMENT', 'FOLLOW_UP', 'PRESCRIPTION', 'RECORD'] as const;
type Kind = typeof order[number];
const cursorInput = z.object({ kind: z.enum(order), at: z.iso.datetime(), id: z.string().min(1).max(150) });
type Cursor = z.infer<typeof cursorInput>;

interface Entry {
  kind: Kind;
  id: string;
  at: Date;
  title: string;
  status?: string;
}

function decode(value: string | undefined): Cursor | undefined {
  if (!value) return;
  if (typeof value !== 'string' || value.length > 500) throw new HttpError(400, 'Invalid timeline cursor');
  try {
    return cursorInput.parse(JSON.parse(Buffer.from(value, 'base64url').toString('utf8')));
  } catch {
    throw new HttpError(400, 'Invalid timeline cursor');
  }
}

function windowFor<T extends string>(kind: Kind, field: T, cursor?: Cursor) {
  if (!cursor) return {};
  const boundary = new Date(cursor.at);
  return {
    OR: [
      { [field]: { lt: boundary } },
      ...(order.indexOf(kind) < order.indexOf(cursor.kind) ? [{ [field]: boundary }] : []),
      ...(kind === cursor.kind ? [{ [field]: boundary, id: { lt: cursor.id } }] : []),
    ],
  };
}

router.get('/', authenticateToken, async (req: AuthRequest, res: Response) => {
  const actor = req.user!;
  const patientId = actor.role === 'PATIENT' ? actor.patientProfileId : req.query.patientId;
  if (!patientId || typeof patientId !== 'string') throw new HttpError(400, 'Patient ID is required');
  const { limit, cursor } = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), cursor: z.string().max(500).optional() }).parse(req.query);
  const after = decode(cursor);
  const base = { patientId, patient: patientInCare(actor) };
  const assigned = actor.role === 'DOCTOR' ? { doctor: verifiedDoctor(actor.id) } : {};
  const take = limit + 1;

  const entries = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const patient = await tx.patientProfile.findFirst({ where: { AND: [{ id: patientId }, patientInCare(actor)] }, select: { id: true } });
    if (!patient) throw new HttpError(404, 'Patient timeline is unavailable');
    const [appointments, followUps, prescriptions, records] = await Promise.all([
      tx.appointment.findMany({
        where: { AND: [base, assigned, { status: { not: 'HELD' } }, windowFor('APPOINTMENT', 'dateTime', after)] },
        orderBy: [{ dateTime: 'desc' }, { id: 'desc' }], take,
        select: { id: true, dateTime: true, status: true, doctor: { select: { user: { select: { name: true } } } } },
      }),
      tx.followUp.findMany({
        where: { AND: [base, assigned, windowFor('FOLLOW_UP', 'recommendedDate', after)] },
        orderBy: [{ recommendedDate: 'desc' }, { id: 'desc' }], take,
        select: { id: true, recommendedDate: true, status: true, doctor: { select: { user: { select: { name: true } } } } },
      }),
      tx.prescription.findMany({
        where: { AND: [base, assigned, windowFor('PRESCRIPTION', 'issuedAt', after)] },
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }], take,
        select: { id: true, issuedAt: true, referenceNo: true },
      }),
      tx.medicalRecord.findMany({
        where: { AND: [base, actor.role === 'DOCTOR' ? { doctorAccess: true } : {}, windowFor('RECORD', 'createdAt', after)] },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take,
        select: { id: true, createdAt: true, title: true, category: true },
      }),
    ]);

    const result: Entry[] = [
      ...appointments.map((row): Entry => ({ kind: 'APPOINTMENT', id: row.id, at: row.dateTime, title: `Appointment with ${row.doctor.user.name}`, status: row.status })),
      ...followUps.map((row): Entry => ({ kind: 'FOLLOW_UP', id: row.id, at: row.recommendedDate, title: `Follow-up with ${row.doctor.user.name}`, status: row.status })),
      ...prescriptions.map((row): Entry => ({ kind: 'PRESCRIPTION', id: row.id, at: row.issuedAt, title: `Prescription ${row.referenceNo}` })),
      ...records.map((row): Entry => ({ kind: 'RECORD', id: row.id, at: row.createdAt, title: row.title, status: row.category })),
    ];

    return result.sort((a, b) => b.at.getTime() - a.at.getTime()
      || order.indexOf(b.kind) - order.indexOf(a.kind)
      || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1));
  });
  const page = entries.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = entries.length > limit && last
    ? Buffer.from(JSON.stringify({ id: last.id, kind: last.kind, at: last.at })).toString('base64url')
    : null;
  res.set('Cache-Control', 'no-store').json({ entries: page, nextCursor });
});

export default router;
