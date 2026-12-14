import { z } from 'zod';
import { bookingSchema } from '../modules/appointments/booking.schema';

const errorBody = {
  content: { 'application/json': { schema: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } } } },
};

export const openApi = {
  openapi: '3.1.0',
  info: { title: 'MediConnect API', version: '2.0.0' },
  components: {
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      session: { type: 'apiKey', in: 'cookie', name: 'mediconnect_session' },
    },
  },
  paths: {
    '/api/appointments': {
      post: {
        operationId: 'bookAppointment',
        summary: 'Book an appointment as a patient',
        security: [{ bearer: [] }, { session: [] }],
        parameters: [{
          name: 'Idempotency-Key', in: 'header', required: false,
          description: 'Reuse the same key when retrying the same booking request.',
          schema: { type: 'string', minLength: 1, maxLength: 128 },
        }],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: z.toJSONSchema(bookingSchema, { io: 'input' }) } },
        },
        responses: {
          201: {
            description: 'Appointment and consultation scheduled',
            content: { 'application/json': { schema: {
              type: 'object', required: ['message', 'appointment'],
              properties: {
                message: { type: 'string' },
                appointment: {
                  type: 'object', required: ['id', 'referenceId', 'dateTime', 'endTime', 'status'],
                  properties: {
                    id: { type: 'string' }, referenceId: { type: 'string' },
                    dateTime: { type: 'string', format: 'date-time' },
                    endTime: { type: 'string', format: 'date-time' },
                    status: { const: 'CONFIRMED' },
                  },
                },
              },
            } } },
          },
          400: { description: 'Invalid booking or unavailable doctor', ...errorBody },
          401: { description: 'Missing session', ...errorBody },
          403: { description: 'Invalid session or origin', ...errorBody },
          409: { description: 'Overlapping appointment', ...errorBody },
        },
      },
    },
  },
};
