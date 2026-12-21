// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — IMSS: parser de emisiones EMA/EBA (texto delimitado)
 * ---------------------------------------------------------------------------
 * NO existe un layout oficial público de los .TXT de EMA (EMI-1) ni EBA
 * (EMI-2): el importador NUNCA usa posiciones fijas. El usuario confirma el
 * mapeo columna → destino (por índice o por nombre de encabezado) y este
 * parser sólo aplica ese mapeo.
 *
 * Destinos conocidos: `nss`, `nombre`, `dias`, `salarioDiario` y cualquier
 * clave de montos (`cuotaFija`, `excedentePat`, `excedenteObr`,
 * `prestDineroPat`, `prestDineroObr`, `gastosMedPat`, `gastosMedObr`,
 * `rtPat`, `ivPat`, `ivObr`, `guarderiasPat`, `retiroPat`, `ceavPat`,
 * `ceavObr`, `aportacionInfonavit`, `amortizacion`, `seguroDanos`,
 * `totalPatron`, `totalObrero`). Los montos van en `montos` (jsonb) con
 * esas mismas claves; lo que no venga mapeado queda en 0.
 */

export interface FilaEmision {
  nss: string;
  nombre: string;
  dias: number;
  salarioDiario: number;
  montos: Record<string, number>;
}

export interface ErrorEmision {
  linea: number;
  motivo: string;
}

/** Mapeo destino → índice de columna (0-based) o nombre de encabezado. */
export type MapeoColumnas = Record<string, number | string>;

const normalizar = (texto: string): string =>
  texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const aNumero = (texto: string | undefined): number => {
  if (texto === undefined) return 0;
  const limpio = texto.replace(/[$\s]/g, '').replace(/,/g, '');
  if (limpio === '' || limpio === '-') return 0;
  const n = Number(limpio);
  return Number.isFinite(n) ? n : Number.NaN;
};

/** Divide una línea por el delimitador, respetando comillas dobles. */
export function dividirLinea(linea: string, delimitador: string): string[] {
  if (delimitador === '\t') return linea.split('\t');
  const partes: string[] = [];
  let actual = '';
  let entreComillas = false;
  for (const ch of linea) {
    if (ch === '"') {
      entreComillas = !entreComillas;
    } else if (ch === delimitador && !entreComillas) {
      partes.push(actual);
      actual = '';
    } else {
      actual += ch;
    }
  }
  partes.push(actual);
  return partes.map((p) => p.trim().replace(/^"(.*)"$/, '$1'));
}

/**
 * Parsea el texto de una emisión con el mapeo confirmado por el usuario.
 * Si algún valor del mapeo es un nombre, la primera línea no vacía se toma
 * como encabezado; si todos son índices, no se espera encabezado.
 */
export function parsearEmisionTexto(
  texto: string,
  delimitador: string,
  mapeo: MapeoColumnas,
): { filas: FilaEmision[]; errores: ErrorEmision[] } {
  if (!texto.trim()) throw new Error('El archivo de emisión está vacío.');
  if (mapeo.nss === undefined || mapeo.nss === null || mapeo.nss === '') throw new Error('El mapeo debe incluir la columna del NSS.');
  const usaEncabezado = Object.values(mapeo).some((v) => typeof v === 'string');
  const lineas = texto.replace(/\r\n?/g, '\n').split('\n');
  const filas: FilaEmision[] = [];
  const errores: ErrorEmision[] = [];

  let encabezados: string[] = [];
  let inicio = 0;
  if (usaEncabezado) {
    const primera = lineas.findIndex((l) => l.trim() !== '');
    if (primera < 0) throw new Error('El archivo de emisión está vacío.');
    encabezados = dividirLinea(lineas[primera], delimitador).map(normalizar);
    inicio = primera + 1;
  }

  const indiceDe = (destino: string): number | null => {
    const valor = mapeo[destino];
    if (valor === undefined) return null;
    if (typeof valor === 'number') return valor;
    const idx = encabezados.indexOf(normalizar(valor));
    return idx >= 0 ? idx : null;
  };

  const idxNss = indiceDe('nss');
  if (idxNss === null) {
    throw new Error('No se encontró la columna del NSS en el archivo con el mapeo dado.');
  }
  const idxNombre = indiceDe('nombre');
  const idxDias = indiceDe('dias');
  const idxSalario = indiceDe('salarioDiario');
  const idxMontos: Array<{ destino: string; idx: number }> = [];
  for (const destino of Object.keys(mapeo)) {
    if (['nss', 'nombre', 'dias', 'salarioDiario'].includes(destino)) continue;
    const idx = indiceDe(destino);
    if (idx !== null) idxMontos.push({ destino, idx });
  }

  lineas.slice(inicio).forEach((linea, i) => {
    const numeroLinea = inicio + i + 1;
    if (!linea.trim()) return;
    const celdas = dividirLinea(linea, delimitador);
    const nss = (celdas[idxNss] ?? '').replace(/\D/g, '');
    if (nss.length !== 11) {
      errores.push({ linea: numeroLinea, motivo: `NSS inválido (se esperaban 11 dígitos): «${celdas[idxNss] ?? ''}».` });
      return;
    }
    const diasTexto = idxDias === null ? '' : (celdas[idxDias] ?? '');
    const dias = idxDias === null ? 0 : aNumero(diasTexto);
    if (Number.isNaN(dias) || dias < 0) {
      errores.push({ linea: numeroLinea, motivo: `Días cotizados no numéricos: «${diasTexto}».` });
      return;
    }
    const salarioTexto = idxSalario === null ? '' : (celdas[idxSalario] ?? '');
    const salarioDiario = idxSalario === null ? 0 : aNumero(salarioTexto);
    if (Number.isNaN(salarioDiario) || salarioDiario < 0) {
      errores.push({ linea: numeroLinea, motivo: `Salario diario no numérico: «${salarioTexto}».` });
      return;
    }
    const montos: Record<string, number> = {};
    for (const { destino, idx } of idxMontos) {
      const valor = aNumero(celdas[idx]);
      if (Number.isNaN(valor)) {
        errores.push({ linea: numeroLinea, motivo: `Monto no numérico en «${destino}»: «${celdas[idx] ?? ''}».` });
        return;
      }
      montos[destino] = Math.round(valor * 100) / 100;
    }
    filas.push({
      nss,
      nombre: idxNombre === null ? '' : (celdas[idxNombre] ?? ''),
      dias,
      salarioDiario: Math.round(salarioDiario * 100) / 100,
      montos,
    });
  });

  return { filas, errores };
}

/** Agrupa filas por NSS sumando días y montos (un trabajador puede tener varios renglones). */
export function agruparFilasPorNss(filas: FilaEmision[]): FilaEmision[] {
  const porNss = new Map<string, FilaEmision>();
  for (const fila of filas) {
    const existente = porNss.get(fila.nss);
    if (!existente) {
      porNss.set(fila.nss, { ...fila, montos: { ...fila.montos } });
      continue;
    }
    existente.dias += fila.dias;
    existente.salarioDiario = Math.max(existente.salarioDiario, fila.salarioDiario);
    if (fila.nombre && !existente.nombre) existente.nombre = fila.nombre;
    for (const [k, v] of Object.entries(fila.montos)) {
      existente.montos[k] = Math.round(((existente.montos[k] ?? 0) + v) * 100) / 100;
    }
  }
  return [...porNss.values()];
}

/** Encabezados de la primera línea no vacía (para construir el mapeo en la UI). */
export function encabezadosDeEmision(texto: string, delimitador: string): string[] {
  const primera = texto.replace(/\r\n?/g, '\n').split('\n').find((l) => l.trim() !== '') ?? '';
  if (!primera) return [];
  return dividirLinea(primera, delimitador);
}
