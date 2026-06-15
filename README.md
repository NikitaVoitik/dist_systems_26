# async-payments

The HW1 payment flow, made **asynchronous** and backed by a **sharded relational
database**. A client submits a bulk request, gets an id back immediately, and
polls for status. A background worker creates each payment in the remote Central
System (harbour-cloud-26) and updates the request as it goes.

```
client ──POST /requests──▶ [ store in shard, status=pending ] ──▶ 202 { id }
client ──GET /requests/:id─▶ status + per-payment status

worker (every tick): scan shards for pending ──▶ for each payment, POST to remote ──▶ update statuses
```

## Run

```bash
pnpm install
pnpm db:up          # two Postgres shards via docker compose (ports 5433, 5434)
cp .env.example .env  # adjust DB_SHARDS / REMOTE_URL if needed
pnpm start
```

No Docker? Run two local Postgres instances on 5433/5434 with a `payments`
database and point `DB_SHARDS` at them.

## API

| Method | Path | Body / result |
|---|---|---|
| `POST` | `/requests` | `{ "payments": [ { storeId, body:{coffeeType,price,currency,loyaltyCardId} } ] }` → `202 { id, status:"pending", total, shard }` |
| `GET` | `/requests/:id` | `{ id, status, total, payments:[{ id, storeId, status, error }] }` |
| `GET` | `/health` | `{ ok, shards, remote }` |

```bash
ID=$(curl -s -XPOST localhost:8080/requests -H 'content-type: application/json' -d @sample.json | jq -r .id)
curl -s localhost:8080/requests/$ID | jq
```

## Config (env)

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `8080` | port this service listens on |
| `DB_SHARDS` | — (required) | comma-separated Postgres URLs; **count = shard count** |
| `REMOTE_URL` | deployed Toxiproxy instance | base URL of the remote Central System |
| `WORKER_INTERVAL_MS` | `1000` | how often the worker scans shards for pending requests |

## Design

**Async, store-first.** `POST /requests` does the minimum synchronously: validate,
write the request + its payment rows (all `pending`) in one transaction, return
the id. Nothing talks to the remote system on the request path — the client never
waits for it. (`server.ts`)

**Status model.** Tracked on both the request and each payment:

- payment: `pending → processing → done | failed`. A payment is `failed` only
  after `paymentsClient` exhausts its 5 retries — not on the first error.
- request: `pending → processing → done | partial | failed`, derived from its
  payments — **all done** → `done`, **all failed** → `failed`, **mixed** →
  `partial`. The poll response lists every payment's status, so the client sees
  exactly which ones failed. (`worker.ts`)

  Note: `failed`/`partial` is a status, not a rollback — payments that already
  succeeded at the remote system stay there. Idempotency keys (below) make a
  re-submit safe rather than double-charging.

**Sharding — `hash(requestId) % N`.** Each request and **all of its payments**
live on one shard, chosen by SHA-1 of the request id modulo the shard count.
Co-location means a poll touches exactly one shard, and the request→payments
foreign key stays within a single database. The shard count is purely static
config (`DB_SHARDS`); there is no resharding, so plain modulo is the right tool —
a consistent-hash ring would only earn its complexity if we needed minimal key
movement on resize. Server-generated random UUID ids spread evenly across shards
(~33% each over 3, measured). (`shards.ts`)

**Background worker.** A single in-process loop scans every shard, atomically
claims `pending` requests (`UPDATE ... FOR UPDATE SKIP LOCKED`), and processes
their payments in parallel, reusing HW1's `paymentsClient` (retry + backoff +
timeout) for the remote `POST /api/v1/payments`. (`worker.ts`)

**Exactly-once + crash recovery.** Every payment row carries a server-generated
idempotency key, sent on the remote call and reused across retries, so the remote
system dedups replays. Because all state is in Postgres (not memory):
- on boot, requests stuck in `processing` from a previous crash are requeued to
  `pending` (`recoverInterrupted`);
- reprocessing skips payments already `done` (`WHERE status <> 'done'`), so a
  restart never re-sends a succeeded payment.

## Files

| File | Concern |
|---|---|
| `src/config.ts` | env config (shard urls, remote, port) |
| `src/shards.ts` | shard router (`hash % N`), pools, schema |
| `src/server.ts` | HTTP API: submit + poll |
| `src/worker.ts` | background processing, status derivation, recovery |
| `src/paymentsClient.ts` | remote `POST /api/v1/payments` (reused from HW1) |
| `src/httpService.ts` | transport: retry + backoff + timeout (reused from HW1) |
