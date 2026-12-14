const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { gunzipSync } = require('node:zlib');
const { test } = require('node:test');
const express = require('express');
const supertest = require('supertest');

test('trace exporter reports HTTP and worker outcomes without sensitive fields', async () => {
  const packets = [];
  const collector = createServer(async (req, res) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const raw = Buffer.concat(parts);
    packets.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
  }).listen(0, '127.0.0.1');

  try {
    await once(collector, 'listening');
    process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = `http://127.0.0.1:${collector.address().port}/v1/traces`;
    const { observeHttp } = require('../dist/ops/telemetry');
    const { traceWorker, stopTracing } = require('../dist/ops/tracing');
    try {
      const app = express();
      app.use(observeHttp);
      app.get('/api/medical-records/:id', (_req, res) => res.sendStatus(204));
      await supertest(app).get('/api/medical-records/fixture-record?proof=fixture-proof').set('Authorization', 'Bearer fixture-bearer').expect(204);
      await assert.rejects(traceWorker(async () => { throw new Error('fixture-no-export'); }));
    } finally {
      await stopTracing();
    }
    const exported = packets.join('\n');
    assert.match(exported, /api\.request/);
    assert.match(exported, /outbox\.delivery/);
    assert.match(exported, /http\.response\.status_code/);
    assert.doesNotMatch(exported, /fixture-record|fixture-proof|fixture-bearer|fixture-no-export/);
  } finally {
    await new Promise((resolve) => collector.close(resolve));
  }
});
