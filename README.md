# csv-uploader

A tiny TypeScript CLI that reads a CSV of coffee payments and uploads each row
to the harbour-cloud payments API (`POST /api/v1/payments`). One row = one payment.

## Where the code lives

- **[`src/paymentsClient.ts`](./src/paymentsClient.ts)** — the interesting part:
  how a payment becomes a request (headers + JSON body) and how the response is
  read.
- **[`src/httpService.ts`](./src/httpService.ts)** — the transport layer: does
  the `fetch` (with a 10s per-request timeout) and returns the raw `Response`.
  Knows nothing about payments. Retries transient failures (network errors,
  timeouts, `429`, `5xx`) with exponential backoff, up to 5 times; a `4xx` is
  returned immediately (no point retrying it).
- **[`src/upload.ts`](./src/upload.ts)** — CLI plumbing: argument parsing,
  reading the CSV, and printing the summary.

## Install

```bash
pnpm install
```

## Usage

```bash
pnpm start <file.csv> [--url <baseUrl>]
```

By default it targets a local instance (`http://localhost:8080`) — start the
external system with `./gradlew bootRun` in `harbour-cloud-26`. Override the
target with `--url` or the `SERVER_URL` environment variable:

```bash
# local instance (default)
pnpm start sample.csv

# explicit target
pnpm start sample.csv --url http://localhost:8080
SERVER_URL=http://localhost:8080 pnpm start sample.csv
```

## CSV format

A header row is required. Columns:

| Column          | Required | Notes                                          |
| --------------- | -------- | ---------------------------------------------- |
| `storeId`       | yes      | Sent as the `Store-Id` header                  |
| `coffeeType`    | yes      | e.g. `LATTE`, `ESPRESSO`, `COLD_BREW`          |
| `price`         | yes      | Decimal, e.g. `4.50`                           |
| `currency`      | yes      | 3-letter ISO code, e.g. `EUR`                  |
| `loyaltyCardId` | yes      | Customer loyalty card id                       |

See [`sample.csv`](./sample.csv) for an example. The client generates an
`Idempotency-Key` per row itself, so a retried request is deduplicated by the
server (exactly-once) rather than creating a duplicate payment.

## Testing retries against Toxiproxy

`harbour-cloud-26` runs [Toxiproxy](https://github.com/Shopify/toxiproxy) in
front of the app (via its `compose.yaml`, started by `./gradlew bootRun`): proxy
on `:9091`, admin API on `:8474`. Point the uploader at `:9091` and inject faults
to exercise the retry/backoff in `httpService.ts`.

```bash
ADMIN=http://localhost:8474/proxies/spring-boot-app/toxics

# add 1.5s latency (requests still succeed, just slower)
curl -X POST $ADMIN -d '{"name":"lat","type":"latency","attributes":{"latency":1500}}'

# OR force connection resets (triggers the retry/backoff, then fails after 5)
curl -X POST $ADMIN -d '{"name":"rst","type":"reset_peer","attributes":{"timeout":0}}'

pnpm start sample.csv --url http://localhost:9091   # run through the proxy

# clean up
curl -X DELETE $ADMIN/lat
curl -X DELETE $ADMIN/rst
```

## Output

Each row prints a `✓`/`✗` line, followed by a summary. Rows that the server
rejects (HTTP 4xx) show the server's error detail. The process exits non-zero if
any row failed.
