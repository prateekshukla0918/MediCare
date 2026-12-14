# MediConnect 2.0 verification

All application and clinical tests below used disposable synthetic data. The benchmark host was Darwin arm64 on Apple Silicon with Node.js 26.14.0. Measurements used the local 2.0 build based on commit `509b863`.

## Measured results

| Workload | Environment | Result | Latency |
| --- | --- | --- | --- |
| Same-slot booking contention | One Express API and PostgreSQL 17.12 on loopback. 1,000 requests, 40 concurrent clients, one intended slot. | 1 reservation, 999 expected conflicts, zero unexpected responses. 858 ms elapsed in the live-embedding rehearsal. | p50 31 ms, p95 60 ms, p99 89 ms |
| Authenticated appointment reads | One Express API and SQLite on loopback. k6 2.4.0 at 60 arrivals/s for 10 seconds. 20 appointments in the test patient's list. | 600 successful requests, 59.98 requests/s observed. Zero failures and dropped iterations. | p50 3.36 ms, p95 11.03 ms, p99 23.71 ms |
| PostgreSQL recovery | Small synthetic PostgreSQL archive, restore plus reconciliation on localhost. | Logical restore 111 ms. Streaming age-encrypted restore and reconciliation 125 ms. Restore into a nonempty database was denied. | Single observed run for each restoration method |

The scheduling rehearsal also verified an exclusion constraint independently of the HTTP API, adjacent slot acceptance and rollback after an injected audit-write failure. Earlier repeated runs yielded one reservation and 999 expected conflicts. Latency numbers above are from the stated individual runs. None of these workloads establishes production capacity.

### Combined benchmark, 14 December 2026

| Run | Observed result |
| --- | --- |
| Combined benchmark, with Compose still running | k6 processed 597 of 600 offered reads at 59.69 requests/s. Three iterations were dropped, no HTTP requests failed, and p95 was 22.64 ms. The zero-drop gate failed. |
| Combined benchmark, isolated rerun | k6 processed 600 reads at 59.99 requests/s with zero HTTP failures and zero dropped iterations. p50/p95/p99 were 4.01/5.62/6.23 ms. The SQLite test patient had 20 appointments. |
| PostgreSQL contention, same combined rerun | 1 reservation and 999 expected conflicts at concurrency 40 in 598 ms. p50/p95/p99 were 22/32/52 ms. |
| PostgreSQL recovery, same combined rerun | Logical restore and reconciliation took 122 ms. Authenticated encrypted restore and reconciliation took 121 ms. A nonempty target was denied. |

The final combined run used the same host, repository base and local synthetic workload as described above. The workload was configured for 60 arrivals per second for 10 seconds. The first run's failure was recorded before the isolated rerun. These results describe local fixtures.

## Automated checks

- `npm run verify:api` exercises authentication, authorization, scheduling, records, timeline, chat, consent and SOAP contracts on temporary SQLite.
- `npm --prefix server run test:unit` runs two Vitest cases for bounded text splitting and deterministic embeddings response order. Supertest exercises readiness, metrics and trace privacy.
- `npm --prefix server run test:coverage` uses c8 across compiled server code and child processes. The observed run passed seven Node tests and reported 56.43% line and statement coverage, 65.9% branches and 85.71% functions. Browser and opt-in rehearsals are outside that coverage figure.
- `npm run verify:browser` passed seven Chromium journeys, including both booking entry points and a two-party consultation. With `TURN_SERVER_BIN` and `WEBRTC_IMPAIRMENT_TEST=true`, both peers selected relay candidates. Screen-track replacement and cleanup used synthetic display capture. Controlled loss caused audio-only mode, good samples restored video, and a simulated disconnect exercised ICE restart before media recovered.
- `REDIS_SERVER_BIN=/path/to/redis-server node --test tests/outbox-rehearsal.cjs` exercises worker loss before acknowledgment, two API replicas, waitlist expiry, shared throttling, analytics generation invalidation, and clean API shutdown during a Redis outage. The warm analytics fixture recorded 20 cache hits on 20 reads. Reads used SQL during the outage. Run from `server`.
- `MINIO_BIN=/path/to/minio CLAMD_BIN=/path/to/clamd node --test tests/s3-rehearsal.cjs` exercises native MinIO and ClamAV with harmless fixtures. Anonymous MinIO object reads were denied. ClamAV rejected a deterministic custom QA signature. Run from `server`. The source-built MinIO container also responded to `/minio/health/ready` when run as user `10001:10001`.
- `PG_BIN_DIR=/path/to/postgresql/bin TEST_ENCRYPTED_BACKUP=true node --test tests/postgres-rehearsal.cjs` uses a newly initialized cluster. Generate the PostgreSQL Prisma client first and put `age` and `age-keygen` on PATH. Restore the SQLite client with `npm run prisma:generate` after the rehearsal.
- `npm run verify:load` starts its own SQLite fixture. Point `K6_BIN` at k6 if needed. The first attempt failed because Node bound IPv6 while k6 chose IPv4. The runner now pins both to IPv4 and waits for that specific fixture process.

## Live model checks

| Component | Local provider and exercise | Observed result |
| --- | --- | --- |
| Speech-to-text | whisper.cpp 1.9.6, Whisper tiny.en, synthetic speech converted to WebM | Transcript matched the fixture symptom and activity. Revoked audio was discarded before processing. |
| Draft generation | llama.cpp 1.1.1, Qwen2.5-1.5B-Instruct Q4_K_M | After clarifying the extraction prompt, the model produced two cited statements. The fixture detected zero unknown citations and zero signed notes before authorized doctor review and signing. |
| Medical memory | llama.cpp 1.1.1, BGE-small-en-v1.5 Q4_K_M, PostgreSQL 17.12 and pgvector 0.8.2 | Three of three expected first results matched. A paraphrase retrieved a visit. PDF text cited its original source. Both cross-patient requests were denied, the revoked record disappeared, and an unsupported query abstained. |

These are integration checks on small versioned fixtures. They do not establish medical accuracy. Clinician-approved evaluation thresholds and a representative assessment are still pending.

To reproduce, bind local providers to `127.0.0.1`. With whisper.cpp start `whisper-server --convert --host 127.0.0.1 --port 18071 -m /path/to/ggml-tiny.en.bin`. Start llama.cpp chat on port 18072 with the Qwen GGUF and `--alias mediconnect-soap`. Start a separate llama.cpp instance on port 18073 with BGE-small, `--embedding --pooling cls` and its GGUF. Generate an audio clip from the `speechText` field in `server/tests/fixtures/clinical-eval-v1.json` and encode it as WebM. No private data is required.

From `server` after the SQLite build:

```bash
TEST_LIVE_AI=true \
  TEST_WHISPER_ENDPOINT=http://127.0.0.1:18071/inference \
  TEST_SOAP_ENDPOINT=http://127.0.0.1:18072/v1/chat/completions \
  TEST_AUDIO_WEBM=/absolute/path/to/synthetic.webm \
  node --test tests/auth-http.test.cjs
```

For live retrieval run the PostgreSQL rehearsal with `TEST_LIVE_EMBEDDING_ENDPOINT=http://127.0.0.1:18073/v1/embeddings` and the PostgreSQL client generated. PostgreSQL must have pgvector installed.

## Local deployment check

Run `bash tests/deploy/compose-smoke.sh` with a Docker daemon and Compose. The script starts a distinct project with generated credentials and a one-day TLS certificate. The local check passed readiness, HTTPS registration, HttpOnly cookie restoration, migration replay and the internal-metrics boundary. A session remained usable with one API replica stopped and that replica restarted. The test project is stopped at exit. External staging and an image rollback on that target remain pending.

Set `MEDICONNECT_SMOKE_PREVIOUS_API_IMAGE` to a previously built local API tag to also replace one replica with that image and check the existing session against the migrated database. In the local rollback rehearsal the prior API image accepted the current session directly before the script restored the incoming image. This rehearsal used the same application schema in both images.

Both production npm dependency audits reported zero vulnerabilities. Trivy 0.66.0 with `--severity HIGH,CRITICAL --exit-code 1` passed for the final distroless API and Alpine Nginx runtime images. These scans cover the two application images built by the image workflow. The supporting services and migration image are outside that scan scope.

## Browser and integration results

- [Screenshots](../README.md#screenshots) show the landing page and all three workspaces. Chromium also captured the mobile landing page and an active synthetic consultation.
- The final run of `npm run verify:browser` passed 11 tests with forced coturn relay, controlled impairment and screenshot capture. The API and unit checks passed seven Node tests and two Vitest cases. Redis worker crash recovery and waitlist verification passed in the native Redis rehearsal.
- The responsive suite renders 27 route and auth variants at 390, 768, 1024 and 1440 px. It checks document-level width and runs axe against ten representative desktop screens using the WCAG 2 and 2.1 AA tags. The keyboard test checks the skip link, mobile navigation focus and Escape behavior. This is an automated sample of accessibility behavior. Manual assistive technology coverage is pending.
- `npm --prefix client run lint`, strict TypeScript and `npm --prefix client run build` verify the frontend. Each route loads on demand. The old 1,084.21 kB minified entry bundle became a roughly 368 kB shared entry, and the lazy analytics route is roughly 449 kB. The new Vite build stays below the 500 kB warning threshold per chunk.
- [Clinical evaluation](CLINICAL_EVALUATION.md) records actual Whisper, Qwen and BGE results on synthetic material and acceptance criteria awaiting clinical review. The optional history test uses real Qwen and an authorized PDF containing an instruction that the evaluated model did not follow.
- [Full profile staging](STAGING.md) exercises Nginx HTTPS, authentication, two APIs, PostgreSQL migration replay and rollback, Redis workers, MinIO and ClamAV, coturn listener, Prometheus configuration and Grafana health. Provider inference, forced TURN media and queue failure recovery were also tested in the separate local rehearsals described above.

`PG_BIN_DIR=/path/to/postgresql/bin K6_BIN=/path/to/k6 npm run verify:benchmark` runs the k6 and PostgreSQL rehearsals together, then restores the generated SQLite client. Add `TEST_ENCRYPTED_BACKUP=true` with `age` and `age-keygen` on PATH to include the encrypted recovery check. Use the optional live provider environment variables listed above to also verify retrieval and the SOAP PDF security fixture.
