# Mobile labeling hub API (consumer notes)

This repository implements the **mobile client** for the Vexlum human-labeling subsystem. Canonical REST paths, OpenAPI, and database schema are owned by `image-scoring-backend` (`docs/technical/API_CONTRACT.md`, `docs/reference/api/openapi.yaml`).

Until those sources publish labeling endpoints, this app uses the provisional routes below (see `src/api/labelingHubClient.ts`).

## Provisional routes

| Method | Path | Purpose |
|--------|------|---------|
| `GET` | `/health` | Liveness check from Settings |
| `GET` | `/v1/batches` | List downloadable batches (`{ batches: LabelBatch[] }`) |
| `POST` | `/v1/batches/{batchId}/lease` | Lease up to `limit` tasks (`LeaseResponse`) |
| `POST` | `/v1/annotations` | Idempotent upload of `{ annotations: AnnotationEvent[] }` |

### Machine (local sync agent) routes

Implemented in [`labeling-hub/`](../labeling-hub/README.md) for development:

| Method | Path | Purpose |
|--------|------|---------|
| `POST` | `/v1/machine/batches` | Upsert batch manifest + tasks (machine token) |
| `GET` | `/v1/machine/annotations?after_seq=&limit=` | Annotations in order of arrival: `{ annotations, next_seq }`, at most 500 |
| `GET` | `/v1/machine/annotations?since=` | Deprecated. Filters on the phone's clock, so it skips late offline uploads |

### Pulling annotations

The hub stamps each event with `seq` when it arrives. Start at `after_seq=0`, then pass the returned `next_seq`. Events stored before the hub recorded arrivals have no `receivedAt`. The hub doesn't stamp `labelerId` yet, because all phones share one mobile token, so don't trust a value found there.

### Undo

The hub never deletes or rejects an event. Both pull routes return every event, including withdrawn ones, so the importer works out the current answer.

- Undoing an answer that never left the phone sends nothing.
- Undoing an answer the hub may have sends a new event with `answer.retracted: true` and `supersedesAnnotationId` set to that answer.
- A new answer to the same task names that withdrawal in `supersedesAnnotationId`.

The current answer is the latest event for the task that nothing supersedes. If that event is a withdrawal, the task has no answer.

## Payload alignment

Types in `src/types/labeling.ts` mirror the architecture document:

- Generic `LabelTask` with `mode`, `items`, `config.choices`, and experiment metadata
- Immutable `AnnotationEvent` with provenance (`client`, `interaction`, `schemaVersion`)

When backend contracts change, update types here only after the canonical OpenAPI changes.
