import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { authConfig } from '../../config/auth';
import { HttpError } from '../../http/errors';

export const maxDocumentBytes = 5 * 1024 * 1024;
const directory = resolve(process.env.PRIVATE_DOCUMENT_DIR ?? 'uploads/private');
const bucket = process.env.DOCUMENT_BUCKET;
const client = bucket ? new S3Client({
  region: process.env.AWS_REGION ?? 'us-east-1',
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: !!process.env.S3_ENDPOINT,
}) : undefined;

export function decodeDocument(data: string, filename: string) {
  const match = /^data:(application\/pdf|image\/jpeg|image\/png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data);
  if (!match || match[2].length > Math.ceil(maxDocumentBytes / 3) * 4) {
    throw new HttpError(400, 'Document must be a PDF, JPEG or PNG up to 5 MB');
  }
  const bytes = Buffer.from(match[2], 'base64');
  const mime = match[1];
  const extension = filename.split('.').pop()?.toLowerCase();
  const valid = mime === 'application/pdf' && extension === 'pdf' && bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
    || mime === 'image/png' && extension === 'png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    || mime === 'image/jpeg' && (extension === 'jpeg' || extension === 'jpg') && bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
  if (!valid || bytes.length > maxDocumentBytes || bytes.toString('base64') !== match[2]) {
    throw new HttpError(400, 'Document bytes do not match the file name and format');
  }
  return { bytes, mime };
}

export async function scanDocument(bytes: Buffer) {
  const host = process.env.CLAMAV_HOST;
  if (!host) {
    if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Document scanning is unavailable');
    return;
  }
  const verdict = await new Promise<string>((done, fail) => {
    const socket = createConnection({ host, port: Number(process.env.CLAMAV_PORT ?? 3310) });
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    let response = '';
    socket.setTimeout(10000);
    socket.once('connect', () => {
      socket.write('zINSTREAM\0');
      socket.write(length);
      socket.write(bytes);
      socket.write(Buffer.alloc(4));
    });
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
      if (response.includes('\0')) {
        done(response.trim().replace(/\0$/, ''));
        socket.destroy();
      } else if (response.length > 2048) {
        socket.destroy(new Error('Invalid scanner reply'));
      }
    });
    socket.once('timeout', () => socket.destroy(new Error('Scanner timeout')));
    socket.once('error', fail);
    socket.once('close', () => fail(new Error('Scanner closed')));
  }).catch(() => {
    throw new HttpError(503, 'Document scanning is unavailable');
  });
  if (verdict.endsWith(' FOUND')) throw new HttpError(422, 'Document rejected by the content scanner');
  if (!verdict.endsWith(' OK')) throw new HttpError(503, 'Document scanning is unavailable');
}

export function documentKey() {
  return randomUUID();
}

export function storedKey(value: string) {
  return /^private:([a-f0-9-]{36})$/.exec(value)?.[1];
}

export async function putDocument(key: string, bytes: Buffer, mime: string) {
  if (client && bucket) {
    await client.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: bytes, ContentType: mime, ServerSideEncryption: process.env.DOCUMENT_SSE === 'AES256' ? 'AES256' : undefined,
    }));
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Private document storage is unavailable');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, key), bytes, { flag: 'wx', mode: 0o600 });
}

export async function readDocument(key: string) {
  if (client && bucket) {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!object.Body || !object.ContentLength || object.ContentLength > maxDocumentBytes) {
      if (object.Body && 'destroy' in object.Body) object.Body.destroy();
      throw new HttpError(404, 'Document is unavailable');
    }
    return Buffer.from(await object.Body.transformToByteArray());
  }
  if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Private document storage is unavailable');
  return readFile(join(directory, key));
}

export async function removeDocument(key: string) {
  if (client && bucket) {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    return;
  }
  if (process.env.NODE_ENV === 'production') throw new HttpError(503, 'Private document storage is unavailable');
  await unlink(join(directory, key)).catch((error) => {
    if (!error || error.code !== 'ENOENT') throw error;
  });
}

function signature(recordId: string, userId: string, until: number) {
  return createHmac('sha256', authConfig.jwtSecret).update(JSON.stringify(['document', recordId, userId, until])).digest();
}

export function signDocument(recordId: string, userId: string, now = Date.now()) {
  const expires = Math.floor(now / 1000) + 60;
  return { expires, proof: signature(recordId, userId, expires).toString('hex') };
}

export function verifyDocumentLink(recordId: string, userId: string, expires: number, proof: string, now = Date.now()) {
  const current = Math.floor(now / 1000);
  return Number.isSafeInteger(expires) && expires > current && expires <= current + 60
    && /^[a-f0-9]{64}$/.test(proof) && timingSafeEqual(Buffer.from(proof, 'hex'), signature(recordId, userId, expires));
}
