import { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const handleHttpError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid request' });
    return;
  }
  if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
    res.status(409).json({ error: 'The resource changed. Refresh to try again.' });
    return;
  }
  const type = typeof error === 'object' && error !== null && 'type' in error ? error.type : undefined;
  if (type === 'entity.parse.failed' || type === 'entity.too.large') {
    res.status(type === 'entity.too.large' ? 413 : 400).json({ error: 'Invalid request body' });
    return;
  }
  console.error('Unhandled API error', { type: error instanceof Error ? error.name : 'Unknown' });
  res.status(500).json({ error: 'Internal server error occurred' });
};
