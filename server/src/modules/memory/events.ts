import { Prisma } from '@prisma/client';
import { memoryEnabled } from './providers';

export async function refreshMemoryAfterChange(tx: Prisma.TransactionClient, patientId: string) {
  if (!memoryEnabled()) return;
  await tx.outboxEvent.create({ data: { kind: 'RAG_REINDEX', resourceId: patientId, dueAt: new Date() } });
}
