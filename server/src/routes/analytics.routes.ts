import { HttpError } from '../http/errors';
import { Router, Response } from 'express';
import prisma from '../prisma';
import { authenticateToken, AuthRequest, requireRole } from '../middleware/auth';

import { analyticsFilters, distribution, Filters, overview, registrations, specializations, trends, workload } from '../modules/analytics/repository';
import { cachedAnalytics } from '../modules/analytics/cache';

const router = Router();

router.use(authenticateToken);
router.use(requireRole(['ADMIN']));

// Helper to sanitize formula injection in CSV
function sanitizeCsvField(val: any): string {
  if (val === null || val === undefined) return '""';
  let str = String(val).replace(/"/g, '""');
  if (/^[=\+\-@\t\r]/.test(str)) {
    str = `'${str}`; // Prepend single quote to neutralize formula execution
  }
  return `"${str}"`;
}

const charts: [string, (filter: Filters) => Promise<unknown>][] = [
  ['overview', overview], ['trends', trends], ['status-distribution', distribution],
  ['specializations', specializations], ['doctor-workload', workload], ['registrations', registrations],
];

for (const [endpoint, load] of charts) {
  router.get(`/${endpoint}`, async (req: AuthRequest, res: Response) => {
    const filters = analyticsFilters.parse(req.query);
    const data = await cachedAnalytics(req.user!.id, endpoint, filters, () => load(filters));
    res.set('Cache-Control', 'no-store').json(data);
  });
}

router.get('/export', async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { days, specialization, status, consultationType } = analyticsFilters.parse(req.query);
    const numDays = days;

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - numDays);

    const where: any = {
      status: { not: 'HELD' },
      OR: [{ waitlistOffer: { is: null } }, { waitlistOffer: { is: { status: 'CLAIMED' } } }],
      dateTime: { gte: startDate },
    };

    if (consultationType && consultationType !== 'ALL') where.consultationType = String(consultationType);
    if (status && status !== 'ALL') where.status = String(status);
    if (specialization && specialization !== 'ALL') where.doctor = { specialization: String(specialization) };

    const appointments = await prisma.appointment.findMany({
      where,
      orderBy: { dateTime: 'desc' },
      take: 10001,
      include: {
        doctor: {
          select: {
            specialization: true,
            user: { select: { name: true } },
          },
        },
      },
    });

    if (appointments.length > 10000) throw new HttpError(422, 'Narrow the date or specialty filters to export up to 10,000 records');

    // Generate CSV Header
    const headers = ['Reference ID', 'Doctor Name', 'Specialization', 'Consultation Type', 'Scheduled Date', 'Status', 'Booking Created At'];
    const rows = [headers.join(',')];

    appointments.forEach((a) => {
      const row = [
        sanitizeCsvField(a.referenceId),
        sanitizeCsvField(a.doctor.user.name),
        sanitizeCsvField(a.doctor.specialization),
        sanitizeCsvField(a.consultationType),
        sanitizeCsvField(a.dateTime.toISOString()),
        sanitizeCsvField(a.status),
        sanitizeCsvField(a.createdAt.toISOString()),
      ];
      rows.push(row.join(','));
    });

    const csvContent = rows.join('\r\n');

    // Audit log the export
    await prisma.auditLog.create({
      data: {
        actorId: req.user!.id,
        actorName: req.user!.name,
        action: 'EXPORT_ANALYTICS_CSV',
        resource: 'Analytics',
        details: `Exported ${appointments.length} records with filter days=${days}`,
      },
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="mediconnect_analytics_${Date.now()}.csv"`);
    res.send(csvContent);
  } catch (error) {
    throw error;
  }
});

export default router;
