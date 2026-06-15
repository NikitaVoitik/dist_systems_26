// HTTP front end. Accepts a bulk payment request, persists it to its shard, and
// returns an id the client polls. All processing happens later in the worker.
import express, { type Request, type Response, type NextFunction } from "express";
import { randomUUID } from "node:crypto";
import { config } from "./config";
import {
  poolForRequest,
  shardIndexFor,
  shardCount,
  initSchema,
} from "./shards";
import { recoverInterrupted, startWorker } from "./worker";

interface IncomingPayment {
  storeId?: string;
  idempotencyKey?: string;
  body?: {
    coffeeType?: string;
    price?: number;
    currency?: string;
    loyaltyCardId?: string;
  };
}

const app = express();
app.use(express.json({ limit: "5mb" }));

// Wrap async handlers so rejections reach the error middleware (Express 4).
const wrap =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

app.get("/health", (_req, res) => {
  res.json({ ok: true, shards: shardCount, remote: config.remoteUrl });
});

// Submit a bulk request: store every payment as `pending`, return the id.
app.post(
  "/requests",
  wrap(async (req, res) => {
    const payments: IncomingPayment[] = req.body?.payments;
    if (!Array.isArray(payments) || payments.length === 0) {
      res
        .status(400)
        .json({ error: "body must be { payments: [...] } with >= 1 payment" });
      return;
    }
    for (const [i, p] of payments.entries()) {
      if (!p?.storeId || !p?.body?.coffeeType) {
        res
          .status(400)
          .json({ error: `payment ${i} missing storeId or body.coffeeType` });
        return;
      }
    }

    const requestId = randomUUID();
    const pool = poolForRequest(requestId);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO requests (id, status, total) VALUES ($1, 'pending', $2)`,
        [requestId, payments.length],
      );
      for (const p of payments) {
        await client.query(
          `INSERT INTO payments (id, request_id, idempotency_key, store_id, body)
             VALUES ($1, $2, $3, $4, $5)`,
          [
            randomUUID(),
            requestId,
            p.idempotencyKey ?? randomUUID(), // server-generated => exactly-once on retry
            p.storeId!, // validated above

            JSON.stringify(p.body),
          ],
        );
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    res.status(202).json({
      id: requestId,
      status: "pending",
      total: payments.length,
      shard: shardIndexFor(requestId),
    });
  }),
);

// Poll a request: its status plus every payment's status (so the client sees
// exactly which ones failed).
app.get(
  "/requests/:id",
  wrap(async (req, res) => {
    const id = req.params.id!;
    const pool = poolForRequest(id);

    const { rows: reqRows } = await pool.query(
      `SELECT id, status, total, created_at, updated_at FROM requests WHERE id = $1`,
      [id],
    );
    if (reqRows.length === 0) {
      res.status(404).json({ error: "request not found" });
      return;
    }

    const { rows: payRows } = await pool.query(
      `SELECT id, store_id, status, error FROM payments
         WHERE request_id = $1 ORDER BY created_at`,
      [id],
    );

    const request = reqRows[0]!;
    res.json({
      id: request.id,
      status: request.status,
      total: request.total,
      shard: shardIndexFor(id),
      createdAt: request.created_at,
      updatedAt: request.updated_at,
      payments: payRows.map((p) => ({
        id: p.id,
        storeId: p.store_id,
        status: p.status,
        error: p.error,
      })),
    });
  }),
);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "internal error" });
});

async function main(): Promise<void> {
  await initSchema();
  await recoverInterrupted();
  startWorker();
  app.listen(config.port, () => {
    console.log(
      `async-payments listening on :${config.port} | ${shardCount} shard(s) | remote=${config.remoteUrl}`,
    );
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
