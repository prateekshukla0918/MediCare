import 'dotenv/config';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
const provider = endpoint ? new TracerProvider({
  spanProcessors: [new BatchSpanProcessor({
    exporter: new OTLPTraceExporter({ url: endpoint, timeoutMillis: 3000 }),
    maxQueueSize: 512, maxExportBatchSize: 64, scheduledDelayMillis: 500,
  })],
}) : undefined;
const tracer = provider?.getTracer('mediconnect');

export function startHttpSpan(module: string, method: string) {
  return tracer?.startSpan('api.request', {
    kind: SpanKind.SERVER,
    attributes: { 'app.module': module, 'http.request.method': method },
  });
}

export async function traceWorker<T>(run: () => Promise<T>): Promise<T> {
  const span = tracer?.startSpan('outbox.delivery', { kind: SpanKind.CONSUMER });
  try {
    return await run();
  } catch (error) {
    span?.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span?.end();
  }
}

export async function stopTracing() {
  await provider?.shutdown().catch(() => {});
}
