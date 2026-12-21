/**
 * KONTIA — Decisión determinista gasto vs activo (Fase 2)
 * ---------------------------------------------------------------------------
 * Responde una sola pregunta por concepto: ¿la compra va a gasto, a activo o
 * necesita revisión humana? No elige la cuenta (eso depende del catálogo de cada
 * entidad): emite el DESTINO y el motivo, y quien construye la póliza resuelve
 * `activo_fijo` o `gasto_general`.
 *
 * SEÑALES, EN ESTE ORDEN
 *
 *  1. UsoCFDI de inversión (I01–I08) → activo. Es la declaración expresa del
 *     contribuyente; si además la unidad/naturaleza dice servicio, hay
 *     incongruencia y se manda a revisión.
 *  2. Unidad de servicio (E48) o naturaleza `servicio` → gasto. Un servicio no
 *     es un bien durable, aunque su importe sea alto.
 *  3. Bien sin UsoCFDI de inversión: por debajo del umbral → gasto; en o por
 *     encima → revisión (posible activo fijo). El umbral es una POLÍTICA INTERNA
 *     de la entidad, no una regla fiscal: se puede pasar explícito.
 *  4. Sin UsoCFDI, sin naturaleza o sin importe → revisión. No se inventa.
 *
 * LÍMITE DOCUMENTADO: la adquisición de mercancías (G01) es inventario, no gasto.
 * Esta versión NO modela inventarios; un G01 se trata como bien y cae en la regla
 * 3. Se resolverá cuando exista la cuenta por defecto de inventarios.
 */

export type DestinoContable = 'gasto' | 'activo' | 'revision';
export type NaturalezaConcepto = 'bien' | 'servicio' | 'indeterminado' | null;

/** Política interna por defecto: un bien de este monto o más se revisa como posible activo. */
export const UMBRAL_BIEN_ACTIVO_MXN = 25_000;

/** Usos del CFDI que declaran inversión (Anexo 20). */
export const USOS_CFDI_INVERSION = new Set([
  'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08',
]);

export interface EntradaGastoActivo {
  usoCfdi: string | null | undefined;
  claveUnidad: string | null | undefined;
  naturaleza: NaturalezaConcepto;
  importe: number;
  /** Política de la entidad; si se omite se usa `UMBRAL_BIEN_ACTIVO_MXN`. */
  umbralActivo?: number;
}

export interface DecisionGastoActivo {
  destino: DestinoContable;
  /** Código estable de la regla aplicada (para auditoría y UI). */
  regla: string;
  /** Explicación en español para mostrar al contador. */
  motivo: string;
}

const normalizar = (v: string | null | undefined) => String(v ?? '').trim().toUpperCase();

/** ¿El concepto es un servicio? Naturaleza revisada o ClaveUnidad E48. */
export function esConceptoServicio(
  claveUnidad: string | null | undefined,
  naturaleza: NaturalezaConcepto,
): boolean {
  return naturaleza === 'servicio' || normalizar(claveUnidad) === 'E48';
}

export function decidirGastoActivo(entrada: EntradaGastoActivo): DecisionGastoActivo {
  const uso = normalizar(entrada.usoCfdi);
  const naturaleza = entrada.naturaleza ?? null;
  const importe = Number(entrada.importe) || 0;
  const umbral = entrada.umbralActivo ?? UMBRAL_BIEN_ACTIVO_MXN;
  const servicio = esConceptoServicio(entrada.claveUnidad, naturaleza);

  // 1. Inversión declarada.
  if (USOS_CFDI_INVERSION.has(uso)) {
    if (servicio) {
      return {
        destino: 'revision',
        regla: 'inversion_con_servicio',
        motivo: `UsoCFDI ${uso} es de inversión, pero la ClaveUnidad/naturaleza indica servicio.`,
      };
    }
    return {
      destino: 'activo',
      regla: 'usocfdi_inversion',
      motivo: `UsoCFDI ${uso}: inversión en activo fijo (I01–I08).`,
    };
  }

  // 2. Servicio.
  if (servicio) {
    return {
      destino: 'gasto',
      regla: 'servicio',
      motivo: 'Servicio (ClaveUnidad E48 o naturaleza servicio): no es un bien durable.',
    };
  }

  // 3. Sin evidencia suficiente.
  if (!uso) {
    return {
      destino: 'revision',
      regla: 'sin_uso_cfdi',
      motivo: 'El CFDI no declara UsoCFDI; no se puede decidir gasto vs activo.',
    };
  }
  if (naturaleza !== 'bien') {
    return {
      destino: 'revision',
      regla: 'naturaleza_no_concluyente',
      motivo: `La naturaleza del concepto es ${naturaleza ?? 'desconocida'}; requiere revisión.`,
    };
  }
  if (importe <= 0) {
    return {
      destino: 'revision',
      regla: 'sin_importe',
      motivo: 'El concepto no tiene importe; no se puede aplicar el umbral de activo.',
    };
  }

  // 4. Bien: umbral de política interna.
  if (importe >= umbral) {
    return {
      destino: 'revision',
      regla: 'bien_sobre_umbral',
      motivo: `Bien de ${importe.toFixed(2)} MXN ≥ umbral ${umbral.toFixed(2)}: posible activo fijo; clasifícalo manualmente.`,
    };
  }
  return {
    destino: 'gasto',
    regla: 'bien_bajo_umbral',
    motivo: `Bien de ${importe.toFixed(2)} MXN < umbral ${umbral.toFixed(2)}: gasto.`,
  };
}
