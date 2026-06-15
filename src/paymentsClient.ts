// Builds the POST /api/v1/payments request to the remote Central System and
// interprets the response. The network call (with retry) is delegated to
// ./httpService.ts. Reused from HW1.
import { sendRequest } from "./httpService";

export interface Payment {
  storeId: string;
  idempotencyKey: string;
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
  const headers: Record<string, string> = {
    "Store-Id": payment.storeId,
    "Idempotency-Key": payment.idempotencyKey,
  };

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
