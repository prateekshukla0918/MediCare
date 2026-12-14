import { Prisma } from '@prisma/client';
import prisma from '../../prisma';
import { readDocument, decodeDocument, storedKey } from '../records/documents';
import { chunksOf, embed, embedBatch, memoryEnabled } from './providers';

type SourceType = 'RECORD' | 'VISIT' | 'PRESCRIPTION' | 'SIGNED_NOTE';
interface Source { kind: SourceType; id: string; text: string }
export interface Passage {
  sourceType: SourceType;
  sourceId: string;
  part: number;
  text: string;
}

async function extractPdf(fileUrl: string, fileName: string) {
  const key = storedKey(fileUrl);
  const bytes = key ? await readDocument(key) : fileUrl.startsWith('data:') ? decodeDocument(fileUrl, fileName).bytes : null;
  if (!bytes?.subarray(0, 5).equals(Buffer.from('%PDF-'))) return '';
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { disableFontFace: true, useSystemFonts: false });
  try {
    let text = '';
    for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, 50) && text.length < 160000; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const { items } = await page.getTextContent();
      text += items.map((item) => 'str' in item ? item.str : '').join(' ') + ' ';
      page.cleanup();
    }
    return text.slice(0, 160000);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

export async function indexPatient(patientId: string) {
  await prisma.patientProfile.findUniqueOrThrow({ where: { id: patientId }, select: { id: true } });
  const [records, consultations, prescriptions, notes] = await Promise.all([
    prisma.medicalRecord.findMany({
      where: { patientId }, take: 40, orderBy: { createdAt: 'desc' },
      select: { id: true, fileUrl: true, fileName: true, title: true },
    }),
    prisma.consultation.findMany({
      where: { patientId, status: 'COMPLETED', appointment: { status: 'COMPLETED' } }, take: 60,
      orderBy: { endedAt: 'desc' }, select: { id: true, diagnosis: true, clinicalNotes: true },
    }),
    prisma.prescription.findMany({
      where: { patientId }, take: 60, orderBy: { issuedAt: 'desc' },
      include: { items: { select: { medicationName: true, dosage: true, frequency: true, duration: true, instructions: true } } },
    }),
    prisma.signedClinicalNote.findMany({
      where: { appointment: { patientId, status: 'COMPLETED' } }, take: 60, orderBy: { signedAt: 'desc' },
      select: { id: true, content: true },
    }),
  ]);
  const sources: Source[] = [
    ...consultations.map((row): Source => ({ kind: 'VISIT', id: row.id, text: [row.diagnosis, row.clinicalNotes].filter(Boolean).join(' ') })),
    ...prescriptions.map((row): Source => ({
      kind: 'PRESCRIPTION', id: row.id,
      text: [row.advice, ...row.items.map((item) => Object.values(item).join(' '))].filter(Boolean).join(' '),
    })),
    ...notes.map((row): Source => ({
      kind: 'SIGNED_NOTE', id: row.id,
      text: Object.values(JSON.parse(row.content) as Record<string, { text: string }[]>).flat().map((item) => item.text).join(' '),
    })),
  ];
  for (const row of records) {
    if (!row.fileName.toLowerCase().endsWith('.pdf')) continue;
    const text = await extractPdf(row.fileUrl, row.fileName).catch(() => '');
    if (text.trim()) sources.push({ kind: 'RECORD', id: row.id, text: `${row.title} ${text}` });
  }
  const chunks: { source: Source; part: number; text: string; vector: string | null }[] = [];
  for (const source of sources) {
    for (const [part, text] of chunksOf(source.text).entries()) {
      if (chunks.length >= 500) break;
      chunks.push({ source, part, text, vector: null });
    }
  }
  for (let i = 0; i < chunks.length; i += 16) {
    const batch = chunks.slice(i, i + 16);
    const vectors = await embedBatch(batch.map((row) => row.text));
    batch.forEach((row, index) => { row.vector = vectors[index]; });
  }
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtext(${patientId}))) lock_rows`;
    await tx.$executeRaw`DELETE FROM "MedicalMemoryChunk" WHERE "patientId" = ${patientId}`;
    for (let i = 0; i < chunks.length; i += 25) {
      const values = chunks.slice(i, i + 25).map(({ source, part, text, vector }) =>
        Prisma.sql`(${patientId}, ${source.kind}, ${source.id}, ${part}, ${text}, CAST(${vector} AS vector))`);
      await tx.$executeRaw`
        INSERT INTO "MedicalMemoryChunk" ("patientId","sourceType","sourceId","part","text","embedding")
        VALUES ${Prisma.join(values)}`;
    }
  }, { timeout: 30000 });
}

export async function retrieveHistory(patientId: string, doctorId: string | null, query: string) {
  const vector = await embed(query).catch(() => null);
  return prisma.$queryRaw<Passage[]>`
    WITH permitted AS MATERIALIZED (
      SELECT c."sourceType", c."sourceId", c."part", c."text", c."terms", c."embedding"
      FROM "MedicalMemoryChunk" c
      WHERE c."patientId" = ${patientId}
      AND (${doctorId}::text IS NULL OR EXISTS (
        SELECT 1 FROM "Appointment" access
        JOIN "DoctorProfile" doctor ON doctor."id" = access."doctorId"
        JOIN "User" account ON account."id" = doctor."userId"
        WHERE access."patientId" = ${patientId} AND access."doctorId" = ${doctorId}
          AND access."status" IN ('CONFIRMED', 'IN_PROGRESS', 'COMPLETED')
          AND doctor."verificationStatus" = 'VERIFIED' AND account."status" = 'ACTIVE'
      )) AND (
        (c."sourceType" = 'RECORD' AND EXISTS (
          SELECT 1 FROM "MedicalRecord" m WHERE m."id" = c."sourceId" AND m."patientId" = ${patientId}
            AND (${doctorId}::text IS NULL OR m."doctorAccess")
        )) OR (c."sourceType" = 'VISIT' AND EXISTS (
          SELECT 1 FROM "Consultation" v JOIN "Appointment" a ON a."id" = v."appointmentId"
          WHERE v."id" = c."sourceId" AND a."patientId" = ${patientId} AND v."patientId" = ${patientId}
            AND a."status" = 'COMPLETED' AND v."status" = 'COMPLETED'
            AND (${doctorId}::text IS NULL OR (v."doctorId" = ${doctorId} AND a."doctorId" = ${doctorId}))
        )) OR (c."sourceType" = 'PRESCRIPTION' AND EXISTS (
          SELECT 1 FROM "Prescription" p WHERE p."id" = c."sourceId" AND p."patientId" = ${patientId}
            AND (${doctorId}::text IS NULL OR p."doctorId" = ${doctorId})
        )) OR (c."sourceType" = 'SIGNED_NOTE' AND EXISTS (
          SELECT 1 FROM "SignedClinicalNote" n JOIN "Appointment" a ON n."appointmentId" = a."id"
          WHERE n."id" = c."sourceId" AND a."patientId" = ${patientId} AND a."status" = 'COMPLETED'
            AND (${doctorId}::text IS NULL OR a."doctorId" = ${doctorId})
        ))
      )
    ), scored AS (
      SELECT "sourceType","sourceId","part","text",
        ts_rank_cd("terms", websearch_to_tsquery('simple', ${query})) lexical,
        CASE WHEN CAST(${vector} AS vector) IS NULL OR "embedding" IS NULL THEN 0
          ELSE 1 - ("embedding" <=> CAST(${vector} AS vector)) END semantic
      FROM permitted
    )
    SELECT "sourceType","sourceId","part","text"
    FROM scored WHERE lexical > 0 OR semantic >= 0.60
    ORDER BY (lexical + 0.3 * semantic) DESC, "sourceId", "part" LIMIT 8
  `;
}

export async function processMemoryEvent(eventId: string) {
  const event = await prisma.outboxEvent.findUnique({ where: { id: eventId }, include: { processed: true } });
  if (!event || event.kind !== 'RAG_REINDEX') return false;
  if (event.processed) return true;
  if (!memoryEnabled()) throw new Error('Medical memory is disabled');
  await indexPatient(event.resourceId);
  await prisma.processedEvent.upsert({ where: { eventId }, create: { eventId }, update: {} });
  return true;
}
