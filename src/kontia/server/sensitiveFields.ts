/**
 * KONTIA — Candado de cifrado por defecto (Pilar 2)
 * ---------------------------------------------------------------------------
 * No confía en una lista de nombres "bonitos": exige que todo campo marcado como sensible tenga
 * columna cifrada, IV y versión de key; además falla si aparece una columna con pinta de secreto
 * que no esté declarada en el manifiesto.
 */
export interface ColumnaSchema {
  table_name: string;
  column_name: string;
  data_type: string;
}

export interface CampoManifiesto {
  campo: string;
  cifrado: string;
  iv: string;
  version?: string;
}

export interface TablaManifiesto {
  tabla: string;
  campos: CampoManifiesto[];
}

export interface ManifiestoSensibles {
  version: number;
  tablas: TablaManifiesto[];
  columnasIgnoradas: string[];
}

export interface ResultadoAuditoriaSensibles {
  ok: boolean;
  errores: string[];
  revisados: number;
}

const PATRON_SOSPECHOSO = /(_encrypted|_password|_secret|_token|_private_key|_api_key)$/i;
const esVersion = (tipo: string) => /^(integer|bigint|smallint)$/i.test(tipo);

export function auditarCamposSensibles(
  manifiesto: ManifiestoSensibles,
  columnas: ColumnaSchema[]
): ResultadoAuditoriaSensibles {
  const errores: string[] = [];
  const indice = new Map(columnas.map((c) => [`${c.table_name}.${c.column_name}`, c]));
  const declaradas = new Set<string>();
  let revisados = 0;

  for (const tabla of manifiesto.tablas) {
    for (const campo of tabla.campos) {
      revisados++;
      const cifrado = `${tabla.tabla}.${campo.cifrado}`;
      const iv = `${tabla.tabla}.${campo.iv}`;
      declaradas.add(cifrado);
      declaradas.add(iv);
      if (!indice.has(cifrado)) errores.push(`Falta la columna cifrada ${cifrado}.`);
      if (!indice.has(iv)) errores.push(`Falta el IV ${iv}.`);
      if (campo.version) {
        const ver = `${tabla.tabla}.${campo.version}`;
        declaradas.add(ver);
        const col = indice.get(ver);
        if (!col) errores.push(`Falta la versión de key ${ver}.`);
        else if (!esVersion(col.data_type)) errores.push(`${ver} debe ser entero, es ${col.data_type}.`);
      }
    }
  }

  const ignoradas = new Set((manifiesto.columnasIgnoradas ?? []).map((c) => c.trim()));
  for (const columna of columnas) {
    const llave = `${columna.table_name}.${columna.column_name}`;
    if (!PATRON_SOSPECHOSO.test(columna.column_name)) continue;
    if (declaradas.has(llave) || ignoradas.has(llave)) continue;
    errores.push(
      `Columna sensible no declarada: ${llave}. Declárala en config/sensitive-fields.json y cífrala; no puede quedar en texto plano.`
    );
  }

  return { ok: errores.length === 0, errores, revisados };
}
