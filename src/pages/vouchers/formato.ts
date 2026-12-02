const fmt = new Intl.NumberFormat('es-UY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 3170 → "$ 3.170,00". Con `signo`, las diferencias llevan + o −. */
export function fmtMonto(n: number, signo = false) {
  const s = `$ ${fmt.format(Math.abs(n))}`
  if (n < 0) return `−${s}`
  return signo && n > 0 ? `+${s}` : s
}

/** "3.170,00", "3170.5", "3.170.00" → 3170 / 3170.5 / 3170. Los últimos 2 dígitos tras un separador son centavos. */
export function leerMonto(t: string): number {
  const s = t.replace(/[^\d.,]/g, '')
  if (!s) return 0
  const m = s.match(/^(.*?)[.,](\d{1,2})$/)
  const entero = (m ? m[1] : s).replace(/[.,]/g, '')
  const cents = m ? m[2].padEnd(2, '0') : '00'
  return Number(`${entero || '0'}.${cents}`)
}

/** Para mostrar en un campo editable: 3170 → "3.170", 3170.5 → "3.170,50". */
export function montoEditable(n: number) {
  if (!n) return ''
  return Number.isInteger(n) ? n.toLocaleString('es-UY') : fmt.format(n)
}
