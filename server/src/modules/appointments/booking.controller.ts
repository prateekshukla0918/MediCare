import { z } from 'zod';
import { Response } from 'express';
import { AuthRequest } from '../../middleware/auth';
import { bookingSchema } from './booking.schema';
import { bookAppointment } from './booking.service';

export async function createAppointment(req: AuthRequest, res: Response) {
  const input = bookingSchema.parse(req.body);
  const key = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).optional().parse(req.get('Idempotency-Key'));
  const appointment = await bookAppointment(req.user!, input, key);
  res.status(201).json({ message: 'Appointment booked successfully', appointment });
}
