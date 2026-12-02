import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'

/* =============================================================
   Tipos
   ============================================================= */

export type Turno = 'mediodia' | 'noche'
export const TURNOS: Record<Turno, string> = { mediodia: 'Mediodía', noche: 'Noche' }

export type CierreCaja = {
  id: string
  local_id: string
  fecha: string
  turno: Turno
  notas: string
  pos_incluye_propina: boolean
  created_at: string
}

export type TotalImpreso = { lote?: string; terminal?: string; marca: string; total_ventas: number; total_propinas: number; cantidad_ventas: number }

export type Reporte = {
  id: string
  cierre_id: string
  lote: string
  terminal: string
  fecha_hora: string | null
  fotos: string[]
  totales_impresos: TotalImpreso[]
}

export type Voucher = {
  id: string
  cierre_id: string
  reporte_id: string | null
  cupon: string
  marca: string
  tarjeta_ultimos4: string
  origen: 'NAC' | 'INT' | null
  importe: number
  propina: number
  total: number
  editado_a_mano: boolean
  created_at?: string
}

export type TotalPos = { id: string; cierre_id: string; marca: string; total_sistema: number }

/** Lo que devuelve la lectura con IA. */
export type Lectura = {
  lote: string
  terminal: string
  fecha: string
  hora: string
  vouchers: { lote?: string; terminal?: string; cupon: string; marca: string; tarjeta_ultimos4: string; origen: string; importe: number; propina: number }[]
  totales_impresos: TotalImpreso[]
}

/* =============================================================
   Cálculos (sin efectos)
   ============================================================= */

const redondear = (n: number) => Math.round(n * 100) / 100
export const iguales = (a: number, b: number) => Math.abs(a - b) < 0.005

/** Nombre de la marca tal como viene impresa, normalizado para comparar ("VISA  debito" → "VISA DEBITO"). */
export const marcaImpresa = (m: string) =>
  m
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[[\]$-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()

/** Marcas que maneja el sistema de ventas: un solo total por marca (crédito y débito juntos). */
export const MARCAS = ['Visa', 'Mastercard', 'Amex', 'OCA', 'Cabal', 'Diners', 'Creditel', 'Passcard', 'Anda', 'Líder'] as const

/** "VISA DEBITO" → "Visa", "MAESTRO" → "Mastercard". */
export function marcaBase(m: string): string {
  const s = marcaImpresa(m)
  if (!s) return 'Sin marca'
  if (s.includes('VISA') || s.includes('ELECTRON')) return 'Visa'
  if (s.includes('MASTER') || s.includes('MAESTRO')) return 'Mastercard'
  if (s.includes('AMEX') || s.includes('AMERICAN')) return 'Amex'
  if (/\bOCA\b/.test(s)) return 'OCA'
  if (s.includes('CABAL')) return 'Cabal'
  if (s.includes('DINERS')) return 'Diners'
  if (s.includes('CREDITEL')) return 'Creditel'
  if (s.includes('PASSCARD')) return 'Passcard'
  if (/\bANDA\b/.test(s)) return 'Anda'
  if (s.includes('LIDER')) return 'Líder'
  return s.charAt(0) + s.slice(1).toLowerCase()
}

export type ControlLectura = {
  reporteId: string
  lote: string
  marca: string
  leidos: number
  sumaLeida: number
  propinasLeidas: number
  impreso: TotalImpreso | null
  ok: boolean
}

/** Por cada reporte y marca: ¿la suma y la cantidad leídas coinciden con lo impreso? */
export function controlarLectura(reportes: Reporte[], vouchers: Voucher[]): ControlLectura[] {
  const out: ControlLectura[] = []
  for (const r of reportes) {
    const suyos = vouchers.filter((v) => v.reporte_id === r.id)
    const marcas = new Set([...r.totales_impresos.map((t) => marcaImpresa(t.marca)), ...suyos.map((v) => marcaImpresa(v.marca))])
    for (const m of marcas) {
      const leidos = suyos.filter((v) => marcaImpresa(v.marca) === m)
      const impreso = r.totales_impresos.find((t) => marcaImpresa(t.marca) === m) ?? null
      const sumaLeida = redondear(leidos.reduce((s, v) => s + v.importe + v.propina, 0))
      const propinasLeidas = redondear(leidos.reduce((s, v) => s + v.propina, 0))
      const ok = !!impreso && iguales(sumaLeida, impreso.total_ventas) && (!impreso.cantidad_ventas || impreso.cantidad_ventas === leidos.length)
      out.push({ reporteId: r.id, lote: r.lote, marca: m, leidos: leidos.length, sumaLeida, propinasLeidas, impreso, ok })
    }
  }
  return out
}

/** Vouchers con la misma tarjeta (últimos 4) y el mismo total dentro del cierre. */
export function posiblesDuplicados(vouchers: Voucher[]): Set<string> {
  const grupos = new Map<string, string[]>()
  for (const v of vouchers) {
    if (!v.tarjeta_ultimos4) continue
    const k = `${v.tarjeta_ultimos4}|${redondear(v.importe + v.propina)}`
    grupos.set(k, [...(grupos.get(k) ?? []), v.id])
  }
  return new Set([...grupos.values()].filter((ids) => ids.length > 1).flat())
}

/** Propina mayor al 25 % del importe: posible error de tipeo. */
export const propinaAlta = (v: Pick<Voucher, 'importe' | 'propina'>) => v.propina > 0 && v.propina > v.importe * 0.25

export type FilaMarca = { marca: string; cantidad: number; importe: number; propinas: number; total: number; comparado: number; sistema: number | null; diferencia: number | null }

/** Vouchers contra el sistema de ventas, por marca (crédito y débito juntos). */
export function compararConSistema(vouchers: Voucher[], totales: TotalPos[], incluyePropina: boolean) {
  const marcas = new Set([...vouchers.map((v) => marcaBase(v.marca)), ...totales.map((t) => t.marca)])
  const filas: FilaMarca[] = [...marcas]
    .map((marca) => {
      const vs = vouchers.filter((v) => marcaBase(v.marca) === marca)
      const importe = redondear(vs.reduce((s, v) => s + v.importe, 0))
      const propinas = redondear(vs.reduce((s, v) => s + v.propina, 0))
      const total = redondear(importe + propinas)
      const comparado = incluyePropina ? total : importe
      const t = totales.find((x) => x.marca === marca)
      return { marca, cantidad: vs.length, importe, propinas, total, comparado, sistema: t ? t.total_sistema : null, diferencia: t ? redondear(comparado - t.total_sistema) : null }
    })
    .sort((a, b) => b.total - a.total || a.marca.localeCompare(b.marca))
  const suma = (k: 'cantidad' | 'importe' | 'propinas' | 'total' | 'comparado') => redondear(filas.reduce((s, f) => s + f[k], 0))
  const conSistema = filas.filter((f) => f.sistema !== null)
  const sistema = conSistema.length ? redondear(conSistema.reduce((s, f) => s + (f.sistema ?? 0), 0)) : null
  return {
    filas,
    total: {
      cantidad: suma('cantidad'),
      importe: suma('importe'),
      propinas: suma('propinas'),
      total: suma('total'),
      comparado: suma('comparado'),
      sistema,
      diferencia: sistema === null ? null : redondear(suma('comparado') - sistema),
    },
  }
}

/** "02/12/26" + "17:24" → ISO con hora de Uruguay. */
export function fechaHoraTicket(fecha: string, hora: string): string | null {
  const m = fecha.match(/(\d{1,2})\D(\d{1,2})\D(\d{2,4})/)
  if (!m) return null
  const [, d, mes, a] = m
  const anio = a.length === 2 ? `20${a}` : a
  const h = hora.match(/(\d{1,2}):(\d{2})/)
  return `${anio}-${mes.padStart(2, '0')}-${d.padStart(2, '0')}T${h ? `${h[1].padStart(2, '0')}:${h[2]}` : '00:00'}:00-03:00`
}

const numero = (n: unknown) => {
  const x = typeof n === 'number' ? n : Number(String(n ?? '').replace(/[^\d.-]/g, ''))
  return Number.isFinite(x) && x >= 0 ? redondear(x) : 0
}

/**
 * Junta una lectura nueva con lo que ya tiene el cierre: un reporte por lote + terminal
 * y un voucher por lote + cupón (si el cupón ya estaba, no se repite).
 */
export function combinarLectura(lectura: Lectura, fotos: string[], reportes: Reporte[], vouchers: Voucher[]) {
  const clave = (lote: string, terminal: string) => `${lote.trim()}|${terminal.trim()}`
  const grupos = new Map<string, { lote: string; terminal: string }>()
  const deVoucher = (v: { lote?: string; terminal?: string }) => ({ lote: (v.lote || lectura.lote || '').trim(), terminal: (v.terminal || lectura.terminal || '').trim() })
  for (const v of [...lectura.vouchers, ...lectura.totales_impresos]) {
    const g = deVoucher(v)
    grupos.set(clave(g.lote, g.terminal), g)
  }
  if (grupos.size === 0) grupos.set(clave(lectura.lote ?? '', lectura.terminal ?? ''), { lote: (lectura.lote ?? '').trim(), terminal: (lectura.terminal ?? '').trim() })

  const reportesNuevos: Omit<Reporte, 'id' | 'cierre_id'>[] = []
  const reportesActualizados: Reporte[] = []
  /** clave del grupo → id del reporte existente o índice del nuevo */
  const destino = new Map<string, { existente?: Reporte; nuevo?: number }>()

  for (const [k, g] of grupos) {
    const totales = lectura.totales_impresos
      .filter((t) => clave(deVoucher(t).lote, deVoucher(t).terminal) === k)
      .map((t) => ({ marca: t.marca, total_ventas: numero(t.total_ventas), total_propinas: numero(t.total_propinas), cantidad_ventas: Math.round(numero(t.cantidad_ventas)) }))
    const existente = g.lote ? reportes.find((r) => clave(r.lote, r.terminal) === k) : undefined
    if (existente) {
      const combinados = [...existente.totales_impresos]
      for (const t of totales) {
        const i = combinados.findIndex((x) => marcaImpresa(x.marca) === marcaImpresa(t.marca))
        if (i < 0) combinados.push(t)
        else if (t.total_ventas > 0) combinados[i] = t
      }
      const act = { ...existente, fotos: [...new Set([...existente.fotos, ...fotos])], totales_impresos: combinados }
      reportesActualizados.push(act)
      destino.set(k, { existente: act })
    } else {
      destino.set(k, { nuevo: reportesNuevos.length })
      reportesNuevos.push({ lote: g.lote, terminal: g.terminal, fecha_hora: fechaHoraTicket(lectura.fecha ?? '', lectura.hora ?? ''), fotos, totales_impresos: totales })
    }
  }

  const loteDe = new Map(reportes.map((r) => [r.id, r.lote.trim()]))
  const vistos = new Set(vouchers.filter((v) => v.cupon).map((v) => `${loteDe.get(v.reporte_id ?? '') ?? ''}|${v.cupon.trim()}`))
  const vouchersNuevos: { grupo: { existente?: Reporte; nuevo?: number }; v: Omit<Voucher, 'id' | 'cierre_id' | 'reporte_id' | 'total' | 'editado_a_mano'> }[] = []
  let repetidos = 0
  for (const v of lectura.vouchers) {
    const g = deVoucher(v)
    const cupon = String(v.cupon ?? '')
      .replace(/^CO\s*/i, '')
      .trim()
    const k = `${g.lote}|${cupon}`
    if (cupon && vistos.has(k)) {
      repetidos++
      continue
    }
    if (cupon) vistos.add(k)
    vouchersNuevos.push({
      grupo: destino.get(clave(g.lote, g.terminal))!,
      v: {
        cupon,
        marca: marcaImpresa(String(v.marca ?? '')),
        tarjeta_ultimos4: String(v.tarjeta_ultimos4 ?? '')
          .replace(/\D/g, '')
          .slice(-4),
        origen: v.origen === 'NAC' || v.origen === 'INT' ? v.origen : null,
        importe: numero(v.importe),
        propina: numero(v.propina),
      },
    })
  }
  return { reportesNuevos, reportesActualizados, vouchersNuevos, repetidos }
}

/* =============================================================
   Fotos
   ============================================================= */

/** Achica la foto a 1600 px de lado como máximo y la pasa a JPEG. */
export async function comprimirFoto(file: File, max = 1600, calidad = 0.82): Promise<Blob> {
  let fuente: CanvasImageSource & { width: number; height: number }
  try {
    fuente = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    fuente = await new Promise<HTMLImageElement>((ok, mal) => {
      const img = new Image()
      img.onload = () => ok(img)
      img.onerror = () => mal(new Error('No se pudo abrir la foto'))
      img.src = URL.createObjectURL(file)
    })
  }
  const escala = Math.min(1, max / Math.max(fuente.width, fuente.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(fuente.width * escala)
  canvas.height = Math.round(fuente.height * escala)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('No se pudo procesar la foto')
  ctx.drawImage(fuente, 0, 0, canvas.width, canvas.height)
  return await new Promise<Blob>((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo comprimir la foto'))), 'image/jpeg', calidad))
}

async function errorDeFuncion(error: unknown): Promise<string> {
  try {
    const ctx = (error as { context?: Response }).context
    const j = ctx ? await ctx.json() : null
    if (j?.error) return String(j.error)
  } catch {
    // respuesta sin cuerpo
  }
  return 'No se pudo leer el ticket. Revisá la conexión y probá de nuevo.'
}

/* =============================================================
   Datos
   ============================================================= */

const aVoucher = (v: Record<string, unknown>): Voucher => ({
  ...(v as Voucher),
  importe: Number(v.importe),
  propina: Number(v.propina),
  total: Number(v.total ?? Number(v.importe) + Number(v.propina)),
})

export type ResumenCierre = CierreCaja & { cantidad: number; total: number; propinas: number; verificado: boolean | null; diferencia: number | null }

/** Historial de cierres de caja con su resumen. */
export function useCierresCaja(localId: string) {
  const [cierres, setCierres] = useState<ResumenCierre[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    if (!supabase) return
    const c = await supabase.from('cierres_caja').select('*').eq('local_id', localId).order('fecha', { ascending: false }).order('turno', { ascending: false }).limit(120)
    if (c.error) {
      setError('No se pudieron cargar los cierres.')
      setLoading(false)
      return
    }
    const ids = (c.data ?? []).map((x) => x.id as string)
    const [v, r, t] = ids.length
      ? await Promise.all([
          supabase.from('cierre_vouchers').select('id, cierre_id, reporte_id, marca, tarjeta_ultimos4, importe, propina, total').in('cierre_id', ids),
          supabase.from('cierre_reportes').select('id, cierre_id, lote, terminal, totales_impresos').in('cierre_id', ids),
          supabase.from('cierre_totales_pos').select('*').in('cierre_id', ids),
        ])
      : [{ data: [], error: null }, { data: [], error: null }, { data: [], error: null }]
    if (v.error || r.error || t.error) {
      setError('No se pudieron cargar los cierres.')
      setLoading(false)
      return
    }
    const vouchers = (v.data ?? []).map(aVoucher)
    const reportes = (r.data ?? []) as Reporte[]
    const totales = ((t.data ?? []) as TotalPos[]).map((x) => ({ ...x, total_sistema: Number(x.total_sistema) }))
    setCierres(
      ((c.data ?? []) as CierreCaja[]).map((cc) => {
        const vs = vouchers.filter((x) => x.cierre_id === cc.id)
        const rs = reportes.filter((x) => x.cierre_id === cc.id)
        const control = controlarLectura(rs, vs)
        const comp = compararConSistema(
          vs,
          totales.filter((x) => x.cierre_id === cc.id),
          cc.pos_incluye_propina,
        )
        return {
          ...cc,
          cantidad: vs.length,
          total: comp.total.total,
          propinas: comp.total.propinas,
          verificado: control.length ? control.every((x) => x.ok) : null,
          diferencia: comp.total.diferencia,
        }
      }),
    )
    setError(null)
    setLoading(false)
  }, [localId])

  useEffect(() => {
    reload()
  }, [reload])

  const crear = async (fecha: string, turno: Turno): Promise<{ id?: string; error?: string }> => {
    if (!supabase) return { error: 'Sin conexión' }
    const existente = cierres.find((c) => c.fecha === fecha && c.turno === turno)
    if (existente) return { id: existente.id }
    const { data, error } = await supabase.from('cierres_caja').insert({ local_id: localId, fecha, turno }).select('id').single()
    if (error) {
      if (error.code === '23505') {
        const { data: ya } = await supabase.from('cierres_caja').select('id').eq('local_id', localId).eq('fecha', fecha).eq('turno', turno).maybeSingle()
        if (ya) return { id: ya.id as string }
      }
      return { error: 'No se pudo crear el cierre.' }
    }
    return { id: data.id as string }
  }

  return { cierres, loading, error, reload, crear }
}

/** Un cierre de caja con sus reportes, vouchers y totales del sistema de ventas. */
export function useCierreCaja(localId: string, id: string) {
  const [cierre, setCierre] = useState<CierreCaja | null>(null)
  const [reportes, setReportes] = useState<Reporte[]>([])
  const [vouchers, setVouchers] = useState<Voucher[]>([])
  const [totales, setTotales] = useState<TotalPos[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const reload = useCallback(async () => {
    if (!supabase) return
    const [c, r, v, t] = await Promise.all([
      supabase.from('cierres_caja').select('*').eq('id', id).eq('local_id', localId).maybeSingle(),
      supabase.from('cierre_reportes').select('*').eq('cierre_id', id).order('created_at'),
      supabase.from('cierre_vouchers').select('*').eq('cierre_id', id).order('created_at').order('cupon'),
      supabase.from('cierre_totales_pos').select('*').eq('cierre_id', id),
    ])
    if (c.error || r.error || v.error || t.error) setError('No se pudo cargar el cierre.')
    else if (!c.data) setError('Ese cierre no existe.')
    else {
      setCierre(c.data as CierreCaja)
      setReportes(((r.data ?? []) as Reporte[]).map((x) => ({ ...x, fotos: x.fotos ?? [], totales_impresos: x.totales_impresos ?? [] })))
      setVouchers((v.data ?? []).map(aVoucher))
      setTotales(((t.data ?? []) as TotalPos[]).map((x) => ({ ...x, total_sistema: Number(x.total_sistema) })))
      setError(null)
    }
    setLoading(false)
  }, [localId, id])

  useEffect(() => {
    setLoading(true)
    reload()
  }, [reload])

  const actualizarCierre = async (patch: Partial<Pick<CierreCaja, 'notas' | 'pos_incluye_propina'>>) => {
    if (!supabase || !cierre) return false
    const antes = cierre
    setCierre({ ...cierre, ...patch })
    const { error } = await supabase.from('cierres_caja').update(patch).eq('id', cierre.id)
    if (error) setCierre(antes)
    return !error
  }

  type DatosVoucher = Pick<Voucher, 'cupon' | 'marca' | 'tarjeta_ultimos4' | 'origen' | 'importe' | 'propina'> & { reporte_id?: string | null }

  const guardarVoucher = async (vid: string | null, datos: DatosVoucher) => {
    if (!supabase) return false
    const fila = { ...datos, marca: marcaImpresa(datos.marca), editado_a_mano: true }
    if (vid) {
      const antes = vouchers
      setVouchers(vouchers.map((v) => (v.id === vid ? { ...v, ...fila, total: fila.importe + fila.propina } : v)))
      const { error } = await supabase.from('cierre_vouchers').update(fila).eq('id', vid)
      if (error) setVouchers(antes)
      return !error
    }
    const { data, error } = await supabase
      .from('cierre_vouchers')
      .insert({ ...fila, local_id: localId, cierre_id: id, reporte_id: datos.reporte_id ?? null })
      .select('*')
      .single()
    if (!error && data) setVouchers((vs) => [...vs, aVoucher(data)])
    return !error
  }

  const borrarVoucher = async (vid: string) => {
    if (!supabase) return null
    const v = vouchers.find((x) => x.id === vid)
    if (!v) return null
    setVouchers((vs) => vs.filter((x) => x.id !== vid))
    const { error } = await supabase.from('cierre_vouchers').delete().eq('id', vid)
    if (error) {
      setVouchers((vs) => [...vs, v])
      return null
    }
    return v
  }

  /** Vuelve a poner un voucher borrado (deshacer). */
  const restaurarVoucher = async (v: Voucher) => {
    if (!supabase) return false
    const { data, error } = await supabase
      .from('cierre_vouchers')
      .insert({
        local_id: localId,
        cierre_id: id,
        reporte_id: v.reporte_id,
        cupon: v.cupon,
        marca: v.marca,
        tarjeta_ultimos4: v.tarjeta_ultimos4,
        origen: v.origen,
        importe: v.importe,
        propina: v.propina,
        editado_a_mano: v.editado_a_mano,
      })
      .select('*')
      .single()
    if (!error && data) setVouchers((vs) => [...vs, aVoucher(data)])
    return !error
  }

  /** Total del sistema de ventas para una marca (null lo quita). */
  const guardarTotalPos = async (marca: string, n: number | null) => {
    if (!supabase) return false
    const antes = totales
    if (n === null) {
      setTotales(totales.filter((t) => t.marca !== marca))
      const { error } = await supabase.from('cierre_totales_pos').delete().eq('cierre_id', id).eq('marca', marca)
      if (error) setTotales(antes)
      return !error
    }
    const otro = totales.find((t) => t.marca === marca)
    setTotales(otro ? totales.map((t) => (t.marca === marca ? { ...t, total_sistema: n } : t)) : [...totales, { id: `tmp-${marca}`, cierre_id: id, marca, total_sistema: n }])
    const { data, error } = await supabase
      .from('cierre_totales_pos')
      .upsert({ local_id: localId, cierre_id: id, marca, total_sistema: n }, { onConflict: 'cierre_id,marca' })
      .select('*')
      .single()
    if (error) setTotales(antes)
    else if (data) setTotales((ts) => ts.map((t) => (t.marca === marca ? { ...(data as TotalPos), total_sistema: Number(data.total_sistema) } : t)))
    return !error
  }

  /**
   * Sube las fotos (achicadas), las lee con IA y agrega al cierre los vouchers nuevos.
   * Devuelve cuántos agregó y cuántos ya estaban.
   */
  const leerFotos = async (archivos: File[], onPaso?: (paso: 'subiendo' | 'leyendo' | 'guardando') => void): Promise<{ error?: string; nuevos?: number; repetidos?: number }> => {
    if (!supabase) return { error: 'Sin conexión' }
    onPaso?.('subiendo')
    const rutas: string[] = []
    for (const f of archivos) {
      let blob: Blob
      try {
        blob = await comprimirFoto(f)
      } catch {
        return { error: `No se pudo abrir la foto ${f.name}. Probá con otra.` }
      }
      const ruta = `${localId}/${id}/${crypto.randomUUID()}.jpg`
      const { error } = await supabase.storage.from('vouchers').upload(ruta, blob, { contentType: 'image/jpeg' })
      if (error) return { error: 'No se pudo subir la foto. Revisá la conexión.' }
      rutas.push(ruta)
    }

    onPaso?.('leyendo')
    const { data, error } = await supabase.functions.invoke('leer-vouchers', { body: { local_id: localId, cierre_id: id, fotos: rutas } })
    if (error) return { error: await errorDeFuncion(error) }
    const lectura = data as Lectura
    if (!lectura || !Array.isArray(lectura.vouchers)) return { error: 'La lectura vino vacía. Probá con una foto más nítida.' }

    onPaso?.('guardando')
    const { reportesNuevos, reportesActualizados, vouchersNuevos, repetidos } = combinarLectura(lectura, rutas, reportes, vouchers)
    const idsNuevos: string[] = []
    for (const r of reportesNuevos) {
      const { data: d, error: e } = await supabase
        .from('cierre_reportes')
        .insert({ ...r, local_id: localId, cierre_id: id })
        .select('id')
        .single()
      if (e || !d) return { error: 'No se pudo guardar el reporte.' }
      idsNuevos.push(d.id as string)
    }
    for (const r of reportesActualizados) {
      const { error: e } = await supabase.from('cierre_reportes').update({ fotos: r.fotos, totales_impresos: r.totales_impresos }).eq('id', r.id)
      if (e) return { error: 'No se pudo guardar el reporte.' }
    }
    if (vouchersNuevos.length) {
      const { error: e } = await supabase.from('cierre_vouchers').insert(
        vouchersNuevos.map(({ grupo, v }) => ({
          ...v,
          local_id: localId,
          cierre_id: id,
          reporte_id: grupo?.existente?.id ?? (grupo?.nuevo !== undefined ? idsNuevos[grupo.nuevo] : null),
        })),
      )
      if (e) return { error: 'No se pudieron guardar los vouchers.' }
    }
    await reload()
    return { nuevos: vouchersNuevos.length, repetidos }
  }

  /** Quita un reporte con sus vouchers y fotos. */
  const borrarReporte = async (rid: string) => {
    if (!supabase) return false
    const r = reportes.find((x) => x.id === rid)
    const { error } = await supabase.from('cierre_vouchers').delete().eq('reporte_id', rid)
    if (error) return false
    const { error: e2 } = await supabase.from('cierre_reportes').delete().eq('id', rid)
    if (e2) return false
    if (r?.fotos.length) await supabase.storage.from('vouchers').remove(r.fotos)
    await reload()
    return true
  }

  const borrarCierre = async () => {
    if (!supabase || !cierre) return false
    const fotos = reportes.flatMap((r) => r.fotos)
    const { error } = await supabase.from('cierres_caja').delete().eq('id', cierre.id)
    if (error) return false
    if (fotos.length) await supabase.storage.from('vouchers').remove(fotos)
    return true
  }

  return {
    cierre,
    reportes,
    vouchers,
    totales,
    loading,
    error,
    reload,
    actualizarCierre,
    guardarVoucher,
    borrarVoucher,
    restaurarVoucher,
    guardarTotalPos,
    leerFotos,
    borrarReporte,
    borrarCierre,
  }
}

/** URL temporal para ver una foto del bucket privado. */
export async function urlFoto(ruta: string): Promise<string | null> {
  if (!supabase) return null
  const { data } = await supabase.storage.from('vouchers').createSignedUrl(ruta, 60 * 30)
  return data?.signedUrl ?? null
}

/** Propina en tarjeta del día según los vouchers de todos sus cierres (mediodía + noche). */
export async function propinaDelDia(localId: string, fecha: string) {
  if (!supabase) return null
  const c = await supabase.from('cierres_caja').select('id, turno').eq('local_id', localId).eq('fecha', fecha)
  if (c.error) return null
  const ids = (c.data ?? []).map((x) => x.id as string)
  const v = ids.length ? await supabase.from('cierre_vouchers').select('cierre_id, propina').in('cierre_id', ids) : { data: [], error: null }
  const p = await supabase.from('propinas_dia').select('monto').eq('local_id', localId).eq('fecha', fecha).maybeSingle()
  if (v.error || p.error) return null
  const porTurno = { mediodia: 0, noche: 0 } as Record<Turno, number>
  for (const x of v.data ?? []) {
    const t = (c.data ?? []).find((cc) => cc.id === x.cierre_id)?.turno as Turno | undefined
    if (t) porTurno[t] = redondear(porTurno[t] + Number(x.propina))
  }
  return { porTurno, total: redondear(porTurno.mediodia + porTurno.noche), actual: p.data ? Number(p.data.monto) : 0 }
}

export async function pasarAPropinas(localId: string, fecha: string, monto: number) {
  if (!supabase) return false
  const { error } =
    monto > 0
      ? await supabase.from('propinas_dia').upsert({ local_id: localId, fecha, monto, actualizado_en: new Date().toISOString() }, { onConflict: 'local_id,fecha' })
      : await supabase.from('propinas_dia').delete().eq('local_id', localId).eq('fecha', fecha)
  return !error
}
