// Builds the POST /api/v1/payments request and interprets the response.
// The network call is delegated to ./httpService.ts.
import { sendRequest } from "./httpService";

export interface Payment {
  storeId: string;
  idempotencyKey?: string;
  body: {
    coffeeType: string;
    price: number;
    currency: string;
    loyaltyCardId: string;
  };
}

export interface PaymentResult {
  ok: boolean;
  status: number;
  detail: string;
}

export async function postPayment(
  baseUrl: string,
  payment: Payment,
): Promise<PaymentResult> {
  const headers: Record<string, string> = { "Store-Id": payment.storeId };
  if (payment.idempotencyKey) headers["Idempotency-Key"] = payment.idempotencyKey;

  const res = await sendRequest({
    method: "POST",
    url: `${baseUrl}/api/v1/payments`,
    headers,
    json: payment.body,
  });

  let detail = "";
  if (!res.ok) {
    try {
      const problem = (await res.json()) as { detail?: string; message?: string };
      detail = problem.detail ?? problem.message ?? JSON.stringify(problem);
    } catch {
      detail = await res.text();
    }
  }
  return { ok: res.ok, status: res.status, detail };
}
