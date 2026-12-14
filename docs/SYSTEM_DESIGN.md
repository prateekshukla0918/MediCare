# MediConnect 2.0 system design

## Development and production-like topology

```mermaid
flowchart LR
 B[Current React SPA] --> V[Vite development proxy]
 V --> E[Express and Socket.IO process]
 E --> P[Prisma and SQLite]
```

```mermaid
flowchart LR
 B[Browser] --> N[Nginx TLS]
 N --> A[Stateless API replicas and socket gateways]
 A --> D[(PostgreSQL and pgvector)]
 A --> R[(Redis)]
 A --> S[Private object storage]
 D --> O[Outbox relay]
 O --> Q[BullMQ on Redis]
 Q --> W[Workers]
 W --> D
 W --> S
 W --> M[Transcription, SOAP and embedding endpoints]
 A --> C[ClamAV]
 A --> P[Prometheus and OpenTelemetry]
 B <-->|ICE media relay when required| T[coturn]
```

Keep identity, scheduling, consultations, records, prescribing and administration in a modular monolith. Controllers parse Zod schemas and authorize commands, services own invariants and transactions, repositories own Prisma queries and projections. React features share a typed HTTP client and TanStack Query keys scoped to the active session. Purge private caches on logout and account switch.

## Booking and event delivery

```mermaid
sequenceDiagram
 participant P as Patient
 participant A as Scheduling service
 participant D as PostgreSQL
 participant W as Relay and workers
 P->>A: Book slot with request key
 A->>D: Validate schedule and insert booking, consultation, result and event together
 alt Conflict with active interval
 D-->>A: Constraint violation
 A-->>P: Conflict and refresh slots
 else Committed
 A-->>P: Confirmed booking
 W->>D: Claim committed event
 W->>W: Deliver notification and invalidate caches
 end
```

Store UTC instants and clinic IANA timezones. Calculate slots in clinic time and test daylight-saving gaps and repeated hours. Preserve the effective blocked end including the buffer. Use a PostgreSQL GiST exclusion constraint with btree_gist for doctor equality and overlapping half-open timestamp ranges on active bookings. Add end-after-start checks. Use a reviewed SQL migration for constraints Prisma cannot express. Key idempotency records by actor, operation and key, bind them to a request digest and return the committed result on repeat. Conditional updates check expected state and version. Confirmed visits can start or cancel, active consultations can complete, terminal visits require a new booking. Commit paired state changes together.

Maintain indexed waitlist preferences, enqueue time and offer expiry. On slot release a worker locks eligible requests, issues one time-limited hold and atomically converts a claimed hold to a booking. Include holds in resource occupancy. Publish events from a transactional outbox with bounded retries, backoff and dead letters. Consumers persist processed event IDs with their effects. Redis supports ephemeral caching, queue transport and socket fanout. PostgreSQL remains authoritative during cache loss. Use separate Redis eviction policies for cache and queues.

## Migration and persistence

Rehearse on an isolated copy with approved handling. Inventory invalid status values, overlapping active visits, orphan links, fees and timezones before transforming data. Preserve IDs, normalize states, use decimal money and index doctor/time, patient/time and user/unread queries. Add tables for sessions, messages, offers, outbox, consent, transcript segments, SOAP revisions and source chunks. Backfill and reconcile row counts, relationships and representative queries. Freeze writes for final copy, verify and switch connections. Keep a protected snapshot and rollback window. Once new writes start, rollback requires reconciling those writes. A planned maintenance window avoids dual-write drift.

## Consultation and clinical AI

Authorized participants negotiate WebRTC offers, answers and ICE candidates via Socket.IO. Prefer peer media with STUN discovery and use short-lived TURN credentials for relay. Replace the outbound video track for screen sharing. Use getStats to track loss, RTT and bitrate, reduce resolution or switch to audio, then renegotiate or restart ICE after network changes. Persist chat before acknowledgement, deduplicate by sender and client message ID and replay after the last confirmed sequence. An SFU adds cost and is unnecessary for the initial two-party design.

Capture audio only within a recorded consent interval. Store encrypted segments privately and let a local transcription worker produce timestamped text. Validate generated SOAP drafts against a schema and attach segment references. The clinician edits and approves a version before it enters the clinical timeline. Restrict jobs and derived content when consent changes. The retrieval worker indexes approved material with patient, source version and access metadata. Filter by authorized patient and source permissions before vector ranking and recheck access on citation reads. Treat retrieved text as untrusted data. Return dated source references or abstain. Use synthetic longitudinal cases to evaluate unsupported statements, omissions, retrieval quality and cross-patient isolation.

## Deployment and operations

Use Compose for local PostgreSQL, Redis, private S3-compatible storage, coturn, API, worker and Nginx. An AWS-compatible deployment can map containers to ECS, data to RDS, S3 and managed Redis, with coturn on a publicly routable host supporting UDP. Use TLS, private database networks, scoped service identities, rotated secrets and short-lived object access. Cookie sessions require CSRF and origin checks. For multiple socket replicas configure shared adapter and affinity if long polling is enabled. Enforce upload limits, quarantine and content inspection. Log access decisions with opaque IDs, omit clinical payloads, and restrict audit retention and access.

GitHub Actions builds and tests the application and scans runtime images. Deployment is a separate operator step. Deploy compatible migrations before rolling updates. Track request latency, conflict rates, queue age, socket reconnects and restore success. Rehearse encrypted backup restoration and point-in-time recovery. Set SLOs and recovery objectives with the operator after baseline measurement. Async delivery trades immediate visibility for retryability. A single relational source simplifies permissions and transactions while keeping replicas and workers independently scalable.

## Implemented data relationships

```mermaid
erDiagram
    USER ||--o{ AUTH_SESSION : authenticates
    PATIENT_PROFILE ||--o{ APPOINTMENT : books
    DOCTOR_PROFILE ||--o{ APPOINTMENT : attends
    APPOINTMENT ||--o| CONSULTATION : records
    APPOINTMENT ||--o{ CONSULTATION_MESSAGE : stores
    APPOINTMENT ||--o| CONSULTATION_CAPTURE : gates
    CONSULTATION_CAPTURE ||--o{ CAPTURE_SEGMENT : contains
    APPOINTMENT ||--o{ SOAP_DRAFT : prepares
    SOAP_DRAFT ||--o| SIGNED_CLINICAL_NOTE : approved_as
    PATIENT_PROFILE ||--o{ WAITLIST_ENTRY : requests
    WAITLIST_ENTRY ||--o{ WAITLIST_OFFER : receives
    WAITLIST_OFFER ||--|| APPOINTMENT : holds
    OUTBOX_EVENT ||--o| PROCESSED_EVENT : applied_as
    PATIENT_PROFILE ||--o{ MEDICAL_MEMORY_CHUNK : scopes
```

On the recording path, each participant consents to the current revision. Audio chunks are attributed to a speaker and rejected if consent changes. Provider output is stored only after the worker rechecks the revision. After completion the treating doctor can generate a draft, inspect transcript evidence, edit it and sign a separate version. Review practice with a synthetic draft cannot produce a signed clinical note.

The retrieval worker extracts bounded text from supported sources, embeds the chunks and stores them in PostgreSQL. Retrieval applies patient and live source permissions before ranking. Search returns source-linked excerpts and abstains when evidence is insufficient. A Redis outage delays live notifications or cache benefits while PostgreSQL stays authoritative for bookings and persistent records.

The redacted operational trace fixture, ARM production-like Compose rehearsal and local model evaluation are documented in [verification notes](VERIFICATION.md), [staging](STAGING.md) and [clinical evaluation](CLINICAL_EVALUATION.md). External deployment and clinical acceptance remain pending.
