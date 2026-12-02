import { ChevronRight, CreditCard, Moon, Plus, Sun } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { PageBody, PageHeader } from '../../components/PageHeader'
import { useToast } from '../../components/toast'
import { Button, EmptyState, Field, Pill, Segmented, Sheet, Skeleton, TextInput, pillDanger, pillNeutral, pillOk } from '../../components/ui'
import { fechaLarga, jornadaActual } from '../../lib/fechas'
import { useLocalId } from '../../lib/local'
import { TURNOS, useCierresCaja, type ResumenCierre, type Turno } from '../../lib/vouchers'
import { fmtMonto } from './formato'

/** Historial de cierres de caja (control de vouchers del datáfono). */
export function VouchersPage() {
  const localId = useLocalId()
  const { cierres, loading, error, reload, crear } = useCierresCaja(localId)
  const navigate = useNavigate()
  const toast = useToast()
  const [nuevo, setNuevo] = useState(false)
  const [fecha, setFecha] = useState(jornadaActual)
  const [turno, setTurno] = useState<Turno>(() => (new Date().getHours() >= 6 && new Date().getHours() < 17 ? 'mediodia' : 'noche'))
  const [creando, setCreando] = useState(false)

  const abrirNuevo = () => {
    setFecha(jornadaActual())
    setTurno(new Date().getHours() >= 6 && new Date().getHours() < 17 ? 'mediodia' : 'noche')
    setNuevo(true)
  }

  const confirmar = async () => {
    if (!fecha) return
    setCreando(true)
    const r = await crear(fecha, turno)
    setCreando(false)
    if (r.error || !r.id) return toast.show(r.error ?? 'No se pudo crear el cierre.', { tone: 'error' })
    setNuevo(false)
    navigate(`/vouchers/${r.id}`)
  }

  const yaExiste = cierres.some((c) => c.fecha === fecha && c.turno === turno)

  return (
    <>
      <PageHeader
        title="Vouchers"
        subtitle="Cierre de caja · tarjetas contra el sistema de ventas"
        actions={
          <Button variant="primary" icon={<Plus size={17} />} onClick={abrirNuevo} className="max-lg:h-11 max-lg:px-3.5">
            Nuevo cierre
          </Button>
        }
      />
      <PageBody className="max-w-[900px]">
        {error ? (
          <EmptyState
            icon={<CreditCard size={22} />}
            title="No se pudieron cargar los cierres"
            description={error}
            action={
              <Button variant="primary" onClick={reload}>
                Reintentar
              </Button>
            }
          />
        ) : loading ? (
          <div className="flex flex-col gap-2" aria-busy="true" aria-label="Cargando">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[76px] rounded-2xl" />
            ))}
          </div>
        ) : cierres.length === 0 ? (
          <EmptyState
            icon={<CreditCard size={22} />}
            title="Todavía no hay cierres"
            description="Creá un cierre, sacale una foto al reporte de transacciones del datáfono y la app lee los vouchers sola."
            action={
              <Button variant="primary" icon={<Plus size={17} />} onClick={abrirNuevo}>
                Nuevo cierre
              </Button>
            }
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Cierres de caja">
            {cierres.map((c) => (
              <li key={c.id}>
                <FilaCierre c={c} onAbrir={() => navigate(`/vouchers/${c.id}`)} />
              </li>
            ))}
          </ul>
        )}
      </PageBody>

      <Sheet
        open={nuevo}
        title="Nuevo cierre de caja"
        onClose={() => setNuevo(false)}
        footer={
          <Button variant="primary" size="lg" className="w-full" onClick={confirmar} loading={creando} disabled={!fecha}>
            {yaExiste ? 'Abrir el cierre' : 'Crear cierre'}
          </Button>
        }
      >
        <Field label="Fecha">{(id) => <TextInput id={id} type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />}</Field>
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-medium text-ink-2">Turno</span>
          <Segmented
            label="Turno"
            value={turno}
            onChange={setTurno}
            options={[
              { value: 'mediodia', label: 'Mediodía', icon: <Sun size={15} /> },
              { value: 'noche', label: 'Noche', icon: <Moon size={15} /> },
            ]}
          />
        </div>
        {yaExiste && <p className="m-0 text-sm text-muted">Ya hay un cierre de ese día y turno: se abre el que existe.</p>}
      </Sheet>
    </>
  )
}

function FilaCierre({ c, onAbrir }: { c: ResumenCierre; onAbrir: () => void }) {
  const lectura =
    c.verificado === null ? { ...pillNeutral, t: 'Sin fotos' } : c.verificado ? { ...pillOk, t: 'Lectura verificada' } : { ...pillDanger, t: 'Revisar lectura' }
  const dif = c.diferencia === null ? { ...pillNeutral, t: 'Falta el sistema' } : c.diferencia === 0 ? { ...pillOk, t: 'Cuadra' } : { ...pillDanger, t: `Dif. ${fmtMonto(c.diferencia, true)}` }
  return (
    <button
      type="button"
      onClick={onAbrir}
      className="flex w-full items-center gap-3 rounded-2xl border border-line bg-card px-4 py-3.5 text-left shadow-card transition-[border-color,background-color] hover:border-line-strong hover:bg-head active:bg-hover lg:px-5"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-olive-soft text-olive" aria-hidden="true">
        {c.turno === 'noche' ? <Moon size={18} /> : <Sun size={18} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-[15px] font-semibold first-letter:uppercase">{fechaLarga(c.fecha)}</span>
          <span className="text-[13px] text-muted">{TURNOS[c.turno]}</span>
        </span>
        <span className="flex flex-wrap items-center gap-1.5">
          <Pill {...lectura}>{lectura.t}</Pill>
          <Pill {...dif}>{dif.t}</Pill>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="font-mono text-[15px] font-semibold">{fmtMonto(c.total)}</span>
        <span className="font-mono text-[11px] text-muted">
          {c.cantidad} voucher{c.cantidad === 1 ? '' : 's'}
        </span>
      </span>
      <ChevronRight size={18} className="shrink-0 text-faint" aria-hidden="true" />
    </button>
  )
}
