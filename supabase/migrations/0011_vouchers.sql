-- Cierre de caja: control de vouchers del datáfono contra el sistema de ventas.
-- Solo el administrador del local ve y carga esta información.
-- Montos en pesos uruguayos, siempre numeric.

create table if not exists public.cierres_caja (
  id                  uuid primary key default gen_random_uuid(),
  local_id            uuid not null references public.locales (id) on delete cascade,
  fecha               date not null,
  turno               text not null check (turno in ('mediodia', 'noche')),
  notas               text not null default '',
  -- ¿El total del sistema de ventas incluye la propina? Define contra qué se compara.
  pos_incluye_propina boolean not null default true,
  creado_por          uuid references auth.users (id) on delete set null default auth.uid(),
  created_at          timestamptz not null default now(),
  unique (local_id, fecha, turno),
  unique (id, local_id)
);

-- Un reporte = un "Reporte de transacciones" impreso (un lote de una terminal).
create table if not exists public.cierre_reportes (
  id                uuid primary key default gen_random_uuid(),
  local_id          uuid not null,
  cierre_id         uuid not null,
  lote              text not null default '',
  terminal          text not null default '',
  fecha_hora        timestamptz,
  -- Rutas de las fotos en Storage (bucket "vouchers"). Un ticket largo puede ir en varias fotos.
  fotos             text[] not null default '{}',
  -- Totales impresos por marca: [{ marca, total_ventas, total_propinas, cantidad_ventas }]
  totales_impresos  jsonb not null default '[]'::jsonb,
  created_at        timestamptz not null default now(),
  foreign key (cierre_id, local_id) references public.cierres_caja (id, local_id) on delete cascade
);
create index if not exists cierre_reportes_cierre_idx on public.cierre_reportes (cierre_id);

create table if not exists public.cierre_vouchers (
  id                uuid primary key default gen_random_uuid(),
  local_id          uuid not null,
  cierre_id         uuid not null,
  reporte_id        uuid references public.cierre_reportes (id) on delete set null,
  cupon             text not null default '',
  marca             text not null default '',
  tarjeta_ultimos4  text not null default '',
  origen            text check (origen in ('NAC', 'INT')),
  importe           numeric(12,2) not null default 0 check (importe >= 0),
  propina           numeric(12,2) not null default 0 check (propina >= 0),
  total             numeric(12,2) generated always as (importe + propina) stored,
  editado_a_mano    boolean not null default false,
  created_at        timestamptz not null default now(),
  foreign key (cierre_id, local_id) references public.cierres_caja (id, local_id) on delete cascade
);
create index if not exists cierre_vouchers_cierre_idx on public.cierre_vouchers (cierre_id);
create index if not exists cierre_vouchers_reporte_idx on public.cierre_vouchers (reporte_id);

create table if not exists public.cierre_totales_pos (
  id             uuid primary key default gen_random_uuid(),
  local_id       uuid not null,
  cierre_id      uuid not null,
  marca          text not null,
  total_sistema  numeric(12,2) not null default 0 check (total_sistema >= 0),
  unique (cierre_id, marca),
  foreign key (cierre_id, local_id) references public.cierres_caja (id, local_id) on delete cascade
);

alter table public.cierres_caja       enable row level security;
alter table public.cierre_reportes    enable row level security;
alter table public.cierre_vouchers    enable row level security;
alter table public.cierre_totales_pos enable row level security;

create policy "admin cierres de caja" on public.cierres_caja
  for all using (public.es_admin(local_id)) with check (public.es_admin(local_id));
create policy "admin reportes de caja" on public.cierre_reportes
  for all using (public.es_admin(local_id)) with check (public.es_admin(local_id));
create policy "admin vouchers" on public.cierre_vouchers
  for all using (public.es_admin(local_id)) with check (public.es_admin(local_id));
create policy "admin totales del sistema" on public.cierre_totales_pos
  for all using (public.es_admin(local_id)) with check (public.es_admin(local_id));

-- ---------- Fotos: bucket privado, carpeta por local ----------
-- Rutas: <local_id>/<cierre_id>/<archivo>.jpg
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('vouchers', 'vouchers', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Local dueño de un archivo, a partir de su ruta (null si la ruta no empieza con un uuid).
create or replace function public.local_de_ruta(p_ruta text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when split_part(p_ruta, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then split_part(p_ruta, '/', 1)::uuid
  end
$$;

create policy "admin ve fotos de vouchers" on storage.objects
  for select using (bucket_id = 'vouchers' and public.es_admin(public.local_de_ruta(name)));
create policy "admin sube fotos de vouchers" on storage.objects
  for insert with check (bucket_id = 'vouchers' and public.es_admin(public.local_de_ruta(name)));
create policy "admin borra fotos de vouchers" on storage.objects
  for delete using (bucket_id = 'vouchers' and public.es_admin(public.local_de_ruta(name)));
