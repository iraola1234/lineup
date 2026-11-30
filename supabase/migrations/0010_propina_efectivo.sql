-- Propina en efectivo: se junta en la semana y se divide en partes iguales entre los 7 días,
-- sumándose a la propina en tarjeta de cada día. Se guarda en propinas_semana (una fila por semana).
alter table public.propinas_semana
  add column if not exists efectivo numeric(12,2) not null default 0 check (efectivo >= 0);
