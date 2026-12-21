/**
 * KONTIA — F-01: cobertura de clasificación de CFDI recibidos
 * ---------------------------------------------------------------------------
 * Un CFDI recibido SIN clasificación no puede tratarse como limpio. Sólo una clasificación
 * `approved` cuenta como revisada. `provisional` y "sin filas" bloquean.
 */
export interface ClasificacionFila {
  cfdi_document_id: string;
  status: string;
}

export interface CoberturaClasificacion {
  total: number;
  aprobadas: number;
  provisionales: number;
  sinClasificar: number;
  cfdisBloqueados: number;
}

export function evaluarCoberturaClasificacion(
  cfdiIds: string[],
  clasificaciones: ClasificacionFila[]
): CoberturaClasificacion {
  const porCfdi = new Map<string, Set<string>>();
  for (const c of clasificaciones) {
    const id = String(c.cfdi_document_id);
    const estados = porCfdi.get(id) ?? new Set<string>();
    estados.add(String(c.status));
    porCfdi.set(id, estados);
  }
  let aprobadas = 0;
  let provisionales = 0;
  let sinClasificar = 0;
  for (const id of cfdiIds) {
    const estados = porCfdi.get(id);
    if (!estados || estados.size === 0) {
      sinClasificar += 1;
      continue;
    }
    if (estados.has('approved')) {
      aprobadas += 1;
      continue;
    }
    provisionales += 1;
  }
  return {
    total: cfdiIds.length,
    aprobadas,
    provisionales,
    sinClasificar,
    cfdisBloqueados: provisionales + sinClasificar,
  };
}
