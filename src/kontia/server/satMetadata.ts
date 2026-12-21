// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de metadata de la descarga masiva del SAT
 * ---------------------------------------------------------------------------
 * CONTEXTO VERIFICADO (muestra real del portal, 2026-10-20)
 *
 * El portal (`ConsultaDescargaMasiva.aspx`) permite solicitar «Metadata». El archivo resultante es
 * un TXT con separador `~` y encabezado:
 *
 *   Uuid~RfcEmisor~NombreEmisor~RfcReceptor~NombreReceptor~PacCertifico~FechaEmision~
 *   FechaCertificacionSat~Monto~EfectoComprobante~Estatus~FechaCancelacion
 *
 * Ejemplo real (una línea):
 *   B9A0F43E-…~HRA811221Q94~HIELO Y REFRIGERACION…~AUOJ840813BW8~JOSE AGUILERA ORTEGA~
 *   MAS0810247C0~2026-03-02 10:42:22~2026-03-02 10:42:37~9000~N~1~
 *
 * POR QUÉ LA METADATA Y NO LA BÚSQUEDA DEL PORTAL
 *
 * La consulta interactiva (`ConsultaEmisor.aspx`) tiene un formulario ASP.NET con postbacks,
 * tabla con tablas anidadas y paginación: frágil de scrapear. La metadata de descarga masiva es un
 * archivo plano, estable y completo (168 registros en la muestra), y es el camino oficial.
 *
 * CÓDIGOS DE «Efecto del Comprobante» (documentados por el SAT)
 *   I = Ingreso · E = Egreso · T = Traslado · N = Nómina · P = Pago
 *
 * El campo `Estatus` es `1` para comprobantes vigentes en la muestra; se conserva tal cual y se
 * expone como texto, sin inventar significados que no estén documentados.
 */

export const EFECTOS_CFDI: Record<string, string> = {
  I: 'Ingreso',
  E: 'Egreso',
  T: 'Traslado',
  N: 'Nómina',
  P: 'Pago',
};

export interface FilaMetadata {
  uuid: string;
  rfcEmisor: string;
  nombreEmisor: string;
  rfcReceptor: string;
  nombreReceptor: string;
  pac: string;
  fechaEmision: string;
  fechaCertificacionSat: string;
  /** Monto como número; null si el campo no es numérico. */
  monto: number | null;
  /** Código original (I/E/T/N/P). */
  efectoCodigo: string;
  /** Nombre legible del efecto, o el código si es desconocido. */
  efecto: string;
  estatus: string;
  fechaCancelacion: string;
}

export interface MetadataParseada {
  encabezados: string[];
  filas: FilaMetadata[];
  lineasInvalidas: number;
}

const COLUMNAS_ESPERADAS = [
  'Uuid',
  'RfcEmisor',
  'NombreEmisor',
  'RfcReceptor',
  'NombreReceptor',
  'PacCertifico',
  'FechaEmision',
  'FechaCertificacionSat',
  'Monto',
  'EfectoComprobante',
  'Estatus',
  'FechaCancelacion',
];

/**
 * Parsea el archivo de metadata.
 *
 * Tolerante a propósito:
 *  - separador `~` (verificado) o `|` (variante de algunos perfiles);
 *  - encabezado en cualquier orden (se mapea por nombre);
 *  - acentos en el encabezado (`RfcEmisor` vs `RFCEmisor`) se normalizan;
 *  - líneas cortas o vacías se cuentan como inválidas y no rompen el archivo.
 */
export function parsearMetadata(contenido: string): MetadataParseada {
  const lineas = contenido
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lineas.length === 0) return { encabezados: [], filas: [], lineasInvalidas: 0 };

  const separador = lineas[0].includes('~') ? '~' : lineas[0].includes('|') ? '|' : '\t';
  const normalizar = (s: string) =>
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, '')
      .toLowerCase();

  const encabezados = lineas[0].split(separador).map((h) => h.trim());
  const indice = new Map<string, number>();
  encabezados.forEach((h, i) => indice.set(normalizar(h), i));

  const valor = (celdas: string[], nombre: string): string => {
    const i = indice.get(normalizar(nombre));
    return i === undefined ? '' : (celdas[i] ?? '').trim();
  };

  const filas: FilaMetadata[] = [];
  let lineasInvalidas = 0;

  for (const linea of lineas.slice(1)) {
    const celdas = linea.split(separador);
    const uuid = valor(celdas, 'Uuid');
    if (!/^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/.test(uuid)) {
      lineasInvalidas++;
      continue;
    }
    const montoTexto = valor(celdas, 'Monto').replace(/[,$]/g, '');
    const monto = montoTexto === '' ? null : Number(montoTexto);
    const efectoCodigo = valor(celdas, 'EfectoComprobante').toUpperCase();
    filas.push({
      uuid,
      rfcEmisor: valor(celdas, 'RfcEmisor'),
      nombreEmisor: valor(celdas, 'NombreEmisor'),
      rfcReceptor: valor(celdas, 'RfcReceptor'),
      nombreReceptor: valor(celdas, 'NombreReceptor'),
      pac: valor(celdas, 'PacCertifico'),
      fechaEmision: valor(celdas, 'FechaEmision'),
      fechaCertificacionSat: valor(celdas, 'FechaCertificacionSat'),
      monto: Number.isFinite(monto) ? monto : null,
      efectoCodigo,
      efecto: EFECTOS_CFDI[efectoCodigo] ?? efectoCodigo,
      estatus: valor(celdas, 'Estatus'),
      fechaCancelacion: valor(celdas, 'FechaCancelacion'),
    });
  }

  return { encabezados: COLUMNAS_ESPERADAS, filas, lineasInvalidas };
}

export interface DescargaMasiva {
  id: string;
  rfc: string;
  tipo: string;
  registros: number | null;
  fechaSolicitud: string;
}

/**
 * Parsea la lista de solicitudes de `ConsultaDescargaMasiva.aspx`.
 *
 * La página muestra una fila por solicitud con: UUID, RFC, tipo (Metadata/CFDI), nº de registros y
 * fecha. El HTML no se capturó todavía; se implementa sobre el **texto plano** de las filas, que sí
 * está verificado en la captura del usuario. Si el HTML cambia, `parsearListaDescargasHtml` es el
 * punto a ajustar.
 */
export function parsearListaDescargas(texto: string): DescargaMasiva[] {
  const salidas: DescargaMasiva[] = [];
  const uuid = /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/;
  for (const linea of texto.split(/\r?\n/)) {
    const partes = linea.split(/\t+|\s{2,}/).map((p) => p.trim()).filter(Boolean);
    if (partes.length < 4) continue;
    const id = partes.find((p) => uuid.test(p));
    if (!id) continue;
    const tipo = partes.find((p) => /^(metadata|cfdi|xml)$/i.test(p)) ?? '';
    const registros = partes.find((p) => /^\d+$/.test(p) && p !== id);
    salidas.push({
      id,
      rfc: partes.find((p) => /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/i.test(p)) ?? '',
      tipo: tipo ? tipo.charAt(0).toUpperCase() + tipo.slice(1).toLowerCase() : '',
      registros: registros ? Number(registros) : null,
      fechaSolicitud: partes[partes.length - 1] ?? '',
    });
  }
  return salidas;
}
