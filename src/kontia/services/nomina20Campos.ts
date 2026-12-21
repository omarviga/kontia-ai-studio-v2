// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser del export de nómina «20 campos» (SAT / CONTPAQi)
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 * La empresa no está dada de alta en Chekdor, así que no hay archivo de dispersión que
 * exportar. Pero SÍ existe el export de nómina que produce su sistema actual: una fila por
 * recibo (CFDI Nómina 1.2) con el total a pagar.
 *
 * Con ese archivo se puede construir la dispersión sin depender de nadie: el neto por
 * trabajador es lo que debía salir del banco.
 *
 * Agrupar por `Fecha Pago` es lo que convierte el export en una dispersión: cada fecha de
 * pago corresponde a un cargo bancario.
 *
 * PRIVACIDAD
 *
 * El export trae CURP, NSS y RFC de personas reales. Este módulo sólo lee los campos que
 * la conciliación necesita (UUID, num. empleado, nombre, RFC, fecha, neto); no se guarda
 * el archivo completo ni se persisten CURP/NSS.
 *
 * FORMATO
 *
 * Primera línea: encabezados separados por tabulador. Se mapean por NOMBRE, no por
 * posición: los exports cambian de orden entre versiones y de sistema en sistema.
 */

export interface ReciboNomina {
  uuid: string;
  numEmpleado: string;
  nombre: string;
  rfc: string;
  /** Fecha de pago en ISO (AAAA-MM-DD), derivada de `Fecha Pago` (dd/mm/aaaa). */
  fechaPago: string;
  /** Importe neto a pagar (columna `Total`). */
  neto: number;
  diasPagados: number;
  departamento: string;
  banco: string;
}

export interface ErrorNomina {
  numero: number;
  contenido: string;
  motivo: string;
}

export interface NominaParseada {
  recibos: ReciboNomina[];
  /** Recibos agrupados por fecha de pago ISO: cada grupo es una dispersión. */
  porFecha: Map<string, ReciboNomina[]>;
  errores: ErrorNomina[];
  totalGeneral: number;
}

function normalizar(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]/g, '');
}

/** Cabeceras del export, por alias. */
const ALIAS: Record<string, string[]> = {
  uuid: ['uuid'],
  rfc: ['rfcreceptor', 'rfc'],
  nombre: ['nombrereceptor', 'nombre'],
  numEmpleado: ['numempleado', 'numeroempleado'],
  fechaPago: ['fechapago'],
  total: ['total'],
  diasPagados: ['numdiaspagados', 'diaspagados'],
  departamento: ['departamento'],
  banco: ['banco'],
  tipoComprobante: ['tipocomprobante'],
};

function campoDe(encabezado: string): string | null {
  const n = normalizar(encabezado);
  for (const [campo, alias] of Object.entries(ALIAS)) {
    if (alias.includes(n)) return campo;
  }
  return null;
}

/** dd/mm/aaaa → aaaa-mm-dd. Devuelve '' si no es una fecha válida. */
export function fechaAISO(texto: string): string {
  const m = texto.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  const [, d, mes, a] = m;
  const dia = d.padStart(2, '0');
  const mm = mes.padStart(2, '0');
  const fecha = new Date(Number(a), Number(mm) - 1, Number(dia));
  if (
    fecha.getFullYear() !== Number(a) ||
    fecha.getMonth() !== Number(mm) - 1 ||
    fecha.getDate() !== Number(dia)
  ) {
    return '';
  }
  return `${a}-${mm}-${dia}`;
}

function numero(texto: string): number {
  const limpio = (texto ?? '').replace(/[$\s]/g, '').replace(/,/g, '');
  const n = Number.parseFloat(limpio);
  return Number.isFinite(n) ? n : Number.NaN;
}

/**
 * Parsea el export de nómina de 20 campos.
 *
 * @throws si no encuentra la línea de encabezados requerida (uuid, fecha pago, total).
 */
export function parsearNomina20Campos(contenido: string): NominaParseada {
  const errores: ErrorNomina[] = [];
  const recibos: ReciboNomina[] = [];
  const filas = contenido.replace(/\r\n?/g, '\n').split('\n');

  const idxEncabezado = filas.findIndex((f) => {
    const n = normalizar(f);
    return n.includes('uuid') && n.includes('fechapago') && n.includes('total');
  });
  if (idxEncabezado === -1) {
    throw new Error(
      'No se encontró la línea de encabezados del export de nómina (debe incluir UUID, ' +
        'Fecha Pago y Total), separados por tabulador.'
    );
  }

  const cabeceras = filas[idxEncabezado].split('\t');
  const mapa = new Map<string, number>();
  cabeceras.forEach((c, i) => {
    const campo = campoDe(c);
    if (campo && !mapa.has(campo)) mapa.set(campo, i);
  });
  for (const requerido of ['uuid', 'fechaPago', 'total']) {
    if (!mapa.has(requerido)) {
      throw new Error(`El export de nómina no tiene la columna requerida «${requerido}».`);
    }
  }

  for (let idx = idxEncabezado + 1; idx < filas.length; idx++) {
    const texto = filas[idx];
    if (texto.trim() === '') continue;
    const campos = texto.split('\t');
    const valor = (campo: string): string => {
      const i = mapa.get(campo);
      return i === undefined ? '' : (campos[i] ?? '').trim();
    };
    const numeroLinea = idx + 1;

    const uuid = valor('uuid').toUpperCase();
    if (!/^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/.test(uuid)) {
      // Una línea sin UUID no es un recibo (totales, notas, líneas en blanco).
      continue;
    }

    const tipo = valor('tipoComprobante').toLowerCase();
    if (tipo && !tipo.includes('nomina')) {
      errores.push({
        numero: numeroLinea,
        contenido: texto.slice(0, 80),
        motivo: `tipo de comprobante «${tipo}» no es de nómina`,
      });
      continue;
    }

    const fechaPago = fechaAISO(valor('fechaPago'));
    if (!fechaPago) {
      errores.push({
        numero: numeroLinea,
        contenido: texto.slice(0, 80),
        motivo: `fecha de pago inválida: «${valor('fechaPago')}» (se espera dd/mm/aaaa)`,
      });
      continue;
    }

    const neto = numero(valor('total'));
    if (!Number.isFinite(neto) || neto <= 0) {
      errores.push({
        numero: numeroLinea,
        contenido: texto.slice(0, 80),
        motivo: `total inválido: «${valor('total')}» (debe ser positivo)`,
      });
      continue;
    }

    recibos.push({
      uuid,
      numEmpleado: valor('numEmpleado'),
      nombre: valor('nombre'),
      rfc: valor('rfc').toUpperCase(),
      fechaPago,
      neto: Math.round(neto * 100) / 100,
      diasPagados: numero(valor('diasPagados')) || 0,
      departamento: valor('departamento'),
      banco: valor('banco'),
    });
  }

  const porFecha = new Map<string, ReciboNomina[]>();
  for (const r of recibos) {
    const arr = porFecha.get(r.fechaPago) ?? [];
    arr.push(r);
    porFecha.set(r.fechaPago, arr);
  }

  const totalGeneral =
    Math.round(recibos.reduce((a, r) => a + r.neto, 0) * 100) / 100;

  return { recibos, porFecha, errores, totalGeneral };
}
