import { useCallback, useEffect, useState } from 'react'
import { horasReales } from './semana'
import { supabase } from './supabase'
import type { Asignacion } from './types'

export type PagoPropina = {
  local_id: string
  lunes: string
  empleado_id: string
  monto: number
  pagado_en: string
  pagado_por: string | null
}

export type DiaPropina = {
  fecha: string
  /** Lo que se reparte ese día: tarjeta + su parte del efectivo. */
  monto: number
  /** Propina en tarjeta cargada ese día. */
  tarjeta: number
  /** Parte del efectivo de la semana que le toca al día (efectivo / 7). */
  efectivo: number
  /** Horas reales de ese día de quienes participan. */
  horas: number
  /** Pesos por hora trabajada ese día. */
  valorHora: number
  /** Cuántas personas se reparten la propina de ese día. */
  personas: number
}

export type PersonaPropina = {
  horas: number
  parte: number
  /** Lo que le tocó cada día (fecha → horas y pesos). */
  porDia: Map<string, { horas: number; parte: number }>
}

export type RepartoSemana = {
  /** Suma de la semana (tarjeta + efectivo). */
  total: number
  tarjeta: number
  efectivo: number
  /** Propina de días en los que nadie que participa trabajó (no se puede repartir). */
  sinRepartir: number
  horas: number
  dias: DiaPropina[]
  personas: Map<string, PersonaPropina>
}

/**
 * La propina en tarjeta se carga por día. El efectivo se junta en la semana y se divide
 * en partes iguales entre los 7 días, sumándose a la tarjeta de cada uno. Lo de cada día
 * se reparte ese mismo día entre quienes trabajaron, por igual por hora real (el ausente
 * no suma). A cada persona se le paga la suma de la semana.
 */
export function repartirPorDia(
  dias: string[],
  montos: Map<string, number>,
  turnos: Asignacion[],
  participa: (empleadoId: string) => boolean,
  efectivo = 0,
): RepartoSemana {
  const efectivoDia = dias.length ? efectivo / dias.length : 0
  const personas = new Map<string, PersonaPropina>()
  const resumen: DiaPropina[] = []
  let sinRepartir = 0
  for (const fecha of dias) {
    const tarjeta = montos.get(fecha) ?? 0
    const monto = tarjeta + efectivoDia
    const horasDia = new Map<string, number>()
    for (const a of turnos) {
      if (a.fecha_jornada !== fecha || !participa(a.empleado_id)) continue
      const h = horasReales(a)
      if (h > 0) horasDia.set(a.empleado_id, (horasDia.get(a.empleado_id) ?? 0) + h)
    }
    const horas = [...horasDia.values()].reduce((s, h) => s + h, 0)
    const valorHora = horas > 0 ? monto / horas : 0
    if (monto > 0 && horas === 0) sinRepartir += monto
    resumen.push({ fecha, monto, tarjeta, efectivo: efectivoDia, horas, valorHora, personas: horasDia.size })
    for (const [id, h] of horasDia) {
      const p = personas.get(id) ?? { horas: 0, parte: 0, porDia: new Map() }
      const parte = h * valorHora
      p.horas += h
      p.parte += parte
      p.porDia.set(fecha, { horas: h, parte })
      personas.set(id, p)
    }
  }
  for (const p of personas.values()) p.parte = Math.round(p.parte * 100) / 100
  return {
    total: resumen.reduce((s, d) => s + d.monto, 0),
    tarjeta: resumen.reduce((s, d) => s + d.tarjeta, 0),
    efectivo: efectivoDia * dias.length,
    sinRepartir,
    horas: resumen.reduce((s, d) => s + d.horas, 0),
    dias: resumen,
    personas,
  }
}

const fmt = new Intl.NumberFormat('es-UY', { maximumFractionDigits: 0 })
/** 12345.6 → "$ 12.346" */
export const fmtPesos = (n: number) => `$ ${fmt.format(Math.round(n))}`

/** Montos en tarjeta de cada día, efectivo de la semana y pagos registrados. */
export function usePropinaSemana(localId: string, lunes: string, domingo: string) {
  const [montos, setMontos] = useState<Map<string, number>>(new Map())
  const [efectivo, setEfectivo] = useState(0)
  const [pagos, setPagos] = useState<PagoPropina[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    if (!supabase) return
    const [m, p, e] = await Promise.all([
      supabase.from('propinas_dia').select('fecha, monto').eq('local_id', localId).gte('fecha', lunes).lte('fecha', domingo),
      supabase.from('pagos_propina').select('*').eq('local_id', localId).eq('lunes', lunes),
      supabase.from('propinas_semana').select('efectivo').eq('local_id', localId).eq('lunes', lunes).maybeSingle(),
    ])
    if (m.error || p.error || e.error) setError('No se pudo cargar la propina.')
    else {
      setMontos(new Map((m.data ?? []).map((x) => [x.fecha as string, Number(x.monto)])))
      setEfectivo(Number(e.data?.efectivo ?? 0))
      setPagos(((p.data ?? []) as PagoPropina[]).map((x) => ({ ...x, monto: Number(x.monto) })))
      setError(null)
    }
    setLoading(false)
  }, [localId, lunes, domingo])

  useEffect(() => {
    setLoading(true)
    setMontos(new Map())
    setEfectivo(0)
    setPagos([])
    reload()
  }, [reload])

  // Otro usuario puede cargar montos mientras la página está abierta: al volver a la pestaña se actualiza
  useEffect(() => {
    const alVolver = () => {
      if (document.visibilityState === 'visible') reload()
    }
    document.addEventListener('visibilitychange', alVolver)
    window.addEventListener('focus', alVolver)
    return () => {
      document.removeEventListener('visibilitychange', alVolver)
      window.removeEventListener('focus', alVolver)
    }
  }, [reload])

  /** ¿Los montos en pantalla siguen siendo los de la base? Si no, los recarga y devuelve false. */
  const verificarMontos = async () => {
    if (!supabase) return false
    const [m, e] = await Promise.all([
      supabase.from('propinas_dia').select('fecha, monto').eq('local_id', localId).gte('fecha', lunes).lte('fecha', domingo),
      supabase.from('propinas_semana').select('efectivo').eq('local_id', localId).eq('lunes', lunes).maybeSingle(),
    ])
    if (m.error || e.error) return false
    const frescos = new Map((m.data ?? []).map((x) => [x.fecha as string, Number(x.monto)]))
    const efectivoFresco = Number(e.data?.efectivo ?? 0)
    const iguales =
      Math.abs(efectivoFresco - efectivo) < 0.005 &&
      frescos.size === montos.size &&
      [...frescos].every(([f, n]) => Math.abs((montos.get(f) ?? -1) - n) < 0.005)
    if (!iguales) await reload()
    return iguales
  }

  /** Guarda (o borra, si es 0) la propina de un día. */
  const guardarDia = async (fecha: string, n: number) => {
    if (!supabase) return false
    const antes = montos
    const next = new Map(montos)
    if (n > 0) next.set(fecha, n)
    else next.delete(fecha)
    setMontos(next)
    const { error } =
      n > 0
        ? await supabase.from('propinas_dia').upsert({ local_id: localId, fecha, monto: n, actualizado_en: new Date().toISOString() }, { onConflict: 'local_id,fecha' })
        : await supabase.from('propinas_dia').delete().eq('local_id', localId).eq('fecha', fecha)
    if (error) setMontos(antes)
    return !error
  }

  /** Guarda el efectivo juntado en la semana (se reparte en partes iguales entre los 7 días). */
  const guardarEfectivo = async (n: number) => {
    if (!supabase) return false
    const antes = efectivo
    setEfectivo(n)
    const { error } = await supabase
      .from('propinas_semana')
      .upsert({ local_id: localId, lunes, efectivo: n, actualizado_en: new Date().toISOString() }, { onConflict: 'local_id,lunes' })
    if (error) setEfectivo(antes)
    return !error
  }

  const marcarPagados = async (filas: { empleado_id: string; monto: number }[]) => {
    if (!supabase || filas.length === 0) return true
    const ahora = new Date().toISOString()
    const nuevos = filas.map((f) => ({ local_id: localId, lunes, empleado_id: f.empleado_id, monto: f.monto, pagado_en: ahora, pagado_por: null }))
    const antes = pagos
    setPagos([...pagos.filter((p) => !filas.some((f) => f.empleado_id === p.empleado_id)), ...nuevos])
    const { data: u } = await supabase.auth.getUser()
    const { error } = await supabase
      .from('pagos_propina')
      .upsert(nuevos.map((n) => ({ ...n, pagado_por: u.user?.id ?? null })), { onConflict: 'local_id,lunes,empleado_id' })
    if (error) setPagos(antes)
    return !error
  }

  const desmarcar = async (empleadoIds: string[]) => {
    if (!supabase || empleadoIds.length === 0) return true
    const antes = pagos
    setPagos(pagos.filter((p) => !empleadoIds.includes(p.empleado_id)))
    const { error } = await supabase.from('pagos_propina').delete().eq('local_id', localId).eq('lunes', lunes).in('empleado_id', empleadoIds)
    if (error) setPagos(antes)
    return !error
  }

  return { montos, efectivo, pagos, loading, error, reload, verificarMontos, guardarDia, guardarEfectivo, marcarPagados, desmarcar }
}
