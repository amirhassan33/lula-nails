import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./cursos-config.js";

const status = document.querySelector("#account-status");
const dashboard = document.querySelector("#student-dashboard");
const coursesList = document.querySelector("#student-courses");
const logoutButton = document.querySelector("#logout-button");
let currentSession = null;
const configured = SUPABASE_URL.startsWith("https://") && !SUPABASE_URL.includes("PEGAR_") && SUPABASE_ANON_KEY.length > 30 && !SUPABASE_ANON_KEY.includes("PEGAR_");

if (!configured) {
  status.textContent = "La interfaz de alumnas está preparada. Falta conectar la base privada para activar las cuentas.";
  document.querySelectorAll("#signup-form input, #signup-form button, #login-form input, #login-form button").forEach((el) => { el.disabled = true; });
} else {
  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const paymentResult = new URLSearchParams(location.search).get("resultado");
  if (paymentResult === "exito") status.textContent = "Mercado Pago está confirmando tu compra. Tu curso aparecerá cuando recibamos la confirmación segura.";
  if (paymentResult === "pendiente") status.textContent = "Tu pago está pendiente. El curso se habilitará cuando Mercado Pago lo confirme.";
  if (paymentResult === "error") status.textContent = "El pago no se completó. Podés volver a intentar cuando el curso esté disponible.";

  const { data: catalog } = await supabase.from("courses").select("slug, price_ars, active");
  for (const button of document.querySelectorAll(".course-select")) {
    const course = catalog?.find((item) => item.slug === button.dataset.courseSlug);
    if (!course?.active || !Number.isInteger(course.price_ars) || course.price_ars < 1) {
      button.disabled = true;
      button.textContent = "Precio y apertura próximamente";
      continue;
    }
    button.disabled = false;
    button.textContent = `Comprar · $${course.price_ars.toLocaleString("es-AR")}`;
    button.addEventListener("click", async () => {
      if (!currentSession) {
        status.textContent = "Creá una cuenta o iniciá sesión antes de comprar el curso.";
        document.querySelector("#mi-cuenta").scrollIntoView({ behavior: "smooth" });
        return;
      }
      button.disabled = true;
      status.textContent = "Conectando con Mercado Pago…";
      const { data, error } = await supabase.functions.invoke("create-checkout", { body: { course_slug: button.dataset.courseSlug } });
      if (error || !data?.checkout_url) {
        status.textContent = data?.error ?? "No pudimos iniciar el pago. Probá más tarde.";
        button.disabled = false;
        return;
      }
      location.assign(data.checkout_url);
    });
  }

  async function showSession(session) {
    currentSession = session;
    logoutButton.hidden = !session;
    dashboard.hidden = !session;
    if (!session) return;
    document.querySelector("#student-email").textContent = session.user.email;
    const { data, error } = await supabase.from("course_access").select("access_until, courses(title, category)").gt("access_until", new Date().toISOString());
    coursesList.replaceChildren();
    if (error) {
      status.textContent = "No pudimos cargar tus cursos. Volvé a intentarlo más tarde.";
      return;
    }
    if (!data?.length) {
      coursesList.textContent = "Todavía no hay cursos activos asociados a esta cuenta.";
      return;
    }
    for (const access of data) {
      const row = document.createElement("article");
      row.className = "lesson-row";
      const title = document.createElement("strong");
      title.textContent = access.courses?.title ?? "Curso online";
      const expiry = document.createElement("small");
      expiry.textContent = `Acceso hasta ${new Date(access.access_until).toLocaleDateString("es-AR")}`;
      row.append(title, expiry);
      coursesList.append(row);
    }
  }

  document.querySelector("#signup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    status.textContent = "Creando cuenta…";
    const { error } = await supabase.auth.signUp({
      email: String(form.get("email")).trim(),
      password: String(form.get("password")),
      options: { data: { full_name: String(form.get("name")).trim() }, emailRedirectTo: location.origin + location.pathname },
    });
    status.textContent = error ? error.message : "Cuenta creada. Revisá tu correo para confirmar el registro y luego iniciá sesión.";
  });

  document.querySelector("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    status.textContent = "Iniciando sesión…";
    const { data, error } = await supabase.auth.signInWithPassword({ email: String(form.get("email")).trim(), password: String(form.get("password")) });
    status.textContent = error ? "No pudimos iniciar sesión. Revisá el correo y la contraseña." : "Sesión iniciada.";
    if (!error) await showSession(data.session);
  });

  logoutButton.addEventListener("click", async () => {
    await supabase.auth.signOut();
    dashboard.hidden = true;
    logoutButton.hidden = true;
    status.textContent = "Cerraste sesión.";
  });

  const { data: { session } } = await supabase.auth.getSession();
  await showSession(session);
  supabase.auth.onAuthStateChange((_event, nextSession) => { void showSession(nextSession); });
}
