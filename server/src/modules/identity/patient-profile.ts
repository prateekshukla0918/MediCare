import { Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../http/errors';
import { AuthRequest } from '../../middleware/auth';
import prisma from '../../prisma';

const profileInput = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(32).regex(/^[+0-9().\s-]*$/, 'Phone number contains invalid characters'),
  dob: z.union([z.literal(''), z.iso.date().refine(
    (value) => value <= new Date().toISOString().slice(0, 10), 'Date of birth must be today or earlier',
  )]),
}).strict();

export async function updatePatientProfile(req: AuthRequest, res: Response) {
  const data = profileInput.parse(req.body);
  const userId = req.user!.id;
  const user = await prisma.$transaction(async (tx) => {
    const account = await tx.user.findFirst({
      where: { id: userId, role: 'PATIENT', status: { not: 'SUSPENDED' } },
      select: { id: true },
    });
    if (!account) throw new HttpError(403, 'Profile update is unavailable');

    await tx.patientProfile.upsert({
      where: { userId },
      create: { userId, dob: data.dob || null },
      update: { dob: data.dob || null },
    });
    return tx.user.update({
      where: { id: userId },
      data: { name: data.name, phone: data.phone || null },
      select: { id: true, name: true, phone: true, patientProfile: { select: { dob: true } } },
    });
  });
  res.set('Cache-Control', 'no-store').json({ user });
}
