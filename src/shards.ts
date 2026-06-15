// Shard router. A request (and all of its payments) lives on exactly one shard,
// chosen by hash(requestId) % shardCount. The set of shards is fixed at startup
// from config; there is no resharding (per the assignment).
import { createHash } from "node:crypto";
import pg from "pg";
import { config } from "./config";

const { Pool } = pg;
type Pool = pg.Pool;

const pools: Pool[] = config.shardUrls.map(
  (connectionString) => new Pool({ connectionString }),
);

export const shardCount = pools.length;

export function shardIndexFor(requestId: string): number {
  // SHA-1 → first 4 bytes as a uint32, then modulo. Even spread for the random
  // UUID request ids we generate.
  const digest = createHash("sha1").update(requestId).digest();
  return digest.readUInt32BE(0) % shardCount;
}

export function poolForRequest(requestId: string): Pool {
  return pools[shardIndexFor(requestId)]!;
}

export function allPools(): Pool[] {
  return pools;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id          UUID PRIMARY KEY,
  status      TEXT NOT NULL DEFAULT 'pending',
  total       INT  NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payments (
  id              UUID PRIMARY KEY,
  request_id      UUID NOT NULL REFERENCES requests(id),
  idempotency_key UUID NOT NULL,
  store_id        TEXT NOT NULL,
  body            JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  error           TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_request_idx ON payments(request_id);
`;

export async function initSchema(): Promise<void> {
  await Promise.all(
    pools.map(async (pool, i) => {
      await pool.query(SCHEMA);
      console.log(`shard ${i} (${config.shardUrls[i]}) schema ready`);
    }),
  );
}
