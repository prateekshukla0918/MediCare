import { z } from 'zod';
import prisma from '../../prisma';
import { readDocument, removeDocument } from '../records/documents';

export function transcriptionProvider() {
  if (process.env.TRANSCRIPTION_PROVIDER === 'synthetic' && process.env.NODE_ENV !== 'production') return 'synthetic';
  return process.env.TRANSCRIPTION_PROVIDER === 'whisper' && process.env.TRANSCRIPTION_ENDPOINT ? 'whisper' : null;
}

async function transcribe(rawKey: string, mime: string, speakerRole: string, provider: string) {
  if (provider === 'synthetic') return `Synthetic fixture transcript for the ${speakerRole.toLowerCase()}; no speech recognition was run.`;
  const bytes = await readDocument(rawKey);
  const endpoint = process.env.TRANSCRIPTION_ENDPOINT!;
  const data = new FormData();
  const extension = mime === 'audio/ogg' ? 'ogg' : mime === 'audio/mp4' ? 'm4a' : 'webm';
  data.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), `segment.${extension}`);
  data.append('response_format', 'json');
  data.append('model', process.env.TRANSCRIPTION_MODEL ?? 'whisper-1');
  const result = await fetch(endpoint, {
    method: 'POST', body: data, redirect: 'error', signal: AbortSignal.timeout(30000),
    headers: process.env.TRANSCRIPTION_API_KEY ? { Authorization: `Bearer ${process.env.TRANSCRIPTION_API_KEY}` } : undefined,
  });
  if (!result.ok) throw new Error('Transcription provider failed');
  return z.object({ text: z.string().max(12000) }).parse(await result.json()).text.trim();
}

export async function processAudioEvent(eventId: string) {
  const event = await prisma.outboxEvent.findUnique({ where: { id: eventId }, include: { processed: true } });
  if (!event || !['AUDIO_TRANSCRIBE', 'AUDIO_PURGE'].includes(event.kind)) return false;
  if (event.processed) return true;
  const segment = await prisma.captureSegment.findUnique({
    where: { id: event.resourceId }, include: { capture: true },
  });
  if (segment?.rawKey) {
    const current = segment.capture.patientAllows && segment.capture.doctorAllows && segment.capture.revision === segment.revision;
    const provider = transcriptionProvider();
    if (event.kind === 'AUDIO_TRANSCRIBE' && segment.state === 'PENDING' && current && provider) {
      const transcript = await transcribe(segment.rawKey, segment.mime, segment.speakerRole, provider);
      await prisma.$transaction(async (tx) => {
        // Serialize with revocation. A completed provider call can only publish
        // text for the exact, still-authorized recording revision.
        const allowed = await tx.consultationCapture.updateMany({
          where: { appointmentId: segment.appointmentId, revision: segment.revision, patientAllows: true, doctorAllows: true },
          data: { revision: { increment: 0 } },
        });
        await tx.captureSegment.updateMany({
          where: { id: segment.id, state: 'PENDING' },
          data: allowed.count ? { state: 'TRANSCRIBED', transcript, provider } : { state: 'DISCARDED' },
        });
      });
    } else {
      await prisma.captureSegment.updateMany({
        where: { id: segment.id, state: 'PENDING' }, data: { state: 'DISCARDED' },
      });
    }
    await removeDocument(segment.rawKey).catch((error) => {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    });
    await prisma.captureSegment.updateMany({ where: { id: segment.id, rawKey: segment.rawKey }, data: { rawKey: null } });
  }
  await prisma.processedEvent.upsert({ where: { eventId }, create: { eventId }, update: {} });
  return true;
}
