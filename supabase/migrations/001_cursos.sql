-- Base inicial para el aula online de Lula.
-- Ejecutar en un proyecto NUEVO de Supabase, nunca sobre la central de turnos.

create extension if not exists pgcrypto;

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  category text not null check (category in ('unas', 'pestanas', 'cejas')),
  description text not null default '',
  price_ars integer check (price_ars is null or price_ars >= 0),
  active boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.course_access (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id uuid not null references public.courses(id) on delete restrict,
  payment_provider text not null default 'mercadopago',
  payment_id text not null unique,
  purchased_at timestamptz not null default now(),
  access_until timestamptz not null,
  created_at timestamptz not null default now(),
  unique (user_id, course_id, payment_id),
  check (access_until > purchased_at)
);

create table if not exists public.payment_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  course_id uuid not null references public.courses(id) on delete restrict,
  expected_amount integer not null check (expected_amount > 0),
  currency text not null default 'ARS' check (currency = 'ARS'),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'refunded', 'cancelled')),
  preference_id text unique,
  payment_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists course_access_user_until_idx
  on public.course_access (user_id, access_until desc);

alter table public.courses enable row level security;
alter table public.course_access enable row level security;
alter table public.payment_orders enable row level security;

-- El catálogo activo es público; los precios se publican al completar el catálogo.
drop policy if exists "Public can read active courses" on public.courses;
create policy "Public can read active courses"
  on public.courses for select
  using (active = true);

-- La alumna solo puede consultar sus propios permisos; el pago nunca se inserta desde el navegador.
drop policy if exists "Students can read own course access" on public.course_access;
create policy "Students can read own course access"
  on public.course_access for select to authenticated
  using (auth.uid() = user_id and access_until > now());

drop policy if exists "Students can read own payment orders" on public.payment_orders;
create policy "Students can read own payment orders"
  on public.payment_orders for select to authenticated
  using (auth.uid() = user_id);

revoke all on public.course_access from anon, authenticated;
grant select on public.course_access to authenticated;
revoke all on public.payment_orders from anon, authenticated;
grant select on public.payment_orders to authenticated;
revoke all on public.courses from anon, authenticated;
grant select on public.courses to anon, authenticated;

-- Las filas iniciales quedan inactivas y sin precio hasta recibir la información real de Lula.
insert into public.courses (slug, title, category, description, active)
values
  ('tecnica-dual-system-unas', 'Técnica Dual System de uñas', 'unas', 'Video introductorio, documentación PDF, examen y certificado.', false),
  ('pestanas-clasicas', 'Pestañas clásicas', 'pestanas', 'Video introductorio, documentación PDF, examen y certificado.', false)
on conflict (slug) do nothing;
