import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunksOf, embedBatch } from '../src/modules/memory/providers';

describe('medical memory provider contracts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('bounds indexing input and preserves overlapping passages', () => {
    const source = Array.from({ length: 420 }, (_, index) => `token${index}`).join(' ');
    const chunks = chunksOf(source);
    expect(chunks[1]).toMatch(/^token130 /);
    expect(chunks[0]).toContain('token130');
    expect(chunks.every((chunk) => chunk.length <= 1600)).toBe(true);
    expect(chunksOf('  ')).toEqual([]);
  });

  it('reorders indexed provider results and rejects incomplete results', async () => {
    vi.stubEnv('MEMORY_EMBEDDING_ENDPOINT', 'http://127.0.0.1:18073/v1/embeddings');
    const vector = (position: number) => Array.from({ length: 384 }, (_, index) => index === position ? 1 : 0);
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [
        { index: 1, embedding: vector(1) },
        { index: 0, embedding: vector(0) },
      ] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [
        { index: 1, embedding: vector(1) },
        { index: 1, embedding: vector(0) },
      ] })));
    vi.stubGlobal('fetch', fetch);
    expect((await embedBatch(['synthetic one', 'synthetic two'])).map((value) => JSON.parse(value!).indexOf(1))).toEqual([0, 1]);
    await expect(embedBatch(['synthetic one', 'synthetic two'])).rejects.toThrow('Invalid embedding response indices');
  });
});
