import { z } from 'zod';

export function memoryEnabled() {
  return process.env.MEDICAL_MEMORY_ENABLED === 'true'
    && /^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL ?? '');
}

export async function embedBatch(input: string[]) {
  const endpoint = process.env.MEMORY_EMBEDDING_ENDPOINT;
  if (!endpoint) return input.map(() => null);
  const result = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.MEMORY_EMBEDDING_API_KEY ? { Authorization: `Bearer ${process.env.MEMORY_EMBEDDING_API_KEY}` } : {}),
    },
    body: JSON.stringify({ model: process.env.MEMORY_EMBEDDING_MODEL ?? 'all-MiniLM-L6-v2', input }),
  });
  if (!result.ok) throw new Error('Embedding service unavailable');
  const data = z.object({ data: z.array(z.object({ index: z.number().int().nonnegative().optional(), embedding: z.array(z.number().finite()).length(384) })).min(1) }).parse(await result.json());
  if (data.data.length !== input.length) throw new Error('Embedding response has the wrong size');
  const rows = data.data;
  if (rows.some((row) => row.index !== undefined)) {
    rows.sort((a, b) => (a.index ?? -1) - (b.index ?? -1));
    if (rows.some((row, index) => row.index !== index)) throw new Error('Invalid embedding response indices');
  }
  return rows.map(({ embedding }) => {
    if (!embedding.some((value) => value !== 0)) throw new Error('Embedding contains no signal');
    return `[${embedding.join(',')}]`;
  });
}

export async function embed(text: string) {
  return (await embedBatch([text]))[0];
}

export function chunksOf(value: string) {
  const words = value.trim().replace(/\s+/g, ' ').split(' ').filter(Boolean);
  const chunks: string[] = [];
  for (let start = 0; start < words.length && chunks.length < 40; start += 130) {
    chunks.push(words.slice(start, start + 160).join(' ').slice(0, 1600));
    if (start + 160 >= words.length) break;
  }
  return chunks;
}
