// Background worker. Every tick it scans every shard for `pending` requests,
// claims them, and creates each payment in the remote Central System. Payment
// outcomes drive the request's final status:
//   all done   -> done
//   all failed -> failed
//   mixed      -> partial
// A payment is `failed` only after paymentsClient exhausts its retries.
import pg from "pg";
import { config } from "./config";
import { allPools } from "./shards";
import { postPayment, type Payment } from "./paymentsClient";

type Pool = pg.Pool;

interface PaymentRow {
  id: string;
  idempotency_key: string;
  store_id: string;
  body: Payment["body"];
}

async function processRequest(pool: Pool, requestId: string): Promise<void> {
  // Skip payments already `done` so a restart / re-run never re-sends a success.
  const { rows } = await pool.query<PaymentRow>(
    `SELECT id, idempotency_key, store_id, body
       FROM payments WHERE request_id = $1 AND status <> 'done'`,
    [requestId],
  );

  await Promise.all(
    rows.map(async (row) => {
      await pool.query(
        `UPDATE payments SET status = 'processing', updated_at = now() WHERE id = $1`,
        [row.id],
      );
      const payment: Payment = {
        storeId: row.store_id,
        idempotencyKey: row.idempotency_key,
        body: row.body,
      };
      const res = await postPayment(config.remoteUrl, payment);
      if (res.ok) {
        await pool.query(
          `UPDATE payments SET status = 'done', error = NULL, updated_at = now() WHERE id = $1`,
          [row.id],
        );
      } else {
        await pool.query(
          `UPDATE payments SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`,
          [row.id, `${res.status} ${res.detail}`.trim()],
        );
      }
    }),
  );

  // Derive the request status from the full payment set.
  const { rows: counts } = await pool.query<{
    total: number;
    done: number;
    failed: number;
  }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'done')::int   AS done,
            count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM payments WHERE request_id = $1`,
    [requestId],
  );
  const { total, done, failed } = counts[0]!;
  let status: string;
  if (done === total) status = "done";
  else if (failed === total) status = "failed";
  else status = "partial";

  await pool.query(
    `UPDATE requests SET status = $2, updated_at = now() WHERE id = $1`,
    [requestId, status],
  );
}

async function claimAndProcess(pool: Pool): Promise<void> {
  // Atomically flip a batch of pending requests to `processing` and take them.
  // FOR UPDATE SKIP LOCKED keeps it safe even if ticks ever overlap.
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE requests SET status = 'processing', updated_at = now()
       WHERE id IN (
         SELECT id FROM requests WHERE status = 'pending'
         ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED
       )
       RETURNING id`,
  );
  for (const { id } of rows) {
    await processRequest(pool, id);
  }
}

let running = false;
async function tick(): Promise<void> {
  if (running) return; // never let a slow tick overlap the next one
  running = true;
  try {
    await Promise.all(
      allPools().map((pool) =>
        claimAndProcess(pool).catch((err) =>
          console.error("worker shard error:", err),
        ),
      ),
    );
  } finally {
    running = false;
  }
}

// A previous run may have crashed mid-flight, leaving requests stuck in
// `processing`. Requeue them; already-done payments are skipped on reprocessing.
export async function recoverInterrupted(): Promise<void> {
  await Promise.all(
    allPools().map((pool) =>
      pool.query(
        `UPDATE requests SET status = 'pending', updated_at = now() WHERE status = 'processing'`,
      ),
    ),
  );
}

export function startWorker(): void {
  setInterval(() => void tick(), config.workerIntervalMs).unref();
}
