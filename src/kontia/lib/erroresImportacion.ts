export interface GrupoErrorImportacion {
  clave: string;
  mensaje: string;
  cantidad: number;
  sqlHint?: string;
  archivosEjemplo: string[];
}

function normalizarError(raw: string): { clave: string; mensaje: string; sqlHint?: string } {
  const msg = raw.trim() || "Sin detalle";

  const tablaFaltante = msg.match(/Could not find the table '([^']+)' in the schema cache/i);
  if (tablaFaltante?.[1]) {
    const tabla = tablaFaltante[1];
    const esDfn =
      /fiscal_document|workflow_events|sat_metadata|deductibility|accounting_policy|document_complement|document_attachment|cfdi_ingestion_jobs/i.test(
        tabla,
      );
    return {
      clave: `missing-table:${tabla}`,
      mensaje: `Falta la tabla ${tabla} en la caché de Supabase`,
      sqlHint: esDfn
        ? "Ejecuta db/kontia/0021_cfdi_dfn_unify_soft_cancel.sql en Supabase → SQL Editor (termina con NOTIFY pgrst, 'reload schema')."
        : "Ejecuta db/kontia/esquema_facturas_pkrxf.sql en Supabase → SQL Editor (termina con NOTIFY pgrst, 'reload schema').",
    };
  }

  const columnaFaltante = msg.match(
    /Could not find the '([^']+)' column of '([^']+)' in the schema cache/i,
  );
  if (columnaFaltante?.[1] && columnaFaltante[2]) {
    const col = columnaFaltante[1];
    const tabla = columnaFaltante[2];
    const esConcepto = tabla.toLowerCase().includes("cfdi_conceptos");
    return {
      clave: `missing-col:${tabla}.${col}`,
      mensaje: `Falta la columna ${col} en ${tabla}`,
      sqlHint: esConcepto
        ? "Ejecuta db/kontia/0021_cfdi_dfn_unify_soft_cancel.sql en Supabase → SQL Editor para agregar las columnas faltantes de cfdi_conceptos."
        : "Recarga el esquema con NOTIFY pgrst, 'reload schema'; o aplica la migración SQL correspondiente en Supabase.",
    };
  }

  const sinUuid = msg.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    "<UUID>",
  );
  return {
    clave: `msg:${sinUuid.toLowerCase()}`,
    mensaje: sinUuid === msg ? msg : `${sinUuid} (varios documentos)`,
  };
}

export function agruparErroresImportacion(
  errores: ReadonlyArray<{ name: string; error?: string }>,
): GrupoErrorImportacion[] {
  const mapa = new Map<string, GrupoErrorImportacion>();
  for (const item of errores) {
    if (!item.error) continue;
    const norm = normalizarError(item.error);
    const existente = mapa.get(norm.clave);
    if (existente) {
      existente.cantidad += 1;
      if (existente.archivosEjemplo.length < 3 && !existente.archivosEjemplo.includes(item.name)) {
        existente.archivosEjemplo.push(item.name);
      }
    } else {
      mapa.set(norm.clave, {
        clave: norm.clave,
        mensaje: norm.mensaje,
        cantidad: 1,
        ...(norm.sqlHint !== undefined ? { sqlHint: norm.sqlHint } : {}),
        archivosEjemplo: [item.name],
      });
    }
  }
  return [...mapa.values()].sort((a, b) => b.cantidad - a.cantidad);
}
