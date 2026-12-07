-- Usuarios (no admin) que pueden cargar los montos de propina: tarjeta de cada día y efectivo de la semana.
-- Los pagos los sigue marcando solo el admin.

alter table public.miembros add column if not exists puede_cargar_propinas boolean not null default false;

create or replace function public.carga_propinas(p_local uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.es_admin(p_local) or exists (
    select 1 from public.miembros
     where local_id = p_local and usuario_id = (select auth.uid()) and puede_cargar_propinas
  );
$$;
revoke all on function public.carga_propinas(uuid) from public, anon;
grant execute on function public.carga_propinas(uuid) to authenticated;

drop policy if exists "habilitado carga propinas del dia" on public.propinas_dia;
create policy "habilitado carga propinas del dia" on public.propinas_dia
  for all using (public.carga_propinas(local_id)) with check (public.carga_propinas(local_id));

drop policy if exists "habilitado carga efectivo" on public.propinas_semana;
create policy "habilitado carga efectivo" on public.propinas_semana
  for all using (public.carga_propinas(local_id)) with check (public.carga_propinas(local_id));
