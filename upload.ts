#!/usr/bin/env -S pnpm exec tsx
import { readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { type Payment, postPayment } from "./paymentsClient";

const DEFAULT_URL = process.env.SERVER_URL ?? "http://35.238.81.141:8080";

const REQUIRED_COLUMNS = [
  "storeId",
  "coffeeType",
  "price",
  "currency",
  "loyaltyCardId",
] as const;

interface CliArgs {
  file: string;
  baseUrl: string;
}

function parseArgs(argv: string[]): CliArgs {
  let file: string | undefined;
  let baseUrl = DEFAULT_URL;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      printUsageAndExit(0);
    } else if (arg === "--url") {
      baseUrl = argv[++i] ?? "";
    } else if (arg.startsWith("--url=")) {
      baseUrl = arg.slice("--url=".length);
    } else if (!arg.startsWith("-") && file === undefined) {
      file = arg;
    } else {
      console.error(`Unknown argument: ${arg}`);
      printUsageAndExit(1);
    }
  }

  if (!file) printUsageAndExit(1);
  if (!baseUrl) {
    console.error("--url requires a value");
    process.exit(1);
  }
  return { file, baseUrl: baseUrl.replace(/\/+$/, "") };
}

function printUsageAndExit(code: number): never {
  const msg =
    "Usage: pnpm start <file.csv> [--url <baseUrl>]\n" +
    "\n" +
    "CSV columns (header row required): storeId,coffeeType,price,currency,loyaltyCardId\n" +
    "Optional column: idempotencyKey\n" +
    `Default server: ${DEFAULT_URL} (override with --url or SERVER_URL)`;
  (code === 0 ? console.log : console.error)(msg);
  process.exit(code);
}

export function rowToPayment(row: Record<string, string>, rowNumber: number): Payment {
  for (const col of REQUIRED_COLUMNS) {
    if (!row[col] || row[col]!.trim() === "") {
      throw new Error(`row ${rowNumber}: missing required column "${col}"`);
    }
  }
  const price = Number(row.price);
  if (!Number.isFinite(price)) {
    throw new Error(`row ${rowNumber}: price "${row.price}" is not a number`);
  }
  const idempotencyKey = row.idempotencyKey?.trim();
  return {
    storeId: row.storeId!.trim(),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    body: {
      coffeeType: row.coffeeType!.trim(),
      price,
      currency: row.currency!.trim(),
      loyaltyCardId: row.loyaltyCardId!.trim(),
    },
  };
}

async function uploadRow(
  baseUrl: string,
  row: Record<string, string>,
  rowNumber: number,
): Promise<{ ok: boolean; line: string }> {
  try {
    const payment = rowToPayment(row, rowNumber);
    const res = await postPayment(baseUrl, payment);
    if (res.ok) {
      return {
        ok: true,
        line: `  ✓ row ${rowNumber}: ${res.status} ${payment.body.coffeeType} (${payment.storeId})`,
      };
    }
    return { ok: false, line: `  ✗ row ${rowNumber}: ${res.status} ${res.detail}` };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { ok: false, line: `  ✗ ${reason}` };
  }
}

async function main(): Promise<void> {
  const { file, baseUrl } = parseArgs(process.argv.slice(2));

  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    console.error(`Could not read file: ${file}`);
    process.exit(1);
  }

  const rows = parse(raw, {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    trim: true,
  }) as Record<string, string>[];

  if (rows.length === 0) {
    console.error("CSV has no data rows.");
    process.exit(1);
  }

  console.log(`Uploading ${rows.length} payment(s) to ${baseUrl} ...\n`);

  const outcomes = await Promise.all(
    rows.map((row, i) => uploadRow(baseUrl, row, i + 1)),
  );

  for (const outcome of outcomes) console.log(outcome.line);

  const failed = outcomes.filter((o) => !o.ok).length;
  console.log(`\nDone: ✓ ${outcomes.length - failed} uploaded, ✗ ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
