// Lee con IA las fotos del "Reporte de transacciones" del datáfono y devuelve los vouchers.
// Solo la puede usar un administrador del local. La clave de Anthropic (ANTHROPIC_API_KEY)
// y la clave de servicio de Supabase son variables de entorno del servidor: nunca salen de acá.
//
// Pedido: { local_id, cierre_id, fotos: string[] }  (rutas en el bucket "vouchers")
// Respuesta: { lote, terminal, fecha, hora, vouchers: [...], totales_impresos: [...] }
import { createClient } from 'npm:@supabase/supabase-js@2.45.4'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'

const MODELO = 'claude-sonnet-5-5'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

function claveServicio(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (legacy) return legacy
  try {
    const nuevas = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}') as Record<string, string>
    const primera = Object.values(nuevas)[0]
    if (primera) return primera
  } catch {
    // sin claves nuevas
  }
  throw new Error('Falta la clave de servicio')
}

const INSTRUCCIONES = `Vas a leer fotos de un "Reporte de transacciones" impreso por un datáfono Fiserv de Uruguay.
Las fotos pueden ser partes del mismo ticket largo (en orden) o de reportes distintos (otro lote u otra terminal).

Cómo es el ticket:
- Encabezado: fecha (DD/MM/AA), hora, comercio, "Lote" y "Term" (terminal).
- Una sección por marca, con un recuadro tipo "[MASTERCARD] - $" o "[VISA DEBITO] - $". Usá ese nombre de marca tal cual, en mayúsculas.
- Cada voucher: "CO 4651" (número de cupón), la tarjeta "************5591 NAC" (últimos 4 dígitos; NAC = nacional, INT = internacional), "Importe: $3.170,00" y, si hubo, "Propina: $317,00".
- Cada voucher se imprime DOS veces: una en la lista y otra agrupada bajo "Plan: 00 MD/CUOT: ...". Devolvé cada cupón UNA sola vez.
- "Importe" NO incluye la propina. Si no hay línea de propina, la propina es 0.
- Al final de cada marca: "TOTAL VTAS [MARCA]" (incluye propinas), la cantidad de ventas si aparece, y "Total Propinas".
- "Descuento Ley 17.934" es solo informativo: ignoralo, no lo restes.
- Números: el ticket mezcla "3.487,00" y "3.170.00". Los últimos 2 dígitos son SIEMPRE los centavos. Devolvé números (3487, 3170, 317.5), sin símbolos.
- Si dos fotos se superponen, no repitas vouchers: el cupón + lote los identifica.
- Si un dato no se lee, dejalo vacío ("") o en 0; no inventes. Si una foto no es un reporte de transacciones, devolvé listas vacías.
- Si hay varios reportes (lotes distintos), poné en lote/terminal/fecha/hora los del primero y en cada voucher y total el lote al que pertenece.

Respondé SOLO llamando a la herramienta "registrar_reporte", sin texto antes ni después.`

const HERRAMIENTA = {
  name: 'registrar_reporte',
  description: 'Registra los datos leídos del reporte de transacciones.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['lote', 'terminal', 'fecha', 'hora', 'vouchers', 'totales_impresos'],
    properties: {
      lote: { type: 'string' },
      terminal: { type: 'string' },
      fecha: { type: 'string', description: 'DD/MM/AA tal como está impresa' },
      hora: { type: 'string', description: 'HH:MM' },
      vouchers: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['cupon', 'marca', 'tarjeta_ultimos4', 'origen', 'importe', 'propina'],
          properties: {
            lote: { type: 'string', description: 'Lote del reporte al que pertenece' },
            terminal: { type: 'string' },
            cupon: { type: 'string', description: 'Número de cupón, sin "CO"' },
            marca: { type: 'string' },
            tarjeta_ultimos4: { type: 'string' },
            origen: { type: 'string', enum: ['NAC', 'INT', ''] },
            importe: { type: 'number' },
            propina: { type: 'number' },
          },
        },
      },
      totales_impresos: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['marca', 'total_ventas', 'total_propinas', 'cantidad_ventas'],
          properties: {
            lote: { type: 'string' },
            terminal: { type: 'string' },
            marca: { type: 'string' },
            total_ventas: { type: 'number' },
            total_propinas: { type: 'number' },
            cantidad_ventas: { type: 'number', description: '0 si no está impresa' },
          },
        },
      },
    },
  },
}

const tipoImagen = (ruta: string) => (ruta.endsWith('.png') ? 'image/png' : ruta.endsWith('.webp') ? 'image/webp' : 'image/jpeg')

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405)

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, claveServicio(), { auth: { persistSession: false, autoRefreshToken: false } })

    // 1) Quién llama: tiene que tener sesión y ser administrador del local
    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    if (!token) return json({ error: 'Hay que iniciar sesión' }, 401)
    const { data: quien, error: errQuien } = await admin.auth.getUser(token)
    if (errQuien || !quien.user) return json({ error: 'Sesión vencida: volvé a entrar' }, 401)

    const body = await req.json()
    const localId = String(body.local_id ?? '')
    const cierreId = String(body.cierre_id ?? '')
    const fotos: string[] = Array.isArray(body.fotos) ? body.fotos.map(String) : []
    if (!localId || !cierreId) return json({ error: 'Falta el cierre' }, 400)
    if (fotos.length === 0) return json({ error: 'No hay fotos para leer' }, 400)
    if (fotos.length > 6) return json({ error: 'Subí hasta 6 fotos por vez' }, 400)

    const { data: yo } = await admin.from('miembros').select('rol').eq('local_id', localId).eq('usuario_id', quien.user.id).maybeSingle()
    if (yo?.rol !== 'admin') return json({ error: 'Solo un administrador puede hacer esto' }, 403)

    const { data: cierre } = await admin.from('cierres_caja').select('id').eq('id', cierreId).eq('local_id', localId).maybeSingle()
    if (!cierre) return json({ error: 'Ese cierre no existe' }, 404)

    // 2) Solo fotos de la carpeta de ese cierre
    const prefijo = `${localId}/${cierreId}/`
    if (fotos.some((f) => !f.startsWith(prefijo) || f.includes('..'))) return json({ error: 'Foto inválida' }, 400)

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey) return json({ error: 'Falta configurar la clave de la IA (ANTHROPIC_API_KEY) en Supabase.' }, 500)

    const imagenes = []
    for (const ruta of fotos) {
      const { data, error } = await admin.storage.from('vouchers').download(ruta)
      if (error || !data) return json({ error: 'No se pudo abrir una de las fotos' }, 400)
      const bytes = new Uint8Array(await data.arrayBuffer())
      imagenes.push({ type: 'image', source: { type: 'base64', media_type: tipoImagen(ruta), data: encodeBase64(bytes) } })
    }

    // 3) Lectura
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODELO,
        max_tokens: 8000,
        system: INSTRUCCIONES,
        tools: [HERRAMIENTA],
        tool_choice: { type: 'auto' },
        messages: [
          {
            role: 'user',
            content: [
              ...imagenes,
              { type: 'text', text: `Son ${fotos.length} foto${fotos.length > 1 ? 's' : ''}, en orden. Leé todos los vouchers y los totales impresos.` },
            ],
          },
        ],
      }),
    })
    if (!r.ok) {
      const detalle = await r.text()
      console.error('Anthropic', r.status, detalle.slice(0, 500))
      if (r.status === 401) return json({ error: 'La clave de la IA no es válida. Revisá ANTHROPIC_API_KEY en Supabase.' }, 500)
      if (r.status === 429 || r.status === 529) return json({ error: 'La IA está saturada. Probá de nuevo en un minuto.' }, 503)
      return json({ error: 'La IA no pudo leer las fotos. Probá de nuevo.' }, 502)
    }
    const respuesta = await r.json()
    const bloques: { type: string; input?: unknown; text?: string }[] = respuesta.content ?? []
    const uso = bloques.find((c) => c.type === 'tool_use')
    if (uso?.input) return json(uso.input)
    // Si respondió en texto, se toma el JSON que haya en la respuesta
    const texto = bloques
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n')
    const inicio = texto.indexOf('{')
    const fin = texto.lastIndexOf('}')
    if (inicio >= 0 && fin > inicio) {
      try {
        const datos = JSON.parse(texto.slice(inicio, fin + 1))
        if (Array.isArray(datos.vouchers)) return json(datos)
      } catch {
        // no era JSON
      }
    }
    console.error('Respuesta sin datos', JSON.stringify(respuesta).slice(0, 500))
    return json({ error: 'La IA no devolvió datos. Probá con una foto más nítida.' }, 502)
  } catch (e) {
    console.error(e)
    return json({ error: 'Error inesperado leyendo las fotos' }, 500)
  }
})
