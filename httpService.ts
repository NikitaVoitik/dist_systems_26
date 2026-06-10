// Transport layer: performs the fetch and returns the raw Response, retrying
// transient failures (network errors, 429, 5xx) with exponential backoff.

const MAX_RETRIES = 5;
const BASE_DELAY_MS = 500;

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
      const res = await fetch(req.url, { method: req.method, headers, body });
      if (!isRetryableStatus(res.status) || attempt === MAX_RETRIES) {
        return res;
      }
      reason = `HTTP ${res.status}`;
    } catch (err) {
      if (attempt === MAX_RETRIES) throw err;
      reason = err instanceof Error ? err.message : String(err);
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
