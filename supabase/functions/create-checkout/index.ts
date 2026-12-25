import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("SITE_ORIGIN") ?? "https://nails-lula.vercel.app",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método no permitido" }, 405);

  const authorization = req.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return json({ error: "Iniciá sesión para comprar." }, 401);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const mpToken = Deno.env.get("MP_ACCESS_TOKEN");
  const siteUrl = Deno.env.get("SITE_URL");
  if (!url || !serviceKey || !mpToken || !siteUrl) return json({ error: "Falta configurar el servicio de pagos." }, 503);

  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const token = authorization.slice("Bearer ".length);
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  if (authError || !authData.user) return json({ error: "La sesión no es válida." }, 401);

  let body: { course_slug?: string };
  try { body = await req.json(); } catch { return json({ error: "Solicitud inválida." }, 400); }
  if (!body.course_slug || typeof body.course_slug !== "string") return json({ error: "Elegí un curso." }, 400);

  const { data: course, error: courseError } = await admin.from("courses")
    .select("id, slug, title, price_ars, active")
    .eq("slug", body.course_slug).eq("active", true).single();
  if (courseError || !course || !Number.isInteger(course.price_ars) || course.price_ars < 1) {
    return json({ error: "Este curso todavía no está habilitado para la venta." }, 409);
  }

  const { data: existing } = await admin.from("course_access").select("id, access_until")
    .eq("user_id", authData.user.id).eq("course_id", course.id).gt("access_until", new Date().toISOString()).limit(1).maybeSingle();
  if (existing) return json({ error: "Ya tenés acceso vigente a este curso." }, 409);

  const { data: order, error: orderError } = await admin.from("payment_orders").insert({
    user_id: authData.user.id,
    course_id: course.id,
    expected_amount: course.price_ars,
  }).select("id").single();
  if (orderError || !order) return json({ error: "No pudimos preparar la compra." }, 500);

  const preferenceResponse = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    headers: { Authorization: `Bearer ${mpToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      items: [{ id: course.slug, title: course.title, quantity: 1, currency_id: "ARS", unit_price: course.price_ars }],
      external_reference: order.id,
      notification_url: `${url}/functions/v1/mercadopago-webhook`,
      back_urls: {
        success: `${siteUrl}/cursos.html?resultado=exito`,
        pending: `${siteUrl}/cursos.html?resultado=pendiente`,
        failure: `${siteUrl}/cursos.html?resultado=error`,
      },
      auto_return: "approved",
      payer: { email: authData.user.email },
    }),
  });
  const preference = await preferenceResponse.json().catch(() => ({}));
  const checkoutUrl = preference.init_point;
  if (!preferenceResponse.ok || !checkoutUrl || !preference.id) {
    await admin.from("payment_orders").update({ status: "cancelled" }).eq("id", order.id);
    return json({ error: "Mercado Pago no pudo iniciar el pago." }, 502);
  }

  await admin.from("payment_orders").update({ preference_id: preference.id }).eq("id", order.id);
  return json({ checkout_url: checkoutUrl });
});
