import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { "Content-Type": "application/json" },
});

async function validSignature(signature: string, requestId: string, resourceId: string, secret: string) {
  const fields = Object.fromEntries(signature.split(",").map((item) => item.split("=", 2)));
  if (!fields.ts || !fields.v1) return false;
  const manifest = `id:${resourceId.toLowerCase()};request-id:${requestId};ts:${fields.ts};`;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(manifest)));
  const expected = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (expected.length !== fields.v1.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) difference |= expected.charCodeAt(index) ^ fields.v1.charCodeAt(index);
  return difference === 0;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const mpToken = Deno.env.get("MP_ACCESS_TOKEN");
  const webhookSecret = Deno.env.get("MP_WEBHOOK_SECRET");
  if (!url || !serviceKey || !mpToken || !webhookSecret) return json({ error: "Configuración incompleta" }, 503);

  const requestUrl = new URL(req.url);
  const resourceId = requestUrl.searchParams.get("data.id") ?? requestUrl.searchParams.get("id");
  const type = requestUrl.searchParams.get("type") ?? requestUrl.searchParams.get("topic");
  if (type !== "payment" || !resourceId) return json({ received: true });
  const signature = req.headers.get("x-signature") ?? "";
  const requestId = req.headers.get("x-request-id") ?? "";
  if (!requestId || !await validSignature(signature, requestId, resourceId, webhookSecret)) {
    return json({ error: "Firma inválida" }, 401);
  }

  const mpResponse = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(resourceId)}`, {
    headers: { Authorization: `Bearer ${mpToken}` },
  });
  const payment = await mpResponse.json().catch(() => ({}));
  if (!mpResponse.ok) return json({ error: "No se pudo verificar el pago" }, 502);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const orderId = payment.external_reference;
  if (!orderId) return json({ received: true });
  const { data: order, error: orderError } = await admin.from("payment_orders").select("*").eq("id", orderId).maybeSingle();
  if (orderError || !order) return json({ error: "Compra no encontrada" }, 404);
  if (order.payment_id && order.payment_id !== String(payment.id)) return json({ received: true });

  if (payment.status !== "approved") {
    const status = payment.status === "refunded" || payment.status === "charged_back" ? "refunded" : payment.status === "rejected" ? "rejected" : "pending";
    await admin.from("payment_orders").update({ status, payment_id: String(payment.id), updated_at: new Date().toISOString() }).eq("id", order.id);
    if (status === "refunded") await admin.from("course_access").delete().eq("payment_id", String(payment.id));
    return json({ received: true });
  }

  if (Number(payment.transaction_amount) !== order.expected_amount || payment.currency_id !== order.currency) {
    return json({ error: "El importe o la moneda no coincide" }, 409);
  }
  const approvedAt = new Date(payment.date_approved ?? Date.now());
  const accessUntil = new Date(approvedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  const { error: updateError } = await admin.from("payment_orders").update({
    status: "approved", payment_id: String(payment.id), updated_at: new Date().toISOString(),
  }).eq("id", order.id);
  if (updateError) return json({ error: "No se pudo guardar el estado del pago" }, 500);

  const { error: accessError } = await admin.from("course_access").upsert({
    user_id: order.user_id,
    course_id: order.course_id,
    payment_provider: "mercadopago",
    payment_id: String(payment.id),
    purchased_at: approvedAt.toISOString(),
    access_until: accessUntil.toISOString(),
  }, { onConflict: "payment_id" });
  if (accessError) return json({ error: "No se pudo habilitar el curso" }, 500);
  return json({ received: true });
});
