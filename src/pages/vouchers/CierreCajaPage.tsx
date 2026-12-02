import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Download,
  ImagePlus,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  Wallet,
  XCircle,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { PageBody, PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast'
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  IconButton,
  Menu,
  Pill,
  Segmented,
  Select,
  Sheet,
  Skeleton,
  TextInput,
  Toggle,
  pillDanger,
  pillNeutral,
  pillOk,
  pillWarn,
} from '../../components/ui'
import { fechaCorta, fechaLarga } from '../../lib/fechas'
import { useLocal, useLocalId } from '../../lib/local'
import {
  MARCAS,
  TURNOS,
  compararConSistema,
  controlarLectura,
  iguales,
  marcaBase,
  pasarAPropinas,
  posiblesDuplicados,
  propinaAlta,
  propinaDelDia,
  urlFoto,
  useCierreCaja,
  type Reporte,
  type Voucher,
} from '../../lib/vouchers'
import { useIsDesktop } from '../../lib/useMedia'
import { fmtMonto, leerMonto, montoEditable } from './formato'

type Borrador = { id: string | null; cupon: string; marca: string; tarjeta: string; origen: 'NAC' | 'INT' | ''; importe: string; propina: string; reporte_id: string | null }

const PASOS = { subiendo: 'Subiendo las fotos…', leyendo: 'Leyendo el ticket con IA…', guardando: 'Guardando los vouchers…' } as const

export function CierreCajaPage() {
  const { id = '' } = useParams()
  const localId = useLocalId()
  const { local } = useLocal()
  const navigate = useNavigate()
  const toast = useToast()
  const desktop = useIsDesktop()
  const c = useCierreCaja(localId, id)

  const [paso, setPaso] = useState<keyof typeof PASOS | null>(null)
  const [errorLectura, setErrorLectura] = useState<string | null>(null)
  const [borrador, setBorrador] = useState<Borrador | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [confirmar, setConfirmar] = useState<null | { titulo: string; mensaje: string; label: string; danger?: boolean; run: () => Promise<void> }>(null)
  const [ocupado, setOcupado] = useState(false)
  const [exportando, setExportando] = useState(false)

  const control = useMemo(() => controlarLectura(c.reportes, c.vouchers), [c.reportes, c.vouchers])
  const duplicados = useMemo(() => posiblesDuplicados(c.vouchers), [c.vouchers])
  const comp = useMemo(() => compararConSistema(c.vouchers, c.totales, c.cierre?.pos_incluye_propina ?? true), [c.vouchers, c.totales, c.cierre?.pos_incluye_propina])
  const ordenados = useMemo(
    () =>
      [...c.vouchers].sort(
        (a, b) => marcaBase(a.marca).localeCompare(marcaBase(b.marca)) || a.marca.localeCompare(b.marca) || a.cupon.localeCompare(b.cupon, undefined, { numeric: true }),
      ),
    [c.vouchers],
  )

  const leer = async (files: FileList | null) => {
    if (!files?.length) return
    const lista = [...files].slice(0, 6)
    if (files.length > 6) toast.show('Se leen hasta 6 fotos por vez: tomé las primeras 6.', { tone: 'error' })
    setErrorLectura(null)
    const r = await c.leerFotos(lista, setPaso)
    setPaso(null)
    if (r.error) return setErrorLectura(r.error)
    const partes = [`${r.nuevos} voucher${r.nuevos === 1 ? '' : 's'} nuevo${r.nuevos === 1 ? '' : 's'}`]
    if (r.repetidos) partes.push(`${r.repetidos} ya estaba${r.repetidos === 1 ? '' : 'n'}`)
    toast.show(`Ticket leído: ${partes.join(' · ')}`)
  }

  const abrirVoucher = (v: Voucher | null) =>
    setBorrador(
      v
        ? {
            id: v.id,
            cupon: v.cupon,
            marca: v.marca,
            tarjeta: v.tarjeta_ultimos4,
            origen: v.origen ?? '',
            importe: montoEditable(v.importe),
            propina: montoEditable(v.propina),
            reporte_id: v.reporte_id,
          }
        : { id: null, cupon: '', marca: '', tarjeta: '', origen: 'NAC', importe: '', propina: '', reporte_id: c.reportes.length === 1 ? c.reportes[0].id : null },
    )

  const guardarBorrador = async () => {
    if (!borrador) return
    setGuardando(true)
    const ok = await c.guardarVoucher(borrador.id, {
      cupon: borrador.cupon.replace(/^CO\s*/i, '').trim(),
      marca: borrador.marca,
      tarjeta_ultimos4: borrador.tarjeta.replace(/\D/g, '').slice(-4),
      origen: borrador.origen || null,
      importe: leerMonto(borrador.importe),
      propina: leerMonto(borrador.propina),
      reporte_id: borrador.reporte_id,
    })
    setGuardando(false)
    if (!ok) return toast.show('No se pudo guardar el voucher.', { tone: 'error' })
    toast.show(borrador.id ? 'Voucher corregido' : 'Voucher agregado')
    setBorrador(null)
  }

  const borrarVoucher = async (vid: string) => {
    const v = await c.borrarVoucher(vid)
    setBorrador(null)
    if (!v) return toast.show('No se pudo borrar el voucher.', { tone: 'error' })
    toast.show(`Voucher ${v.cupon ? `CO ${v.cupon} ` : ''}borrado`, { action: { label: 'Deshacer', onClick: () => c.restaurarVoucher(v) } })
  }

  const pedirPropinas = async () => {
    if (!c.cierre) return
    const info = await propinaDelDia(localId, c.cierre.fecha)
    if (!info) return toast.show('No se pudo calcular la propina del día.', { tone: 'error' })
    const fecha = c.cierre.fecha
    setConfirmar({
      titulo: `¿Pasar la propina del ${fechaCorta(fecha)} a Propinas?`,
      mensaje:
        `Se carga ${fmtMonto(info.total)} como propina en tarjeta de ese día (mediodía ${fmtMonto(info.porTurno.mediodia)} + noche ${fmtMonto(info.porTurno.noche)}).` +
        (info.actual > 0 ? ` Reemplaza los ${fmtMonto(info.actual)} que tiene cargados hoy.` : ''),
      label: 'Pasar a Propinas',
      run: async () => {
        const ok = await pasarAPropinas(localId, fecha, info.total)
        if (!ok) return toast.show('No se pudo cargar la propina.', { tone: 'error' })
        toast.show(`Propina del ${fechaCorta(fecha)}: ${fmtMonto(info.total)} cargada`, {
          action: { label: 'Deshacer', onClick: () => pasarAPropinas(localId, fecha, info.actual) },
        })
      },
    })
  }

  const exportar = async () => {
    if (!c.cierre) return
    setExportando(true)
    try {
      const { exportarCierreCaja } = await import('./excel')
      await exportarCierreCaja(local?.nombre ?? 'Mansalva', c.cierre, c.vouchers, c.totales)
      toast.show('Excel descargado')
    } catch {
      toast.show('No se pudo generar el Excel. Probá de nuevo.', { tone: 'error' })
    } finally {
      setExportando(false)
    }
  }

  const pedirBorrarCierre = () =>
    setConfirmar({
      titulo: '¿Borrar este cierre?',
      mensaje: `Se borran sus ${c.vouchers.length} vouchers, las fotos y los totales cargados. No se puede deshacer.`,
      label: 'Borrar cierre',
      danger: true,
      run: async () => {
        const ok = await c.borrarCierre()
        if (!ok) return toast.show('No se pudo borrar el cierre.', { tone: 'error' })
        toast.show('Cierre borrado')
        navigate('/vouchers')
      },
    })

  const pedirBorrarReporte = (r: Reporte) => {
    const n = c.vouchers.filter((v) => v.reporte_id === r.id).length
    setConfirmar({
      titulo: '¿Quitar este reporte?',
      mensaje: `Se quitan sus fotos y sus ${n} voucher${n === 1 ? '' : 's'}. Sirve si la foto salió mal y la querés volver a sacar.`,
      label: 'Quitar reporte',
      danger: true,
      run: async () => {
        const ok = await c.borrarReporte(r.id)
        toast.show(ok ? 'Reporte quitado' : 'No se pudo quitar el reporte.', ok ? undefined : { tone: 'error' })
      },
    })
  }

  const acciones = [
    { label: 'Pasar propina a Propinas', description: 'Carga la propina en tarjeta del día', icon: <Wallet size={16} />, onSelect: pedirPropinas },
    ...(!desktop ? [{ label: 'Descargar Excel', icon: <Download size={16} />, onSelect: exportar }] : []),
    { label: 'Borrar cierre', icon: <Trash2 size={16} />, danger: true, onSelect: pedirBorrarCierre },
  ]

  const titulo = c.cierre ? `${TURNOS[c.cierre.turno]} · ${fechaLarga(c.cierre.fecha)}` : 'Cierre de caja'

  return (
    <>
      <PageHeader
        title="Vouchers"
        subtitle={<span className="first-letter:uppercase">{titulo}</span>}
        actions={
          c.cierre && (
            <>
              {desktop && (
                <Button icon={<Download size={16} />} onClick={exportar} loading={exportando}>
                  Excel
                </Button>
              )}
              <Menu
                items={acciones}
                trigger={({ toggle, ref, open }) => (
                  <IconButton ref={ref} label="Más acciones" onClick={toggle} aria-expanded={open} variant={desktop ? 'secondary' : 'ghost'}>
                    <MoreHorizontal size={20} />
                  </IconButton>
                )}
              />
            </>
          )
        }
      >
        <Link to="/vouchers" className="-ml-1 inline-flex w-fit items-center gap-1.5 rounded-lg px-1 py-0.5 text-[13px] font-medium text-muted hover:text-ink">
          <ArrowLeft size={15} aria-hidden="true" />
          Todos los cierres
        </Link>
      </PageHeader>

      <PageBody className="max-w-[1200px]">
        {c.error ? (
          <EmptyState
            icon={<XCircle size={22} />}
            title="No se pudo abrir el cierre"
            description={c.error}
            action={
              <Button variant="primary" onClick={c.reload}>
                Reintentar
              </Button>
            }
          />
        ) : c.loading || !c.cierre ? (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]" aria-busy="true" aria-label="Cargando">
            <Skeleton className="h-64 rounded-2xl" />
            <Skeleton className="h-96 rounded-2xl" />
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-6">
            {/* En el celular el orden es: fotos, control, vouchers, sistema de ventas, notas */}
            <div className="flex min-w-0 flex-col gap-4 max-lg:contents">
              <Fotos reportes={c.reportes} paso={paso} error={errorLectura} onArchivos={leer} onQuitar={pedirBorrarReporte} />
              {control.length > 0 && <ControlLectura control={control} varios={c.reportes.length > 1} />}
              <Sistema
                comp={comp}
                incluyePropina={c.cierre.pos_incluye_propina}
                onIncluye={(v) => c.actualizarCierre({ pos_incluye_propina: v })}
                onTotal={async (marca, n) => {
                  const ok = await c.guardarTotalPos(marca, n)
                  if (!ok) toast.show('No se pudo guardar el total.', { tone: 'error' })
                  return ok
                }}
              />
              <Notas
                valor={c.cierre.notas}
                onGuardar={async (t) => {
                  const ok = await c.actualizarCierre({ notas: t })
                  if (!ok) toast.show('No se pudieron guardar las notas.', { tone: 'error' })
                }}
              />
            </div>
            <ListaVouchers className="max-lg:order-3" vouchers={ordenados} duplicados={duplicados} total={comp.total} onAbrir={abrirVoucher} />
          </div>
        )}
      </PageBody>

      <EditorVoucher
        borrador={borrador}
        reportes={c.reportes}
        marcas={[...new Set([...c.vouchers.map((v) => v.marca), 'VISA', 'VISA DEBITO', 'MASTERCARD', 'MASTERCARD DEBITO', 'AMEX', 'OCA', 'CABAL'])]}
        guardando={guardando}
        onCambiar={setBorrador}
        onGuardar={guardarBorrador}
        onBorrar={borrarVoucher}
        onCerrar={() => setBorrador(null)}
      />

      <ConfirmDialog
        open={!!confirmar}
        title={confirmar?.titulo ?? ''}
        message={confirmar?.mensaje ?? ''}
        confirmLabel={confirmar?.label ?? ''}
        danger={confirmar?.danger}
        busy={ocupado}
        onConfirm={async () => {
          if (!confirmar) return
          setOcupado(true)
          await confirmar.run()
          setOcupado(false)
          setConfirmar(null)
        }}
        onCancel={() => setConfirmar(null)}
      />
    </>
  )
}

/* =============================================================
   Fotos del reporte
   ============================================================= */

function Fotos({
  reportes,
  paso,
  error,
  onArchivos,
  onQuitar,
}: {
  reportes: Reporte[]
  paso: keyof typeof PASOS | null
  error: string | null
  onArchivos: (f: FileList | null) => void
  onQuitar: (r: Reporte) => void
}) {
  const camara = useRef<HTMLInputElement>(null)
  const galeria = useRef<HTMLInputElement>(null)
  const ocupado = paso !== null

  return (
    <section aria-label="Fotos del reporte" className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-card lg:p-5">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 text-[15px] font-semibold">Reporte de transacciones</h2>
        <p className="m-0 text-[13px] text-muted">Sacale una foto al ticket del datáfono. Si es largo, en 2 o 3 fotos, de arriba hacia abajo.</p>
      </div>

      <input
        ref={camara}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onArchivos(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={galeria}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onArchivos(e.target.files)
          e.target.value = ''
        }}
      />

      {ocupado ? (
        <div role="status" className="flex h-[104px] flex-col items-center justify-center gap-2 rounded-xl border border-olive-line bg-olive-soft text-olive">
          <Loader2 size={22} className="animate-spin" aria-hidden="true" />
          <span className="text-sm font-semibold">{PASOS[paso]}</span>
          {paso === 'leyendo' && <span className="text-xs opacity-80">Puede tardar unos segundos</span>}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => camara.current?.click()}
            className="flex h-[104px] flex-col items-center justify-center gap-2 rounded-xl bg-olive text-white shadow-xs transition-colors hover:bg-olive-dark active:bg-olive-darker"
          >
            <Camera size={26} aria-hidden="true" />
            <span className="text-[15px] font-semibold">Sacar foto</span>
          </button>
          <button
            type="button"
            onClick={() => galeria.current?.click()}
            className="flex h-[104px] flex-col items-center justify-center gap-2 rounded-xl border border-line bg-card text-ink shadow-xs transition-colors hover:border-line-strong hover:bg-hover active:bg-press"
          >
            <ImagePlus size={26} aria-hidden="true" />
            <span className="text-[15px] font-semibold">Subir fotos</span>
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="m-0 flex items-start gap-1.5 rounded-xl border border-danger-line bg-danger-soft px-3 py-2.5 text-sm text-danger">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}

      {reportes.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {reportes.map((r) => (
            <li key={r.id} className="flex items-center gap-3 rounded-xl border border-divider bg-head px-3 py-2.5">
              <Miniaturas fotos={r.fotos} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-semibold">
                  Lote {r.lote || '—'} · Term {r.terminal || '—'}
                </span>
                <span className="truncate font-mono text-[11px] text-muted">
                  {r.fecha_hora
                    ? new Date(r.fecha_hora).toLocaleString('es-UY', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
                    : 'sin fecha'}{' '}
                  · {r.fotos.length} foto{r.fotos.length === 1 ? '' : 's'}
                </span>
              </span>
              <IconButton label={`Quitar el reporte del lote ${r.lote}`} size="sm" onClick={() => onQuitar(r)}>
                <Trash2 size={16} />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Miniaturas({ fotos }: { fotos: string[] }) {
  const [urls, setUrls] = useState<(string | null)[]>([])
  useEffect(() => {
    let vivo = true
    Promise.all(fotos.slice(0, 3).map(urlFoto)).then((u) => vivo && setUrls(u))
    return () => {
      vivo = false
    }
  }, [fotos])
  return (
    <span className="flex shrink-0 -space-x-3">
      {fotos.slice(0, 3).map((f, i) =>
        urls[i] ? (
          <a key={f} href={urls[i]!} target="_blank" rel="noreferrer" className="block size-11 overflow-hidden rounded-lg border-2 border-card bg-foot shadow-xs" title="Ver la foto">
            <img src={urls[i]!} alt={`Foto ${i + 1} del reporte`} className="size-full object-cover object-top" />
          </a>
        ) : (
          <span key={f} className="block size-11 rounded-lg border-2 border-card bg-foot" aria-hidden="true" />
        ),
      )}
    </span>
  )
}

/* =============================================================
   Autocontrol de lectura
   ============================================================= */

function ControlLectura({ control, varios }: { control: ReturnType<typeof controlarLectura>; varios: boolean }) {
  const todoOk = control.every((x) => x.ok)
  return (
    <section aria-label="Control de lectura" className="flex min-w-0 flex-col gap-3 rounded-2xl border border-line bg-card p-4 shadow-card lg:p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="m-0 text-[15px] font-semibold">Control de lectura</h2>
        <Pill {...(todoOk ? pillOk : pillDanger)}>{todoOk ? 'Todo verificado' : 'Hay que revisar'}</Pill>
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {control.map((x) => {
          const sinImpreso = !x.impreso
          return (
            <li
              key={`${x.reporteId}|${x.marca}`}
              className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${x.ok ? 'border-olive-line bg-olive-soft/60' : sinImpreso ? 'border-[#F1D9AE] bg-[#FBEFD9]/60' : 'border-danger-line bg-danger-soft/60'}`}
            >
              {x.ok ? (
                <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-olive" aria-hidden="true" />
              ) : sinImpreso ? (
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
              ) : (
                <XCircle size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-[13px] font-semibold">
                    {x.marca}
                    {varios && <span className="font-normal text-muted"> · lote {x.lote || '—'}</span>}
                  </span>
                  <span className={`text-[12px] font-semibold ${x.ok ? 'text-olive' : sinImpreso ? 'text-warn' : 'text-danger'}`}>
                    {x.ok ? 'Lectura verificada' : sinImpreso ? 'Sin total impreso' : 'Revisá la foto, falta o sobra algo'}
                  </span>
                </span>
                <span className="font-mono text-[11px] text-muted">
                  Leído {fmtMonto(x.sumaLeida)} · {x.leidos} voucher{x.leidos === 1 ? '' : 's'}
                  {x.impreso && (
                    <>
                      {' '}
                      — impreso {fmtMonto(x.impreso.total_ventas)}
                      {x.impreso.cantidad_ventas ? ` · ${x.impreso.cantidad_ventas} venta${x.impreso.cantidad_ventas === 1 ? '' : 's'}` : ''}
                    </>
                  )}
                </span>
                {x.impreso && !x.ok && !iguales(x.sumaLeida, x.impreso.total_ventas) && (
                  <span className="font-mono text-[11px] font-semibold text-danger">Diferencia {fmtMonto(x.sumaLeida - x.impreso.total_ventas, true)}</span>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/* =============================================================
   Sistema de ventas
   ============================================================= */

function Sistema({
  comp,
  incluyePropina,
  onIncluye,
  onTotal,
}: {
  comp: ReturnType<typeof compararConSistema>
  incluyePropina: boolean
  onIncluye: (v: boolean) => void
  onTotal: (marca: string, n: number | null) => Promise<boolean>
}) {
  const [agregar, setAgregar] = useState('')
  const faltan = MARCAS.filter((m) => !comp.filas.some((f) => f.marca === m))
  const dif = comp.total.diferencia

  return (
    <section aria-label="Sistema de ventas" className="flex min-w-0 flex-col max-lg:order-4 gap-3 rounded-2xl border border-line bg-card p-4 shadow-card lg:p-5">
      <div className="flex flex-col gap-0.5">
        <h2 className="m-0 text-[15px] font-semibold">Sistema de ventas</h2>
        <p className="m-0 text-[13px] text-muted">Cargá el total de tarjetas por marca que te da tu sistema.</p>
      </div>
      <div className="-my-1 border-y border-divider">
        <Toggle
          label="Mi sistema incluye la propina"
          description={incluyePropina ? 'Se compara contra el total de los vouchers (importe + propina)' : 'Se compara contra el importe, sin la propina'}
          checked={incluyePropina}
          onChange={onIncluye}
        />
      </div>

      {comp.filas.length === 0 ? (
        <p className="m-0 text-sm text-faint">Todavía no hay vouchers.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
          {comp.filas.map((f) => (
            <li key={f.marca} className="flex flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] font-semibold">{f.marca}</span>
                <span className="font-mono text-[11px] text-muted">
                  vouchers {fmtMonto(f.comparado)} · {f.cantidad}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <CampoMonto valor={f.sistema} ariaLabel={`Total de ${f.marca} en el sistema de ventas`} onGuardar={(n) => onTotal(f.marca, n)} />
                <span
                  className={`w-[118px] shrink-0 text-right font-mono text-[13px] font-semibold ${
                    f.diferencia === null ? 'text-faint' : f.diferencia === 0 ? 'text-olive' : 'text-danger'
                  }`}
                >
                  {f.diferencia === null ? '—' : f.diferencia === 0 ? (
                    <span className="inline-flex items-center gap-1">
                      <Check size={14} strokeWidth={2.6} aria-hidden="true" />
                      Cuadra
                    </span>
                  ) : (
                    fmtMonto(f.diferencia, true)
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      {faltan.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Select value={agregar} onChange={(e) => setAgregar(e.target.value)} aria-label="Agregar una marca">
              <option value="">Agregar otra marca…</option>
              {faltan.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </div>
          <Button
            icon={<Plus size={16} />}
            disabled={!agregar}
            onClick={async () => {
              if (await onTotal(agregar, 0)) setAgregar('')
            }}
          >
            Agregar
          </Button>
        </div>
      )}

      <div className="flex flex-col gap-1 border-t border-line pt-3">
        <div className="flex items-baseline justify-between text-[13px] text-muted">
          <span>Vouchers {incluyePropina ? '(con propina)' : '(sin propina)'}</span>
          <span className="font-mono">{fmtMonto(comp.total.comparado)}</span>
        </div>
        <div className="flex items-baseline justify-between text-[13px] text-muted">
          <span>Sistema de ventas</span>
          <span className="font-mono">{comp.total.sistema === null ? '—' : fmtMonto(comp.total.sistema)}</span>
        </div>
        <div className="flex items-baseline justify-between">
          <span className="text-[13px] font-semibold">Diferencia total</span>
          <span className={`font-mono text-[22px] leading-none font-semibold tracking-tight ${dif === null ? 'text-faint' : dif === 0 ? 'text-olive' : 'text-danger'}`}>
            {dif === null ? '—' : dif === 0 ? 'Cuadra' : fmtMonto(dif, true)}
          </span>
        </div>
        {dif !== null && comp.filas.some((f) => f.sistema === null && f.cantidad > 0) && (
          <p className="m-0 mt-1 text-xs text-warn">Faltan marcas por cargar: la diferencia total solo suma las que tienen total del sistema.</p>
        )}
      </div>
    </section>
  )
}

/** Campo de pesos con centavos que se guarda solo al salir. Vacío = sin total cargado. */
function CampoMonto({ valor, ariaLabel, onGuardar }: { valor: number | null; ariaLabel: string; onGuardar: (n: number | null) => Promise<boolean> }) {
  const aTexto = (n: number | null) => (n === null ? '' : n === 0 ? '0' : montoEditable(n))
  const [texto, setTexto] = useState(aTexto(valor))
  const [estado, setEstado] = useState<'quieto' | 'guardando' | 'ok'>('quieto')
  useEffect(() => setTexto(aTexto(valor)), [valor])

  const guardar = async () => {
    const n = texto.trim() === '' ? null : leerMonto(texto)
    if (n === valor || (n !== null && valor !== null && iguales(n, valor))) return
    setEstado('guardando')
    const ok = await onGuardar(n)
    setEstado(ok ? 'ok' : 'quieto')
    if (ok) setTimeout(() => setEstado('quieto'), 1500)
  }

  return (
    <label className="flex h-11 min-w-0 flex-1 items-center rounded-xl border border-line bg-card shadow-xs transition-colors focus-within:border-olive focus-within:ring-2 focus-within:ring-olive/20 hover:border-line-strong">
      <span className="pl-3 font-mono text-sm text-muted">$</span>
      <input
        inputMode="decimal"
        autoComplete="off"
        placeholder="Total del sistema"
        aria-label={ariaLabel}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onBlur={guardar}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className="h-full min-w-0 flex-1 bg-transparent px-1.5 font-mono text-[15px] font-semibold outline-none placeholder:font-sans placeholder:text-[13px] placeholder:font-normal placeholder:text-faint"
      />
      <span className="flex w-8 justify-center text-muted" aria-live="polite">
        {estado === 'guardando' && <Loader2 size={14} className="animate-spin" aria-label="Guardando" />}
        {estado === 'ok' && <Check size={15} strokeWidth={2.6} className="text-olive" aria-label="Guardado" />}
      </span>
    </label>
  )
}

function Notas({ valor, onGuardar }: { valor: string; onGuardar: (t: string) => void }) {
  const [texto, setTexto] = useState(valor)
  useEffect(() => setTexto(valor), [valor])
  return (
    <section aria-label="Notas" className="flex min-w-0 flex-col max-lg:order-5 gap-2 rounded-2xl border border-line bg-card p-4 shadow-card lg:p-5">
      <label htmlFor="notas-cierre" className="text-[15px] font-semibold">
        Notas
      </label>
      <textarea
        id="notas-cierre"
        rows={2}
        value={texto}
        placeholder="Algo para recordar de este cierre"
        onChange={(e) => setTexto(e.target.value)}
        onBlur={() => texto !== valor && onGuardar(texto)}
        className="w-full resize-y rounded-xl border border-line bg-card px-3.5 py-2.5 text-base shadow-xs outline-none placeholder:text-faint hover:border-line-strong focus:border-olive focus:ring-3 focus:ring-olive/15 lg:text-[15px]"
      />
    </section>
  )
}

/* =============================================================
   Vouchers
   ============================================================= */

function ListaVouchers({
  className = '',
  vouchers,
  duplicados,
  total,
  onAbrir,
}: {
  className?: string
  vouchers: Voucher[]
  duplicados: Set<string>
  total: ReturnType<typeof compararConSistema>['total']
  onAbrir: (v: Voucher | null) => void
}) {
  return (
    <section aria-label="Vouchers" className={`min-w-0 overflow-hidden rounded-2xl border border-line bg-card shadow-card ${className}`}>
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3 lg:px-5">
        <div className="flex flex-col">
          <h2 className="m-0 text-[15px] font-semibold">
            Vouchers <span className="font-mono text-[13px] font-normal text-muted">{vouchers.length}</span>
          </h2>
          <span className="font-mono text-[11px] text-muted">
            {fmtMonto(total.total)} · propinas {fmtMonto(total.propinas)}
          </span>
        </div>
        <Button icon={<Plus size={16} />} onClick={() => onAbrir(null)}>
          Agregar
        </Button>
      </div>
      {vouchers.length === 0 ? (
        <p className="m-0 px-5 py-10 text-center text-sm text-faint">Sacale una foto al reporte o agregá los vouchers a mano.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {vouchers.map((v, i) => {
            const dup = duplicados.has(v.id)
            const alta = propinaAlta(v)
            const nuevaMarca = i === 0 || marcaBase(vouchers[i - 1].marca) !== marcaBase(v.marca)
            return (
              <li key={v.id}>
                {nuevaMarca && (
                  <div className="border-b border-divider bg-foot px-4 py-1.5 text-[11px] font-semibold tracking-wide text-ink-2 uppercase lg:px-5">{marcaBase(v.marca)}</div>
                )}
                <button
                  type="button"
                  onClick={() => onAbrir(v)}
                  aria-label={`Cupón ${v.cupon || 'sin número'}, ${v.marca}, ${fmtMonto(v.total)}. Editar`}
                  className={`group flex w-full items-center gap-3 border-b border-divider px-4 py-3 text-left transition-colors hover:bg-head active:bg-hover lg:px-5 ${dup || alta ? 'bg-[#FBEFD9]/45' : ''}`}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono text-[14px] font-semibold">CO {v.cupon || '—'}</span>
                      <span className="truncate text-[12px] text-muted">{v.marca}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[12px] text-ink-2">•••• {v.tarjeta_ultimos4 || '----'}</span>
                      {v.origen && <Pill {...pillNeutral}>{v.origen}</Pill>}
                      {dup && <Pill {...pillWarn}>Posible duplicado</Pill>}
                      {alta && <Pill {...pillWarn}>Propina &gt; 25 %</Pill>}
                      {v.editado_a_mano && (
                        <Pill {...pillNeutral}>
                          <Pencil size={10} aria-hidden="true" />
                          Editado
                        </Pill>
                      )}
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className="font-mono text-[15px] font-semibold">{fmtMonto(v.total)}</span>
                    <span className={`font-mono text-[11px] ${alta ? 'font-semibold text-warn' : 'text-muted'}`}>
                      {fmtMonto(v.importe)}
                      {v.propina > 0 && ` + ${fmtMonto(v.propina)}`}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {vouchers.length > 0 && (
        <div className="flex items-baseline justify-between bg-foot px-4 py-3 lg:px-5">
          <span className="text-[13px] font-semibold">Total</span>
          <span className="flex flex-col items-end">
            <span className="font-mono text-[17px] font-semibold">{fmtMonto(total.total)}</span>
            <span className="font-mono text-[11px] text-muted">
              importe {fmtMonto(total.importe)} + propinas {fmtMonto(total.propinas)}
            </span>
          </span>
        </div>
      )}
    </section>
  )
}

function EditorVoucher({
  borrador,
  reportes,
  marcas,
  guardando,
  onCambiar,
  onGuardar,
  onBorrar,
  onCerrar,
}: {
  borrador: Borrador | null
  reportes: Reporte[]
  marcas: string[]
  guardando: boolean
  onCambiar: (b: Borrador) => void
  onGuardar: () => void
  onBorrar: (id: string) => void
  onCerrar: () => void
}) {
  if (!borrador) return null
  const set = (patch: Partial<Borrador>) => onCambiar({ ...borrador, ...patch })
  const importe = leerMonto(borrador.importe)
  const propina = leerMonto(borrador.propina)
  const valido = borrador.marca.trim() !== '' && importe > 0
  return (
    <Sheet
      open
      title={borrador.id ? `Cupón ${borrador.cupon || 'sin número'}` : 'Agregar voucher'}
      subtitle={borrador.id ? 'Corregí lo que la IA leyó mal' : 'Cargalo a mano'}
      onClose={onCerrar}
      footer={
        <>
          {borrador.id && (
            <Button variant="danger" icon={<Trash2 size={16} />} onClick={() => onBorrar(borrador.id!)}>
              Borrar
            </Button>
          )}
          <Button variant="primary" size="lg" className="flex-1" onClick={onGuardar} loading={guardando} disabled={!valido}>
            {borrador.id ? 'Guardar' : 'Agregar'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Cupón">{(id) => <TextInput id={id} inputMode="numeric" value={borrador.cupon} onChange={(e) => set({ cupon: e.target.value })} placeholder="4651" />}</Field>
        <Field label="Tarjeta (últimos 4)">
          {(id) => <TextInput id={id} inputMode="numeric" maxLength={4} value={borrador.tarjeta} onChange={(e) => set({ tarjeta: e.target.value.replace(/\D/g, '') })} placeholder="5591" />}
        </Field>
      </div>
      <Field label="Marca">
        {(id) => (
          <>
            <TextInput id={id} list="marcas-voucher" value={borrador.marca} onChange={(e) => set({ marca: e.target.value.toUpperCase() })} placeholder="VISA DEBITO" autoCapitalize="characters" />
            <datalist id="marcas-voucher">
              {marcas.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </>
        )}
      </Field>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium text-ink-2">Origen</span>
        <Segmented
          label="Origen"
          value={borrador.origen || 'NAC'}
          onChange={(o) => set({ origen: o })}
          options={[
            { value: 'NAC', label: 'Nacional' },
            { value: 'INT', label: 'Internacional' },
          ]}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Importe" hint="Sin la propina">
          {(id) => <TextInput id={id} inputMode="decimal" value={borrador.importe} onChange={(e) => set({ importe: e.target.value })} placeholder="0" className="font-mono" />}
        </Field>
        <Field label="Propina" error={propinaAlta({ importe, propina }) ? 'Más del 25 % del importe: ¿está bien?' : null}>
          {(id) => <TextInput id={id} inputMode="decimal" value={borrador.propina} onChange={(e) => set({ propina: e.target.value })} placeholder="0" className="font-mono" />}
        </Field>
      </div>
      <div className="flex items-baseline justify-between rounded-xl bg-foot px-4 py-3">
        <span className="text-[13px] font-semibold">Total del voucher</span>
        <span className="font-mono text-[17px] font-semibold">{fmtMonto(importe + propina)}</span>
      </div>
      {reportes.length > 1 && (
        <Field label="Reporte">
          {(id) => (
            <Select id={id} value={borrador.reporte_id ?? ''} onChange={(e) => set({ reporte_id: e.target.value || null })}>
              <option value="">Sin reporte</option>
              {reportes.map((r) => (
                <option key={r.id} value={r.id}>
                  Lote {r.lote || '—'} · Term {r.terminal || '—'}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
    </Sheet>
  )
}
