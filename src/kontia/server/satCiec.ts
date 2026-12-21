// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Flujo de autenticación CIEC del SAT (lado servidor)
 * ---------------------------------------------------------------------------
 * Sólo lo usa el middleware de desarrollo (`vite.config.ts`). NO se importa desde
 * el navegador: contiene la lógica que no puede correr en el cliente.
 *
 * POR QUÉ HACE FALTA UN PROXY
 *
 * El navegador no puede autenticarse contra el SAT directamente por dos razones:
 *
 *  1. **CORS**: los servidores del SAT no envían cabeceras `Access-Control-Allow-*`,
 *     así que `fetch` desde la página falla.
 *  2. **TLS**: el SAT usa DH de 1024 bits (`ERR_SSL_DH_KEY_TOO_SMALL`) y no publica
 *     los certificados intermedios. Un navegador moderno ni siquiera completa el
 *     handshake.
 *
 * Además, la contraseña debe viajar sólo al proxy local, no quedarse en el cliente
 * ni en tráfico que el cliente controla.
 *
 * FLUJO VERIFICADO CONTRA EL SAT REAL
 *
 *   GET  portalcfdi.facturaelectronica.sat.gob.mx/
 *     -> NIDP (cfdiau.sat.gob.mx) -> form POST a /nidp/wsfed/ep?...&option=credential
 *   POST ...&option=credential  (vacío)
 *     -> página de credenciales con Ecom_User_ID / Ecom_Password / userCaptcha
 *   POST credenciales + captcha
 *     -> veredicto en `var error = '...'` del JavaScript
 *
 * SEGURIDAD
 *
 *  · La contraseña vive SÓLO en memoria del servidor, en la sesión de este flujo.
 *    No se escribe en disco, no se registra en logs, no vuelve al cliente.
 *  · Las sesiones caducan (TTL) y se descartan al terminar.
 *  · El servidor corre en `npm run dev` (local). En producción esto debe vivir en
 *    una Edge Function o backend, nunca en el bundle del cliente.
 */
import { randomUUID } from 'node:crypto';
import https from 'node:https';
import { URL } from 'node:url';

const PORTAL = 'https://portalcfdi.facturaelectronica.sat.gob.mx/';
const BASE_NIDP = 'https://cfdiau.sat.gob.mx';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

/** Cómo caduca una sesión de login en memoria. */
const TTL_MS = 10 * 60 * 1000;
/** Máximo de redirecciones a seguir. El flujo NIDP usa 2-3. */
const MAX_REDIRECTS = 10;

export interface RespuestaHttp {
  status: number;
  url: string;
  body: string;
  /** Cabecera `Location` en redirecciones (3xx). Sin ella no se puede seguir. */
  location?: string;
}

export interface ResultadoLogin {
  exito: boolean;
  mensaje: string;
  /** `true` si el SAT rechazó el captcha: conviene pedir otro y reintentar. */
  captchaInvalido: boolean;
  /** `true` si el SAT rechazó RFC/contraseña: reintentar no sirve. */
  credencialesInvalidas: boolean;
  /** PNG del captcha nuevo, si el SAT emitió uno (para reintentar sin re-login). */
  captchaNuevo?: string;
  /** Identificador de la sesión ya autenticada, para operar el portal. */
  sesionAutenticada?: string;
}

interface SesionServidor {
  id: string;
  rfc: string;
  /** Contraseña en memoria. Nunca se persiste ni se registra. */
  password: string;
  cookies: Map<string, string>;
  urlCredenciales: string;
  captchaPng: Buffer;
  creadaEn: number;
  intentos: number;
}

/**
 * Sesión YA autenticada: sólo cookies, sin contraseña.
 *
 * La contraseña se descarta en cuanto el SAT acepta el login. Las cookies son lo
 * único que hace falta para operar el portal, y caducan solas.
 */
interface SesionAutenticada {
  id: string;
  rfc: string;
  cookies: Map<string, string>;
  /** URL donde aterrizó el SAT tras el login federado. */
  urlPortal: string;
  creadaEn: number;
}

const sesiones = new Map<string, SesionServidor>();
const sesionesAutenticadas = new Map<string, SesionAutenticada>();

/** Elimina sesiones caducadas. Se llama en cada petición: no hay temporizador. */
function limpiarCaducadas(): void {
  const ahora = Date.now();
  for (const [id, s] of sesiones) {
    if (ahora - s.creadaEn > TTL_MS) sesiones.delete(id);
  }
  for (const [id, s] of sesionesAutenticadas) {
    if (ahora - s.creadaEn > TTL_MS) sesionesAutenticadas.delete(id);
  }
}

// ---------------------------------------------------------------------------
// HTTP con el TLS del SAT
// ---------------------------------------------------------------------------
/**
 * Petición HTTPS tolerante al TLS del SAT.
 *
 * `ciphers: 'DEFAULT@SECLEVEL=1'` baja el nivel de seguridad de OpenSSL SÓLO para
 * estas conexiones: sin ello el handshake falla con `ERR_SSL_DH_KEY_TOO_SMALL`
 * porque el SAT usa parámetros Diffie-Hellman de 1024 bits.
 *
 * `rejectUnauthorized: false` es necesario porque el SAT no envía los certificados
 * intermedios (incumple RFC 5280 §6.1). Es una concesión al estado real de sus
 * servidores, limitada a este módulo.
 */
function peticionCruda(
  metodo: string,
  urlTexto: string,
  cookies: Map<string, string>,
  cuerpo?: string
): Promise<RespuestaHttp> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlTexto);
    const cabeceras: Record<string, string> = {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'es-MX,es;q=0.9',
      Accept: 'text/html,application/xhtml+xml',
      // Sin compresión: evita tener que descomprimir en este cliente mínimo.
      'Accept-Encoding': 'identity',
    };
    if (cookies.size > 0) {
      cabeceras.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (cuerpo !== undefined) {
      cabeceras['Content-Type'] = 'application/x-www-form-urlencoded';
      cabeceras['Content-Length'] = String(Buffer.byteLength(cuerpo));
    }

    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        method: metodo,
        headers: cabeceras,
        rejectUnauthorized: false,
        ciphers: 'DEFAULT@SECLEVEL=1',
        timeout: 40000,
      },
      (res) => {
        // Acumular cookies nuevas antes de seguir redirecciones.
        const setCookie = res.headers['set-cookie'];
        if (setCookie) {
          for (const linea of Array.isArray(setCookie) ? setCookie : [setCookie]) {
            const par = linea.split(';')[0];
            const eq = par.indexOf('=');
            if (eq > 0) cookies.set(par.slice(0, eq).trim(), par.slice(eq + 1).trim());
          }
        }

        const trozos: Buffer[] = [];
        res.on('data', (c: Buffer) => trozos.push(c));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            url: urlTexto,
            body: Buffer.concat(trozos).toString('utf8'),
            location: res.headers.location,
          })
        );
      }
    );
    req.on('timeout', () => req.destroy(new Error('El SAT no respondió en 40 s.')));
    req.on('error', reject);
    if (cuerpo !== undefined) req.write(cuerpo);
    req.end();
  });
}

/**
 * Petición con seguimiento MANUAL de redirecciones, conservando cookies.
 *
 * Node no sigue redirecciones por sí solo, y hay que hacerlo a mano para que la
 * cookie de sesión del NIDP se envíe en cada salto. El flujo del SAT usa 2-3.
 *
 * Detalle importante: cuando un 3xx responde a un POST, el siguiente salto se hace
 * con **GET** (comportamiento de los navegadores: 303 y 302 lo convierten). Si se
 * repitiera el POST con las credenciales, el SAT lo tomaría como un envío doble.
 */
async function peticion(
  metodo: string,
  urlTexto: string,
  cookies: Map<string, string>,
  cuerpo?: string
): Promise<RespuestaHttp> {
  let actual = urlTexto;
  let metodoActual = metodo;

  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const respuesta = await peticionCruda(metodoActual, actual, cookies, cuerpo);

    if (respuesta.status < 300 || respuesta.status >= 400 || !respuesta.location) {
      return respuesta;
    }

    // Resolver relativo contra absoluto.
    actual = respuesta.location.startsWith('http')
      ? respuesta.location
      : new URL(respuesta.location, actual).toString();

    // Tras un 3xx, el cuerpo ya no se reenvía y el método pasa a GET.
    metodoActual = 'GET';
    cuerpo = undefined;
  }

  throw new Error(
    `El SAT encadenó más de ${MAX_REDIRECTS} redirecciones. Última URL: ${actual}`
  );
}

// ---------------------------------------------------------------------------
// Extracción de piezas del HTML
// ---------------------------------------------------------------------------
function extraerAccionFormulario(html: string): string | null {
  const m = /<form[^>]*action="([^"]+)"/i.exec(html);
  return m ? m[1] : null;
}

function extraerCaptcha(html: string): Buffer | null {
  const m = /src="data:image\/[a-z]+;base64,([^"]+)"/i.exec(html);
  return m ? Buffer.from(m[1], 'base64') : null;
}

/**
 * Extrae el veredicto del SAT.
 *
 * EL SAT NO PONE EL ERROR EN EL HTML: lo inyecta con JavaScript.
 *
 *   var error = 'Captcha no válido';
 *   if (error != '' || error.length != 0) { $('#msgError').html(...); ... }
 *
 * El `<div id="msgError">` llega vacío y con `display:none`. Buscar el texto en el
 * DOM da falso negativo — comprobado contra el SAT real.
 */
export function extraerErrorSat(html: string): string {
  const m = /var\s+error\s*=\s*(['"])([\s\S]*?)\1/i.exec(html);
  return m ? m[2].trim() : '';
}

// ---------------------------------------------------------------------------
// API del flujo
// ---------------------------------------------------------------------------
export interface CaptchaInicial {
  sessionId: string;
  /** PNG en data URL, listo para `<img src>`. */
  captcha: string;
}

/**
 * Inicia un intento de login: llega a la página de credenciales y devuelve el captcha.
 *
 * Se abre una sesión HTTP NUEVA en cada intento. Reutilizar la sesión anterior
 * fallaba: tras un login rechazado, el estado del NIDP queda a medias y el POST
 * siguiente vuelve a la página de federación sin mostrar el formulario. Medido:
 * «No se llegó al formulario de credenciales».
 */
export async function iniciarLogin(rfc: string, password: string): Promise<CaptchaInicial> {
  limpiarCaducadas();

  const rfcLimpio = (rfc ?? '').trim().toUpperCase();
  if (!rfcLimpio) throw new Error('El RFC es obligatorio.');
  if (!password) throw new Error('La contraseña es obligatoria.');

  const cookies = new Map<string, string>();

  // 1. Entrada al portal: redirige al NIDP.
  const entrada = await peticion('GET', PORTAL, cookies);
  const accion = extraerAccionFormulario(entrada.body);
  if (!accion) {
    throw new Error(
      `El portal del SAT no devolvió el formulario de federación esperado. ` +
        `Respuesta: ${entrada.body.slice(0, 160)}`
    );
  }

  // 2. Avanzar al formulario de credenciales.
  const destino = accion.startsWith('http') ? accion : BASE_NIDP + accion;
  const credenciales = await peticion('POST', destino, cookies, '');
  if (!credenciales.body.includes('userCaptcha')) {
    throw new Error(
      'No se llegó al formulario de credenciales del SAT (no aparece el campo ' +
        'userCaptcha). Puede ser un cambio en el portal o un bloqueo temporal.'
    );
  }

  const png = extraerCaptcha(credenciales.body);
  if (!png) {
    throw new Error(
      'No se encontró el captcha en la página de credenciales del SAT. ' +
        'El SAT pudo cambiar el HTML.'
    );
  }

  const id = randomUUID();
  sesiones.set(id, {
    id,
    rfc: rfcLimpio,
    password,
    cookies,
    urlCredenciales: destino,
    captchaPng: png,
    creadaEn: Date.now(),
    intentos: 0,
  });

  return { sessionId: id, captcha: `data:image/png;base64,${png.toString('base64')}` };
}

/** Reemplaza la sesión por una nueva y devuelve un captcha fresco. */
async function refrescarCaptcha(sesion: SesionServidor): Promise<CaptchaInicial> {
  const nuevo = await iniciarLogin(sesion.rfc, sesion.password);
  sesiones.delete(sesion.id);
  return nuevo;
}

/**
 * Envía el captcha resuelto y evalúa el veredicto del SAT.
 *
 * Si el captcha falla, devuelve uno NUEVO para reintentar sin volver a teclear la
 * contraseña. Si fallan las credenciales, no se reintenta: es un error del usuario.
 */
export async function verificarCaptcha(
  sessionId: string,
  textoCaptcha: string
): Promise<ResultadoLogin> {
  limpiarCaducadas();
  const sesion = sesiones.get(sessionId);
  if (!sesion) {
    throw new Error('La sesión expiró o no existe. Vuelve a iniciar el proceso.');
  }
  const texto = (textoCaptcha ?? '').trim();
  if (!texto) throw new Error('Escribe el texto del captcha.');

  sesion.intentos += 1;

  const cuerpo = new URLSearchParams({
    option: 'credential',
    Ecom_User_ID: sesion.rfc,
    Ecom_Password: sesion.password,
    userCaptcha: texto,
    submit: 'Enviar',
  }).toString();

  const respuesta = await peticion(
    'POST',
    sesion.urlCredenciales,
    sesion.cookies,
    cuerpo
  );
  const html = respuesta.body;
  const errorSat = extraerErrorSat(html);
  const errorLower = errorSat.toLowerCase();

  // Señal positiva: desapareció el formulario de captcha.
  if (!html.includes('userCaptcha')) {
    // ANTES aquí se borraba la sesión y se perdían las cookies: el login tenía
    // éxito y el resultado era inservible. Ahora las cookies se conservan para
    // operar el portal, y lo único que se descarta es la CONTRASEÑA.
    const idAutenticada = randomUUID();
    sesionesAutenticadas.set(idAutenticada, {
      id: idAutenticada,
      rfc: sesion.rfc,
      cookies: new Map(sesion.cookies),
      urlPortal: respuesta.url,
      creadaEn: Date.now(),
    });
    sesiones.delete(sessionId);

    return {
      exito: true,
      mensaje: `Sesión iniciada en el SAT como ${sesion.rfc}.`,
      captchaInvalido: false,
      credencialesInvalidas: false,
      sesionAutenticada: idAutenticada,
    };
  }

  const captchaInvalido = errorLower.includes('captcha');
  const credencialesInvalidas =
    !captchaInvalido &&
    ['rfz', 'rfc', 'contraseña', 'credenciales', 'incorrect', 'no es válido'].some((p) =>
      errorLower.includes(p)
    );

  if (captchaInvalido) {
    const pngNuevo = extraerCaptcha(html);
    return {
      exito: false,
      mensaje: `El SAT rechazó el captcha${errorSat ? `: «${errorSat}»` : ''}. Prueba con el nuevo.`,
      captchaInvalido: true,
      credencialesInvalidas: false,
      captchaNuevo: pngNuevo
        ? `data:image/png;base64,${pngNuevo.toString('base64')}`
        : undefined,
    };
  }

  if (credencialesInvalidas) {
    sesiones.delete(sessionId);
    return {
      exito: false,
      mensaje: `El SAT rechazó el RFC o la contraseña: «${errorSat}». Verifica los datos.`,
      captchaInvalido: false,
      credencialesInvalidas: true,
    };
  }

  // El SAT volvió a mostrar el formulario sin veredicto reconocible.
  return {
    exito: false,
    mensaje:
      'El SAT devolvió el formulario de login sin un veredicto reconocible. ' +
      `Revisa que la contraseña sea correcta. (error=${errorSat || 'vacío'})`,
    captchaInvalido: false,
    credencialesInvalidas: false,
  };
}

/** Descarta una sesión y su contraseña de la memoria del servidor. */
export function cancelarSesion(sessionId: string): void {
  sesiones.delete(sessionId);
}

// ---------------------------------------------------------------------------
// Exploración del portal ya autenticado
// ---------------------------------------------------------------------------
/**
 * Estructura resumida de una página del portal.
 *
 * No se guarda el HTML completo (pesa y contiene datos del contribuyente): sólo lo
 * necesario para saber qué formularios y rutas ofrece el portal.
 */
export interface PaginaExplorada {
  url: string;
  status: number;
  titulo: string;
  /** `true` si la página parece ser el portal autenticado y no el login. */
  autenticada: boolean;
  enlaces: Array<{ href: string; texto: string }>;
  formularios: Array<{ action: string; method: string; campos: string[] }>;
}

export interface ExploracionPortal {
  sesionAutenticada: string;
  rfc: string;
  portal: PaginaExplorada;
  /** Páginas relacionadas con descarga/consulta que se siguieron. */
  relacionadas: PaginaExplorada[];
  /**
   * Datos del POST de WS-Federation cuando el portal devolvió una página intermedia.
   *
   * El landing autenticado del SAT no es el portal de facturación: es un formulario con
   * `wa`/`wresult`/`wctx` que hay que postear para federar la sesión al portal real. Sin
   * completar ese paso el diagnóstico ve «0 enlaces» y parece que el portal no tiene nada.
   */
  federacion?: {
    /** URL a la que se posteó (la del `action` del formulario). */
    action: string;
    /** Nombres de los campos enviados. Nunca se guarda el valor del token. */
    campos: string[];
    /** Si se llegó a una página del portal después de federar. */
    completada: boolean;
  };
  /** Dónde quedó el resultado completo, para revisión. */
  archivo: string;
}

function extraerTitulo(html: string): string {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
}

function extraerEnlaces(html: string): Array<{ href: string; texto: string }> {
  const salida: Array<{ href: string; texto: string }> = [];
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const texto = m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    // Se descartan javascript:, #, y anclas vacías.
    if (!m[1] || m[1].startsWith('#') || m[1].toLowerCase().startsWith('javascript')) continue;
    salida.push({ href: m[1], texto: texto.slice(0, 90) });
  }
  // Deduplicar por href conservando el primer texto no vacío.
  const vistos = new Map<string, string>();
  for (const e of salida) {
    if (!vistos.has(e.href) || (!vistos.get(e.href) && e.texto)) vistos.set(e.href, e.texto);
  }
  return [...vistos.entries()].map(([href, texto]) => ({ href, texto }));
}

function extraerFormularios(html: string): PaginaExplorada['formularios'] {
  const salida: PaginaExplorada['formularios'] = [];
  const reForm = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m: RegExpExecArray | null;
  while ((m = reForm.exec(html)) !== null) {
    const attrs = m[1];
    const cuerpo = m[2];
    const action = /action=["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
    const method = (/method=["']([^"']*)["']/i.exec(attrs)?.[1] ?? 'get').toUpperCase();
    const campos: string[] = [];
    const reCampo = /<input\b[^>]*>/gi;
    let c: RegExpExecArray | null;
    while ((c = reCampo.exec(cuerpo)) !== null) {
      const nombre = /name=["']([^"']+)["']/i.exec(c[0])?.[1];
      const tipo = /type=["']([^"']+)["']/i.exec(c[0])?.[1] ?? 'text';
      if (nombre) campos.push(`${nombre}:${tipo}`);
    }
    salida.push({ action, method, campos });
  }
  return salida;
}

function resumirPagina(url: string, respuesta: RespuestaHttp): PaginaExplorada {
  const html = respuesta.body;
  const bajo = html.toLowerCase();
  return {
    url,
    status: respuesta.status,
    titulo: extraerTitulo(html),
    // El portal autenticado no vuelve a pedir credenciales.
    autenticada: !bajo.includes('usercaptcha') && !bajo.includes('ecom_user_id'),
    enlaces: extraerEnlaces(html).slice(0, 120),
    formularios: extraerFormularios(html).slice(0, 12),
  };
}

/** Palabras que sugieren una página de consulta o descarga de CFDI. */
const INTERES = /descarga|consulta|cfdi|factura|recibid|emitid/i;

/** Decodifica las entidades HTML que el SAT usa en los `value` del formulario. */
function decodificarEntidades(texto: string): string {
  return texto
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, '&');
}

/**
 * Extrae el POST de WS-Federation del landing autenticado.
 *
 * El portal no entrega su HTML al primer GET: devuelve un formulario con `wa`, `wresult` y
 * `wctx` que el navegador postea solo. Sin completar ese paso se ve una página vacía y se
 * concluye (mal) que el portal no ofrece nada. Se localiza el form por la presencia de
 * `wresult`, que es el token de seguridad.
 */
function extraerPostWsFed(
  html: string,
  urlBase: string
): { action: string; campos: Record<string, string> } | null {
  const formularios = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)];
  for (const f of formularios) {
    const apertura = f[0].slice(0, f[0].indexOf('>') + 1);
    const cuerpo = f[1] ?? '';
    if (!/name=["']?wresult["']?/i.test(cuerpo)) continue;

    const accionCruda = /action=["']([^"']*)["']/i.exec(apertura)?.[1] ?? urlBase;
    const campos: Record<string, string> = {};
    for (const m of cuerpo.matchAll(/<input\b[^>]*>/gi)) {
      const etiqueta = m[0];
      const nombre = /name=["']([^"']*)["']/i.exec(etiqueta)?.[1];
      if (!nombre) continue;
      const valor = /value=["']([\s\S]*?)["']/i.exec(etiqueta)?.[1] ?? '';
      campos[decodificarEntidades(nombre)] = decodificarEntidades(valor);
    }
    if (Object.keys(campos).length === 0) continue;
    return { action: decodificarEntidades(accionCruda), campos };
  }
  return null;
}

/**
 * Explora el portal ya autenticado y deja el resultado en un archivo.
 *
 * POR QUÉ ESTO EXISTE: no conozco la estructura actual del portal de CFDI y no
 * quiero adivinarla. En lugar de inventar rutas, se navega con la sesión real y se
 * registra qué formularios y enlaces ofrece. Con eso se implementa la descarga
 * sobre hechos.
 *
 * Se limita a la portada + 4 páginas relacionadas para no convertir esto en un
 * crawler: es un diagnóstico, no un rastreo.
 */
export async function explorarPortal(sesionAutenticada: string): Promise<ExploracionPortal> {
  limpiarCaducadas();
  const sesion = sesionesAutenticadas.get(sesionAutenticada);
  if (!sesion) {
    throw new Error(
      'No hay una sesión autenticada con ese identificador. Vuelve a conectar con el SAT.'
    );
  }

  const portada = await peticion('GET', PORTAL, sesion.cookies);
  let pagina = resumirPagina(PORTAL, portada);

  // El landing autenticado puede ser un formulario WS-Fed en lugar del portal. Se postea
  // para completar la federación antes de leer enlaces; si no, el diagnóstico sale vacío.
  let federacion: ExploracionPortal['federacion'];
  const postWsFed = extraerPostWsFed(portada.body, PORTAL);
  if (postWsFed) {
    const cuerpo = new URLSearchParams(postWsFed.campos).toString();
    try {
      const federada = await peticion('POST', postWsFed.action, sesion.cookies, cuerpo);
      const paginaFederada = resumirPagina(postWsFed.action, federada);
      federacion = {
        action: postWsFed.action,
        campos: Object.keys(postWsFed.campos),
        completada: paginaFederada.status >= 200 && paginaFederada.status < 400,
      };
      // Si la federación devolvió una página real (con enlaces o título distinto), es la
      // que se explora. Si volvió vacía, se conserva la portada para no perder el dato.
      if (paginaFederada.enlaces.length > 0 || paginaFederada.formularios.length > 0) {
        pagina = paginaFederada;
      }
    } catch (e) {
      federacion = {
        action: postWsFed.action,
        campos: Object.keys(postWsFed.campos),
        completada: false,
      };
      void e;
    }
  }

  // Seguir enlaces que apunten a consulta/descarga de CFDI.
  const candidatos: string[] = [];
  for (const enlace of pagina.enlaces) {
    if (candidatos.length >= 4) break;
    if (!INTERES.test(enlace.href) && !INTERES.test(enlace.texto)) continue;
    const absoluta = enlace.href.startsWith('http')
      ? enlace.href
      : new URL(enlace.href, PORTAL).toString();
    if (absoluta === PORTAL || candidatos.includes(absoluta)) continue;
    candidatos.push(absoluta);
  }

  const relacionadas: PaginaExplorada[] = [];
  for (const url of candidatos) {
    try {
      const r = await peticion('GET', url, sesion.cookies);
      relacionadas.push(resumirPagina(url, r));
    } catch {
      // Una página que falla no invalida el diagnóstico: se anota como no accesible.
      relacionadas.push({
        url,
        status: 0,
        titulo: '(no accesible)',
        autenticada: false,
        enlaces: [],
        formularios: [],
      });
    }
  }

  const resultado: ExploracionPortal = {
    sesionAutenticada,
    rfc: sesion.rfc,
    portal: pagina,
    relacionadas,
    ...(federacion ? { federacion } : {}),
    archivo: 'docs/_portal-exploracion.json',
  };

  // Se escribe en disco para poder revisar la estructura sin copiar HTML a mano.
  // El archivo NO contiene credenciales ni cookies, sólo rutas y nombres de campo.
  try {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    const destino = path.resolve(process.cwd(), 'docs', '_portal-exploracion.json');
    await fs.mkdir(path.dirname(destino), { recursive: true });
    await fs.writeFile(destino, JSON.stringify(resultado, null, 2), 'utf8');
    resultado.archivo = destino;
  } catch {
    // Si no se puede escribir, el diagnóstico sigue siendo válido en memoria.
  }

  return resultado;
}

/** Indica si una sesión autenticada sigue viva, sin volver a pedir captcha. */
export async function sesionAutenticadaViva(id: string): Promise<boolean> {
  limpiarCaducadas();
  const sesion = sesionesAutenticadas.get(id);
  if (!sesion) return false;
  try {
    const r = await peticion('GET', PORTAL, sesion.cookies);
    const html = r.body.toLowerCase();
    return !html.includes('usercaptcha') && !html.includes('ecom_user_id');
  } catch {
    return false;
  }
}

/** Descarta una sesión autenticada (cookies). */
export function cerrarSesionAutenticada(id: string): void {
  sesionesAutenticadas.delete(id);
}

/** Sólo para diagnóstico/tests: cuántas sesiones hay vivas. */
export function sesionesActivas(): number {
  limpiarCaducadas();
  return sesiones.size;
}

/** Sólo para diagnóstico/tests: cuántas sesiones autenticadas hay vivas. */
export function sesionesAutenticadasActivas(): number {
  limpiarCaducadas();
  return sesionesAutenticadas.size;
}

export { refrescarCaptcha };
