// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cliente del portal CFDI del SAT (sesión CIEC)
 * ---------------------------------------------------------------------------
 * CONTEXTO VERIFICADO (docs/_portal-exploracion.json, sesión real autenticada)
 *
 * El portal de contribuyentes es ASP.NET WebForms. Tras autenticarse por CIEC + captcha y
 * federar (WS-Federation), expone:
 *
 *   /ConsultaEmisor.aspx           → 38 campos: búsqueda por fecha/UUID/RFC, descarga ZIP,
 *                                    metadatos, representación impresa, cancelación
 *   /ConsultaReceptor.aspx         → recibidas (misma mecánica)
 *   /ConsultaDescargaMasiva.aspx   → recuperar descargas masivas (flujo oficial por paquetes)
 *   /ConsultaCancelacion.aspx      → solicitudes de cancelación
 *
 * Cada postback exige reenviar `__VIEWSTATE`, `__VIEWSTATEGENERATOR`, `__VIEWSTATEENCRYPTED`,
 * `__CSRFTOKEN`, `__EVENTTARGET`/`__EVENTARGUMENT` y los `hf*`. No hay API REST: es scraping de
 * formularios con sesión.
 *
 * POR QUÉ PORTAL Y NO EL SERVICIO SOAP
 *
 * La autenticación por servicio web (e.firma + WS-Security UsernameToken) fue rechazada
 * (`a:InvalidSecurity`) y el ambiente de pruebas del SAT está desmantelado. El portal, en cambio,
 * autentica con CIEC y ya se verificó que devuelve sesión válida.
 *
 * LO QUE ESTE ARCHIVO **NO** HACE TODAVÍA
 *
 * No parsea la tabla de resultados ni extrae el ZIP: no se capturó el HTML de resultados y no se
 * va a adivinar su estructura. `buscar` devuelve el HTML crudo para guardarlo como fixture y
 * diseñar el parser con datos reales (próxima fase).
 */
import { request as httpsRequest } from 'node:https';
import { existsSync, readFileSync } from 'node:fs';

export const PORTAL_BASE = 'https://portalcfdi.facturaelectronica.sat.gob.mx';

export const RUTAS_PORTAL = {
  emisor: '/ConsultaEmisor.aspx',
  receptor: '/ConsultaReceptor.aspx',
  descargaMasiva: '/ConsultaDescargaMasiva.aspx',
  cancelacion: '/ConsultaCancelacion.aspx',
} as const;

/** Campos del formulario de ConsultaEmisor, verificados contra la exploración real. */
export const CAMPOS_CONSULTA_EMISOR = {
  filtro: 'ctl00$MainContent$FiltroCentral',
  uuid: 'ctl00$MainContent$TxtUUID',
  rfcReceptor: 'ctl00$MainContent$TxtRfcReceptor',
  rfcTercero: 'ctl00$MainContent$TxtRfcTercero',
  fechaInicial: 'ctl00$MainContent$CldFechaInicial2$Calendario_text',
  fechaFinal: 'ctl00$MainContent$CldFechaFinal2$Calendario_text',
  hfInicial: 'ctl00$MainContent$hfInicial',
  hfFinal: 'ctl00$MainContent$hfFinal',
  hfDatos: 'ctl00$MainContent$hfDatos',
  hfFlag: 'ctl00$MainContent$hfFlag',
  hfDescarga: 'ctl00$MainContent$hfDescarga',
  hfUrlDescarga: 'ctl00$MainContent$hfUrlDescarga',
  hfParametrosMetadata: 'ctl00$MainContent$hfParametrosMetadata',
  seleccionador: 'seleccionador',
  botonBusqueda: 'ctl00$MainContent$BtnBusqueda',
  botonDescargar: 'ctl00$MainContent$BtnDescargar',
  botonMetadata: 'ctl00$MainContent$BtnMetadata',
} as const;

/**
 * Campos del formulario de ConsultaReceptor, verificados contra su formulario real.
 *
 * DIFERENCIA IMPORTANTE: recibidas no usa rango de fechas. Se consulta **un día** con selects de
 * año/mes/día y un rango de horas. El worker debe iterar día por día.
 */
export const CAMPOS_CONSULTA_RECEPTOR = {
  filtro: 'ctl00$MainContent$FiltroCentral',
  uuid: 'ctl00$MainContent$TxtUUID',
  anio: 'ctl00$MainContent$CldFecha$DdlAnio',
  mes: 'ctl00$MainContent$CldFecha$DdlMes',
  dia: 'ctl00$MainContent$CldFecha$DdlDia',
  hora: 'ctl00$MainContent$CldFecha$DdlHora',
  minuto: 'ctl00$MainContent$CldFecha$DdlMinuto',
  segundo: 'ctl00$MainContent$CldFecha$DdlSegundo',
  horaFin: 'ctl00$MainContent$CldFecha$DdlHoraFin',
  minutoFin: 'ctl00$MainContent$CldFecha$DdlMinutoFin',
  segundoFin: 'ctl00$MainContent$CldFecha$DdlSegundoFin',
  estadoComprobante: 'ctl00$MainContent$DdlEstadoComprobante',
  botonBusqueda: 'ctl00$MainContent$BtnBusqueda',
  botonDescargar: 'ctl00$MainContent$BtnDescargar',
  botonMetadata: 'ctl00$MainContent$BtnMetadata',
} as const;

/** Campos comunes de cualquier postback ASP.NET del portal. */
export const CAMPOS_ASPNET = [
  '__CSRFTOKEN',
  '__EVENTTARGET',
  '__EVENTARGUMENT',
  '__LASTFOCUS',
  '__VIEWSTATE',
  '__VIEWSTATEGENERATOR',
  '__VIEWSTATEENCRYPTED',
] as const;

export interface CampoFormulario {
  nombre: string;
  tipo: string;
  valor: string;
}

export type Cookies = Map<string, string>;

/**
 * Valores de los radios de filtro, verificados en el formulario real:
 * el portal abre en «Folio Fiscal» y los campos de fecha están `disabled`.
 * Para buscar por rango hay que postear el radio `RdoFechas` primero.
 */
export const FILTROS = { folio: 'RdoFolioFiscal', fechas: 'RdoFechas' } as const;
export const EVENTO_FILTRO_FECHAS = 'ctl00$MainContent$RdoFechas';
export const VALOR_BOTON_BUSQUEDA = 'Buscar CFDI';

/** Lee cookies de sesión en los tres formatos que produce el login CIEC. */
export function leerCookies(datos: unknown): Cookies {
  const cookies: Cookies = new Map();
  const fuente = (datos as { cookies?: unknown })?.cookies ?? datos;
  if (!fuente) return cookies;
  if (Array.isArray(fuente)) {
    for (const c of fuente as Array<{ name?: string; value?: string }>) {
      if (c?.name) cookies.set(String(c.name), String(c.value ?? ''));
    }
    return cookies;
  }
  if (typeof fuente === 'object') {
    for (const [k, v] of Object.entries(fuente as Record<string, unknown>)) {
      cookies.set(k, String(v ?? ''));
    }
  }
  return cookies;
}

export function cargarSesion(ruta: string): Cookies {
  if (!existsSync(ruta)) {
    throw new Error(
      `No existe la sesión en ${ruta}. Genera una con:\n` +
        '  python scripts/sat-ciec-login.py --rfc <RFC> --password <CIEC> ' +
        '--guardar-sesion .secrets/ciec.json'
    );
  }
  return leerCookies(JSON.parse(readFileSync(ruta, 'utf8')));
}

/**
 * Extrae inputs de un formulario HTML. Tolera orden de atributos, comillas simples o dobles y
 * ausencia de `value`.
 */
export function extraerCampos(html: string): CampoFormulario[] {
  const campos: CampoFormulario[] = [];
  const etiquetas = html.match(/<input\b[^>]*>/gi) ?? [];
  for (const etiqueta of etiquetas) {
    const atributo = (nombre: string): string | null => {
      const m = etiqueta.match(new RegExp(`${nombre}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
      return m ? (m[2] ?? m[3] ?? '') : null;
    };
    const nombre = atributo('name');
    if (!nombre) continue;
    campos.push({
      nombre,
      tipo: (atributo('type') ?? 'text').toLowerCase(),
      valor: atributo('value') ?? '',
    });
  }
  return campos;
}

/**
 * Mapa nombre→valor listo para reenviar en un postback.
 *
 * Se excluyen checkbox, radio y **submit**. Reenviar todos los submits hacía que ASP.NET
 * interpretara el primero del formulario como el botón pulsado: en recibidas devolvía un PDF
 * (BtnImprimir) en lugar de la búsqueda. El botón concreto se añade después en cada payload.
 */
export function mapadeCampos(campos: CampoFormulario[]): Record<string, string> {
  const mapa: Record<string, string> = {};
  for (const c of campos) {
    if (c.tipo === 'checkbox' || c.tipo === 'radio' || c.tipo === 'submit') continue;
    mapa[c.nombre] = c.valor;
  }
  return mapa;
}

/** Detecta si el HTML corresponde al portal autenticado o a la pantalla de login. */
export function esPortalAutenticado(html: string): boolean {
  const texto = html.toLowerCase();
  const tienePortal = /buscar cfdi|consultaemisor|consultareceptor/i.test(html);
  const tieneLogin = /iniciar sesión|ecom_user_id|userCaptcha|nidp\/wsfed/i.test(texto);
  return tienePortal && !tieneLogin;
}

/** Fecha del portal. Formato verificado: DD/MM/AAAA (pendiente de confirmar en respuesta real). */
export function fechaPortal(iso: string): string {
  const [anio, mes, dia] = iso.slice(0, 10).split('-');
  return `${dia}/${mes}/${anio}`;
}

export interface PayloadBusqueda {
  modo: 'fecha' | 'uuid' | 'rfc';
  uuid?: string;
  rfcReceptor?: string;
  rfcTercero?: string;
  desde: string;
  hasta: string;
}

/**
 * Payload del postback que selecciona el filtro «Rango de fechas».
 *
 * VERIFICADO en el formulario real: el portal abre con el radio `RdoFolioFiscal` seleccionado y
 * los campos de fecha `disabled`. El radio de fechas dispara `__doPostBack('...RdoFechas')`, que
 * vuelve a renderizar la página con las fechas habilitadas. Sin este paso, el servidor ignora las
 * fechas y devuelve la misma página (verificado: dos rangos distintos daban HTML idéntico).
 */
export function construirPayloadSeleccionFiltro(
  camposFormulario: CampoFormulario[]
): Record<string, string> {
  const payload = mapadeCampos(camposFormulario);
  payload[CAMPOS_CONSULTA_EMISOR.filtro] = FILTROS.fechas;
  payload.__EVENTTARGET = EVENTO_FILTRO_FECHAS;
  payload.__EVENTARGUMENT = '';
  return payload;
}

/**
 * Construye el payload del postback de búsqueda.
 *
 * La fecha va en `DD/MM/AAAA` (formato del calendario del portal) en el input visible y en los
 * `hfInicial`/`hfFinal`. El botón se envía con su valor real `Buscar CFDI` (verificado).
 */
export function construirPayloadBusqueda(
  camposFormulario: CampoFormulario[],
  busqueda: PayloadBusqueda
): Record<string, string> {
  const payload = mapadeCampos(camposFormulario);
  payload.__EVENTTARGET = '';
  payload.__EVENTARGUMENT = '';
  payload[CAMPOS_CONSULTA_EMISOR.filtro] = FILTROS.fechas;

  payload[CAMPOS_CONSULTA_EMISOR.fechaInicial] = fechaPortal(busqueda.desde);
  payload[CAMPOS_CONSULTA_EMISOR.fechaFinal] = fechaPortal(busqueda.hasta);
  payload[CAMPOS_CONSULTA_EMISOR.hfInicial] = fechaPortal(busqueda.desde);
  payload[CAMPOS_CONSULTA_EMISOR.hfFinal] = fechaPortal(busqueda.hasta);

  if (busqueda.modo === 'uuid' && busqueda.uuid) {
    payload[CAMPOS_CONSULTA_EMISOR.uuid] = busqueda.uuid.toUpperCase();
  }
  if (busqueda.rfcReceptor) {
    payload[CAMPOS_CONSULTA_EMISOR.rfcReceptor] = busqueda.rfcReceptor.toUpperCase();
  }
  if (busqueda.rfcTercero) {
    payload[CAMPOS_CONSULTA_EMISOR.rfcTercero] = busqueda.rfcTercero.toUpperCase();
  }

  // Valor real del botón, verificado en el formulario: «Buscar CFDI».
  payload[CAMPOS_CONSULTA_EMISOR.botonBusqueda] = VALOR_BOTON_BUSQUEDA;
  return payload;
}

/**
 * Payload de búsqueda de **recibidas**: por mes (año/mes con día vacío) y rango horario completo.
 *
 * Verificado en el formulario real: selects `DdlAnio`, `DdlMes` (1–12), `DdlDia` (01–31),
 * `DdlHora`…`DdlSegundoFin` y `DdlEstadoComprobante`. El worker itera los días del rango.
 */
export function construirPayloadBusquedaReceptor(
  camposFormulario: CampoFormulario[],
  fechaIso: string
): Record<string, string> {
  const payload = mapadeCampos(camposFormulario);
  const [anio, mes, dia] = fechaIso.slice(0, 10).split('-');
  payload.__EVENTTARGET = '';
  payload.__EVENTARGUMENT = '';
  payload[CAMPOS_CONSULTA_RECEPTOR.filtro] = FILTROS.fechas;
  payload[CAMPOS_CONSULTA_RECEPTOR.anio] = anio;
  payload[CAMPOS_CONSULTA_RECEPTOR.mes] = String(Number(mes));
  // Día vacío (valor ) = todo el mes. Verificado en el portal real: con año/mes y día vacío
  // devuelve el mes completo; con un día concreto puede no haber comprobantes y parece un fallo.
  payload[CAMPOS_CONSULTA_RECEPTOR.dia] = '0';
  payload[CAMPOS_CONSULTA_RECEPTOR.hora] = '0';
  payload[CAMPOS_CONSULTA_RECEPTOR.minuto] = '0';
  payload[CAMPOS_CONSULTA_RECEPTOR.segundo] = '0';
  payload[CAMPOS_CONSULTA_RECEPTOR.horaFin] = '23';
  payload[CAMPOS_CONSULTA_RECEPTOR.minutoFin] = '59';
  payload[CAMPOS_CONSULTA_RECEPTOR.segundoFin] = '59';
  payload[CAMPOS_CONSULTA_RECEPTOR.estadoComprobante] = '-1';
  payload[CAMPOS_CONSULTA_RECEPTOR.botonBusqueda] = VALOR_BOTON_BUSQUEDA;
  return payload;
}

export interface RespuestaPortal {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
  ubicacion?: string;
}

export type Transporte = (
  metodo: 'GET' | 'POST',
  url: string,
  cookies: Cookies,
  cuerpo?: Record<string, string>
) => Promise<RespuestaPortal>;

/** Transporte real: HTTPS con validación de certificado desactivada (el SAT usa cadena propia). */
export const transporteHttps: Transporte = (metodo, url, cookies, cuerpo) =>
  new Promise((resolve, reject) => {
    const datos = cuerpo
      ? new URLSearchParams(cuerpo).toString()
      : undefined;
    const req = httpsRequest(
      url,
      {
        method: metodo,
        rejectUnauthorized: false,
        headers: {
          ...(cookies.size > 0
            ? { Cookie: [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ') }
            : {}),
          ...(datos
            ? {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(datos),
              }
            : {}),
          'User-Agent': 'Mozilla/5.0 (KONTIA SAT portal client)',
        },
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on('data', (d: Buffer) => partes.push(d));
        res.on('end', () =>
          resolve({
            status: Number(res.statusCode ?? 0),
            headers: res.headers,
            body: Buffer.concat(partes),
            ubicacion: typeof res.headers.location === 'string' ? res.headers.location : undefined,
          })
        );
      }
    );
    req.on('error', reject);
    if (datos) req.write(datos);
    req.end();
  });

export interface ClientePortal {
  cookies: Cookies;
  transporte: Transporte;
  abrirFormulario(tipo: 'emisor' | 'receptor'): Promise<{
    html: string;
    campos: CampoFormulario[];
  }>;
  buscar(tipo: 'emisor' | 'receptor', busqueda: PayloadBusqueda): Promise<{
    html: string;
    status: number;
    redirigidoALogin: boolean;
  }>;
}

export function crearClientePortal(opciones: {
  cookies: Cookies;
  transporte?: Transporte;
}): ClientePortal {
  const transporte = opciones.transporte ?? transporteHttps;

  const abrir = async (ruta: string) => {
    const r = await transporte('GET', `${PORTAL_BASE}${ruta}`, opciones.cookies);
    const html = r.body.toString('utf8');
    if (r.status >= 300 && r.status < 400) {
      throw new Error(
        `El portal redirigió (${r.status} → ${r.ubicacion ?? '?'}). La sesión expiró: vuelve a ` +
          'iniciar sesión con captcha.'
      );
    }
    if (!esPortalAutenticado(html)) {
      throw new Error('La respuesta no parece el portal autenticado: sesión inválida o expirada.');
    }
    return { html, campos: extraerCampos(html) };
  };

  return {
    cookies: opciones.cookies,
    transporte,
    async abrirFormulario(tipo) {
      return abrir(RUTAS_PORTAL[tipo]);
    },
    async buscar(tipo, busqueda) {
      const ruta = RUTAS_PORTAL[tipo];
      const { campos } = await abrir(ruta);

      // Emitidas: el formulario abre en «Folio Fiscal» con las fechas disabled, así que hace falta
      // un postback al radio `RdoFechas` antes de buscar (verificado: sin él, dos rangos distintos
      // devuelven HTML idéntico).
      //
      // Recibidas: los selects de fecha ya están en el formulario; postear el radio cambia el
      // VIEWSTATE y el servidor ignora la búsqueda (verificado: la respuesta era byte-idéntica).
      let camposParaBusqueda = campos;
      if (tipo === 'emisor') {
        const filtro = await transporte(
          'POST',
          `${PORTAL_BASE}${ruta}`,
          opciones.cookies,
          construirPayloadSeleccionFiltro(campos)
        );
        const htmlFiltro = filtro.body.toString('utf8');
        if (filtro.status >= 300 && filtro.status < 400) {
          return { html: htmlFiltro, status: filtro.status, redirigidoALogin: true };
        }
        camposParaBusqueda = extraerCampos(htmlFiltro);
      }

      const payload =
        tipo === 'receptor'
          ? construirPayloadBusquedaReceptor(camposParaBusqueda, busqueda.desde)
          : construirPayloadBusqueda(camposParaBusqueda, busqueda);
      const r = await transporte('POST', `${PORTAL_BASE}${ruta}`, opciones.cookies, payload);
      const respuesta = r.body.toString('utf8');
      return {
        html: respuesta,
        status: r.status,
        redirigidoALogin:
          (r.status >= 300 && r.status < 400) || !esPortalAutenticado(respuesta),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Parser de resultados (estructura verificada en captura real del 2026-10-20)
// ---------------------------------------------------------------------------

export interface FilaComprobante {
  uuid: string;
  rfcEmisor: string;
  nombreEmisor: string;
  rfcReceptor: string;
  nombreReceptor: string;
  fechaEmision: string;
  fechaCertificacion: string;
  pac: string;
  total: string;
  efecto: string;
  estatusCancelacion: string;
  estadoComprobante: string;
  estatusProceso: string;
  fechaSolicitudCancelacion: string;
  fechaCancelacion: string;
  rfcTercero: string;
  motivo: string;
  folioSustitucion: string;
}

export interface ResultadosComprobantes {
  encabezados: string[];
  filas: FilaComprobante[];
}

/** Texto de una celda: sin etiquetas, entidades decodificadas y espacios colapsados. */
function textoCelda(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extrae una tabla por id balanceando etiquetas `<table>`. */
function extraerTablaPorId(html: string, id: string): string | null {
  const inicio = html.search(new RegExp('<table[^>]*id="' + id + '"', 'i'));
  if (inicio < 0) return null;
  const re = /<\/?table\b[^>]*>/gi;
  re.lastIndex = inicio;
  let nivel = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    nivel += m[0].startsWith('</') ? -1 : 1;
    if (nivel === 0) return html.slice(inicio, re.lastIndex);
  }
  return null;
}

const COLUMNAS: Array<[keyof FilaComprobante, string]> = [
  ['uuid', 'Folio Fiscal'],
  ['rfcEmisor', 'RFC Emisor'],
  ['nombreEmisor', 'Nombre o Razón Social del Emisor'],
  ['rfcReceptor', 'RFC Receptor'],
  ['nombreReceptor', 'Nombre o Razón Social del Receptor'],
  ['fechaEmision', 'Fecha de Emisión'],
  ['fechaCertificacion', 'Fecha de Certificación'],
  ['pac', 'PAC que Certificó'],
  ['total', 'Total'],
  ['efecto', 'Efecto del Comprobante'],
  ['estatusCancelacion', 'Estatus de cancelación'],
  ['estadoComprobante', 'Estado del Comprobante'],
  ['estatusProceso', 'Estatus de Proceso de Cancelación'],
  ['fechaSolicitudCancelacion', 'Fecha de Solicitud de la Cancelación'],
  ['fechaCancelacion', 'Fecha de Cancelación'],
  ['rfcTercero', 'RFC a cuenta de terceros'],
  ['motivo', 'Motivo'],
  ['folioSustitucion', 'Folio de Sustitución'],
];

/**
 * Parsea la tabla `ctl00_MainContent_tblResult`.
 *
 * La estructura se verificó contra `docs/_portal-resultados-emisor.html` (captura real). Si el SAT
 * agrega o reordena columnas, el mapeo se hace por **nombre de encabezado**, no por posición.
 * Una tabla con solo encabezados significa «sin resultados», no un error.
 */
export function parsearResultados(html: string): ResultadosComprobantes {
  const tabla = extraerTablaPorId(html, 'ctl00_MainContent_tblResult');
  if (!tabla) {
    throw new Error(
      'No se encontró la tabla de resultados (ctl00_MainContent_tblResult). ' +
        'Puede ser una página de error o un cambio de estructura del portal.'
    );
  }

  const filasHtml = [...tabla.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);
  if (filasHtml.length === 0) return { encabezados: [], filas: [] };

  const encabezados = [...filasHtml[0].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
    textoCelda(m[1])
  );

  const indice = new Map<string, number>();
  encabezados.forEach((titulo, i) => indice.set(titulo, i));

  const filas: FilaComprobante[] = [];
  for (const filaHtml of filasHtml.slice(1)) {
    const celdas = [...filaHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      textoCelda(m[1])
    );
    if (celdas.length === 0) continue; // fila vacía o de plantilla
    const fila = {} as FilaComprobante;
    for (const [campo, encabezado] of COLUMNAS) {
      const i = indice.get(encabezado);
      fila[campo] = i === undefined ? '' : (celdas[i] ?? '');
    }
    if (fila.uuid) filas.push(fila);
  }

  return { encabezados, filas };
}
