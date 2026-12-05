-- Encargados que pueden armar los horarios de SU división (no de todo el local).
-- El admin lo habilita por usuario en Configuración → Usuarios.

alter table public.miembros add column if not exists puede_planificar boolean not null default false;

-- ¿Puede el usuario armar horarios de esta división? (p_area = área del empleado; p_momento null = cualquier momento)
create or replace function public.puede_planificar(p_local uuid, p_area uuid, p_momento text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.es_admin(p_local) or exists (
    select 1
      from public.miembros m
      join public.miembro_divisiones d on d.local_id = m.local_id and d.usuario_id = m.usuario_id
     where m.local_id = p_local
       and m.usuario_id = (select auth.uid())
       and m.puede_planificar
       and d.area_id = public.area_de_cierre(p_area)
       and (p_momento is null or d.momento = p_momento)
  );
$$;
revoke all on function public.puede_planificar(uuid, uuid, text) from public, anon;
grant execute on function public.puede_planificar(uuid, uuid, text) to authenticated;

-- Reemplazar turnos: el admin cambia cualquier cosa; un encargado habilitado solo puede
-- agregar, quitar o cambiar turnos de sus divisiones (lo demás del rango tiene que quedar igual).
create or replace function public.reemplazar_turnos(
  p_local    uuid,
  p_desde    date,
  p_hasta    date,
  p_empleado uuid  default null,
  p_filas    jsonb default '[]'::jsonb
)
returns setof public.asignaciones
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin boolean := public.es_admin(p_local);
begin
  if not v_admin and not exists (
    select 1 from miembros where local_id = p_local and usuario_id = (select auth.uid()) and puede_planificar
  ) then
    raise exception 'No tenés permiso para cambiar horarios';
  end if;

  if p_hasta < p_desde or p_hasta - p_desde > 45 then
    raise exception 'Rango de fechas inválido';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_filas) as f(fecha_jornada date, empleado_id uuid)
    where f.fecha_jornada not between p_desde and p_hasta
       or (p_empleado is not null and f.empleado_id <> p_empleado)
  ) then
    raise exception 'Hay turnos fuera del rango indicado';
  end if;

  -- Los empleados tienen que ser de este local
  if exists (
    select 1 from jsonb_to_recordset(p_filas) as f(empleado_id uuid)
    left join empleados e on e.id = f.empleado_id and e.local_id = p_local
    where e.id is null
  ) then
    raise exception 'Empleado inválido';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_filas) as f(tipo_turno_id uuid)
    left join tipos_turno t on t.id = f.tipo_turno_id and t.local_id = p_local
    where f.tipo_turno_id is not null and t.id is null
  ) then
    raise exception 'Tipo de turno inválido';
  end if;

  create temporary table if not exists _cambios_turnos (
    fecha_jornada date, empleado_id uuid, momento text
  ) on commit drop;
  truncate _cambios_turnos;

  with antes as (
    select a.fecha_jornada, a.empleado_id, a.inicio_plan, a.fin_plan, a.momento,
           a.horas_reales, a.ausente
      from asignaciones a
     where a.local_id = p_local and a.fecha_jornada between p_desde and p_hasta
       and (p_empleado is null or a.empleado_id = p_empleado)
  ), despues as (
    select f.fecha_jornada, f.empleado_id, f.inicio_plan, f.fin_plan,
           coalesce(f.momento, public.momento_por_hora(f.inicio_plan)) as momento,
           f.horas_reales::numeric(4,2) as horas_reales, coalesce(f.ausente, false) as ausente
      from jsonb_to_recordset(p_filas) as f(
        empleado_id uuid, fecha_jornada date, inicio_plan time, fin_plan time,
        momento text, horas_reales numeric, ausente boolean)
  ), cambios as (
    (select * from antes except all select * from despues)
    union all
    (select * from despues except all select * from antes)
  )
  insert into _cambios_turnos select fecha_jornada, empleado_id, momento from cambios;

  -- Un encargado solo puede tocar sus divisiones
  if not v_admin and exists (
    select 1 from _cambios_turnos x
      join empleados e on e.id = x.empleado_id
     where not public.puede_planificar(p_local, e.area_id, x.momento)
  ) then
    raise exception 'Solo podés cambiar turnos de tu división';
  end if;

  update cierres_division c
     set confirmado = false, confirmado_en = null, confirmado_por = null
    from _cambios_turnos x
    join empleados e on e.id = x.empleado_id
    join areas ar on ar.id = e.area_id
   where c.local_id = p_local and c.confirmado
     and c.fecha = x.fecha_jornada and c.area_id = coalesce(ar.cierra_con, ar.id) and c.momento = x.momento;

  delete from asignaciones
   where local_id = p_local
     and fecha_jornada between p_desde and p_hasta
     and (p_empleado is null or empleado_id = p_empleado);

  return query
  insert into asignaciones
    (local_id, empleado_id, fecha_jornada, tipo_turno_id, nombre_turno, color,
     inicio_plan, fin_plan, momento, horas_reales, ausente)
  select p_local, f.empleado_id, f.fecha_jornada, f.tipo_turno_id, f.nombre_turno, f.color,
         f.inicio_plan, f.fin_plan, coalesce(f.momento, public.momento_por_hora(f.inicio_plan)),
         f.horas_reales, coalesce(f.ausente, false)
    from jsonb_to_recordset(p_filas) as f(
      empleado_id uuid, fecha_jornada date, tipo_turno_id uuid, nombre_turno text,
      color text, inicio_plan time, fin_plan time, momento text, horas_reales numeric, ausente boolean
    )
  returning *;
end;
$$;
revoke all on function public.reemplazar_turnos(uuid, date, date, uuid, jsonb) from public, anon;
grant execute on function public.reemplazar_turnos(uuid, date, date, uuid, jsonb) to authenticated;

-- Días libres: también los marca un encargado habilitado, para la gente de su área
drop policy if exists "encargado marca dias libres" on public.dias_libres;
create policy "encargado marca dias libres" on public.dias_libres
  for all
  using (public.puede_planificar(local_id, (select e.area_id from public.empleados e where e.id = empleado_id), null))
  with check (public.puede_planificar(local_id, (select e.area_id from public.empleados e where e.id = empleado_id), null));
