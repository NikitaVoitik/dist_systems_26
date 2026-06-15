// Transport layer: performs the fetch (with a per-request timeout) and returns
// the raw Response, retrying transient failures (network errors, timeouts, 429,
// 5xx) with exponential backoff. Reused verbatim from HW1.

const MAX_RETRIES = 5;
const BASE_DELAY_MS = 500;
const REQUEST_TIMEOUT_MS = 10_000;

export interface HttpRequest {
  method: string;
  url: string;
  headers?: Record<string, string>;
  json?: unknown;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function sendRequest(req: HttpRequest): Promise<Response> {
  const headers: Record<string, string> = { ...req.headers };
  let body: string | undefined;
  if (req.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(req.json);
  }

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    let reason: string;
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers,
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!isRetryableStatus(res.status) || attempt === MAX_RETRIES) {
        return res;
      }
      reason = `HTTP ${res.status}`;
    } catch (err) {
      if (attempt === MAX_RETRIES) throw err;
      reason =
        err instanceof Error
          ? err.name === "TimeoutError"
            ? `timeout after ${REQUEST_TIMEOUT_MS}ms`
            : err.message
          : String(err);
    }

    const delay = BASE_DELAY_MS * 2 ** attempt;
    const jitter = Math.floor(Math.random() * delay * 0.2);
    console.warn(
      `  … ${req.method} ${req.url} failed (${reason}); ` +
        `retry ${attempt + 1}/${MAX_RETRIES} in ${delay}ms`,
    );
    await sleep(delay + jitter);
  }

  throw new Error("sendRequest: exhausted retries");
}
