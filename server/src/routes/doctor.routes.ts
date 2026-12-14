import { Router, Response } from 'express';
import { HttpError } from '../http/errors';
import { availabilitySchema, availableClinicSlots, timeZoneSchema } from '../modules/appointments/schedule';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';

const router = Router();

// Public doctor discovery directory
router.get('/', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { search, specialization, language, maxFee, sort } = req.query;

    const where: any = {
      verificationStatus: 'VERIFIED',
      user: {
        status: 'ACTIVE',
      },
    };

    if (specialization && specialization !== 'All') {
      where.specialization = String(specialization);
    }

    if (maxFee) {
      where.fee = { lte: parseFloat(String(maxFee)) };
    }

    if (language && language !== 'All') {
      where.languages = { contains: String(language) };
    }

    let doctors = await prisma.doctorProfile.findMany({
      where,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            avatar: true,
          },
        },
        availabilities: {
          where: { isActive: true },
        },
      },
    });

    if (search) {
      const term = String(search).toLowerCase();
      doctors = doctors.filter(
        (doc) =>
          doc.user.name.toLowerCase().includes(term) ||
          doc.specialization.toLowerCase().includes(term) ||
          doc.bio.toLowerCase().includes(term) ||
          doc.qualifications.toLowerCase().includes(term)
      );
    }

    if (sort === 'fee_low') {
      doctors.sort((a, b) => Number(a.fee) - Number(b.fee));
    } else if (sort === 'fee_high') {
      doctors.sort((a, b) => Number(b.fee) - Number(a.fee));
    } else if (sort === 'experience') {
      doctors.sort((a, b) => b.experienceYears - a.experienceYears);
    }

    res.json({ doctors: doctors.map((doctor) => ({ ...doctor, fee: Number(doctor.fee) })) });
  } catch (err) {
    console.error('Error fetching doctors:', { type: err instanceof Error ? err.name : 'Unknown' });
    res.status(500).json({ error: 'Failed to retrieve doctors list' });
  }
});

// Single doctor profile
router.get('/:id', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const doctor = await prisma.doctorProfile.findUnique({
      where: { id: req.params.id },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatar: true,
          },
        },
        availabilities: {
          where: { isActive: true },
        },
      },
    });

    if (!doctor) {
      res.status(404).json({ error: 'Doctor not found' });
      return;
    }

    res.json({ doctor: { ...doctor, fee: Number(doctor.fee) } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to retrieve doctor profile' });
  }
});

// Calculate live available time slots for a chosen date
router.get('/:id/slots', async (req: AuthRequest, res: Response) => {
  const doctor = await prisma.doctorProfile.findFirst({
    where: { id: req.params.id, verificationStatus: 'VERIFIED', user: { status: 'ACTIVE' } },
    select: { id: true, timeZone: true },
  });
  if (!doctor) throw new HttpError(404, 'Doctor slots are unavailable');
  const slots = await availableClinicSlots(prisma, doctor.id, String(req.query.date ?? ''), doctor.timeZone);
  res.json({ slots, timeZone: doctor.timeZone });
});

// Update doctor profile (Doctor only)
router.patch('/profile', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { specialization, qualifications, bio, fee, languages, clinicHospital, timeZone } = req.body;

    const updated = await prisma.doctorProfile.update({
      where: { userId: req.user!.id },
      data: {
        specialization,
        qualifications,
        bio,
        fee: fee ? parseFloat(fee) : undefined,
        languages,
        clinicHospital,
        timeZone: timeZone === undefined ? undefined : timeZoneSchema.parse(timeZone),
      },
    });

    res.json({ doctor: { ...updated, fee: Number(updated.fee) }, message: 'Profile updated successfully' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update doctor profile' });
  }
});

// Update weekly availability (Doctor only)
router.put('/availability', authenticateToken, requireRole(['DOCTOR']), async (req: AuthRequest, res: Response) => {
  const { schedule } = availabilitySchema.parse(req.body);
  const doctorId = req.user!.doctorProfileId;
  if (!doctorId) throw new HttpError(404, 'Doctor profile not found');

  const availabilities = await prisma.$transaction(async (tx) => {
    await tx.doctorAvailability.deleteMany({ where: { doctorId } });
    if (schedule.length) {
      await tx.doctorAvailability.createMany({ data: schedule.map((item) => ({ ...item, doctorId })) });
    }
    return tx.doctorAvailability.findMany({ where: { doctorId } });
  });
  res.json({ availabilities, message: 'Availability schedule updated' });
});

export default router;
