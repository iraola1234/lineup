import ExcelJS from 'exceljs'
import { fechaLarga } from '../../lib/fechas'
import { TURNOS, compararConSistema, marcaBase, posiblesDuplicados, propinaAlta, type CierreCaja, type TotalPos, type Voucher } from '../../lib/vouchers'

const OLIVA = 'FF55624A'
const FONDO_TOTAL = 'FFF3F2EE'
const ROJO = 'FFA33A2C'
const FMT_PESOS = '"$" #,##0.00'

function encabezado(ws: ExcelJS.Worksheet, titulo: string, sub: string, columnas: { header: string; width: number; fmt?: string }[]) {
  ws.getCell('A1').value = titulo
  ws.getCell('A1').font = { bold: true, size: 14 }
  ws.getCell('A2').value = sub
  ws.getCell('A2').font = { color: { argb: 'FF77766F' } }
  const head = ws.getRow(4)
  columnas.forEach((c, i) => {
    const col = ws.getColumn(i + 1)
    col.width = c.width
    if (c.fmt) col.numFmt = c.fmt
    const cell = head.getCell(i + 1)
    cell.value = c.header
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: OLIVA } }
    cell.alignment = { vertical: 'middle', horizontal: c.fmt ? 'right' : 'left' }
  })
  head.height = 22
  ws.views = [{ state: 'frozen', ySplit: 4 }]
}

function filaTotal(row: ExcelJS.Row, n: number) {
  for (let i = 1; i <= n; i++) {
    const c = row.getCell(i)
    c.font = { bold: true }
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FONDO_TOTAL } }
  }
}

export async function exportarCierreCaja(local: string, cierre: CierreCaja, vouchers: Voucher[], totales: TotalPos[]) {
  const wb = new ExcelJS.Workbook()
  wb.creator = local
  const titulo = `Cierre de caja · ${TURNOS[cierre.turno]} · ${fechaLarga(cierre.fecha)}`
  const duplicados = posiblesDuplicados(vouchers)

  // ---------- Vouchers ----------
  const ws = wb.addWorksheet('Vouchers')
  const cols = [
    { header: 'Cupón', width: 10 },
    { header: 'Marca', width: 18 },
    { header: 'Tarjeta', width: 10 },
    { header: 'Origen', width: 8 },
    { header: 'Importe', width: 14, fmt: FMT_PESOS },
    { header: 'Propina', width: 13, fmt: FMT_PESOS },
    { header: 'Total', width: 14, fmt: FMT_PESOS },
    { header: 'Observación', width: 34 },
  ]
  encabezado(ws, titulo, local, cols)
  const ordenados = [...vouchers].sort((a, b) => marcaBase(a.marca).localeCompare(marcaBase(b.marca)) || a.marca.localeCompare(b.marca) || a.cupon.localeCompare(b.cupon, undefined, { numeric: true }))
  let n = 5
  for (const v of ordenados) {
    const obs = [duplicados.has(v.id) ? 'Posible duplicado' : '', propinaAlta(v) ? 'Propina > 25 %' : '', v.editado_a_mano ? 'Editado a mano' : ''].filter(Boolean).join(' · ')
    const row = ws.getRow(n)
    row.values = [v.cupon, v.marca, v.tarjeta_ultimos4 ? `•••• ${v.tarjeta_ultimos4}` : '', v.origen ?? '', v.importe, v.propina, { formula: `E${n}+F${n}`, result: v.importe + v.propina }, obs]
    if (obs) row.getCell(8).font = { color: { argb: duplicados.has(v.id) || propinaAlta(v) ? 'FF8A5A12' : 'FF77766F' } }
    n++
  }
  const fin = n - 1
  n++
  // Subtotales por marca (crédito y débito juntos, como el sistema de ventas)
  const marcas = [...new Set(ordenados.map((v) => marcaBase(v.marca)))]
  for (const m of marcas) {
    const vs = ordenados.filter((v) => marcaBase(v.marca) === m)
    const row = ws.getRow(n)
    row.values = ['', `Subtotal ${m}`, `${vs.length} voucher${vs.length === 1 ? '' : 's'}`, '', vs.reduce((s, v) => s + v.importe, 0), vs.reduce((s, v) => s + v.propina, 0), vs.reduce((s, v) => s + v.total, 0)]
    row.font = { bold: true }
    n++
  }
  const tot = ws.getRow(n)
  tot.values = ['', 'Total', `${vouchers.length} vouchers`, '', { formula: `SUM(E5:E${fin})` }, { formula: `SUM(F5:F${fin})` }, { formula: `SUM(G5:G${fin})` }]
  filaTotal(tot, cols.length)

  // ---------- Resumen ----------
  const comp = compararConSistema(vouchers, totales, cierre.pos_incluye_propina)
  const rs = wb.addWorksheet('Resumen')
  const colsR = [
    { header: 'Marca', width: 16 },
    { header: 'Total vouchers', width: 16, fmt: FMT_PESOS },
    { header: 'Total propinas', width: 16, fmt: FMT_PESOS },
    { header: 'Cantidad', width: 10, fmt: '0' },
    { header: 'Sistema de ventas', width: 18, fmt: FMT_PESOS },
    { header: 'Diferencia', width: 14, fmt: FMT_PESOS },
  ]
  encabezado(rs, titulo, `${local} · Diferencia = ${cierre.pos_incluye_propina ? 'total vouchers (con propina)' : 'importe vouchers (sin propina)'} − sistema de ventas`, colsR)
  let r = 5
  for (const f of comp.filas) {
    const row = rs.getRow(r)
    row.values = [f.marca, f.total, f.propinas, f.cantidad, f.sistema ?? null, f.diferencia ?? null]
    if (f.diferencia) row.getCell(6).font = { bold: true, color: { argb: ROJO } }
    r++
  }
  const t = rs.getRow(r)
  t.values = ['Total', comp.total.total, comp.total.propinas, comp.total.cantidad, comp.total.sistema, comp.total.diferencia]
  filaTotal(t, colsR.length)
  if (comp.total.diferencia) t.getCell(6).font = { bold: true, color: { argb: ROJO } }
  if (cierre.notas) {
    rs.getCell(`A${r + 2}`).value = 'Notas'
    rs.getCell(`A${r + 2}`).font = { bold: true }
    rs.getCell(`B${r + 2}`).value = cierre.notas
  }

  const buf = await wb.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${local} - Vouchers ${cierre.fecha} ${TURNOS[cierre.turno]}.xlsx`.replace(/[\\/:*?"<>|]/g, '')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
