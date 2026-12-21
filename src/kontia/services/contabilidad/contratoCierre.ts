/**
 * KONTIA — Contrato de estados, eventos y evidencias del cierre (Entregable 0)
 * ---------------------------------------------------------------------------
 * Define la máquina de estados del cierre contable-fiscal sobre TRES dimensiones que evolucionan
 * de forma INDEPENDIENTE:
 *
 *   - OPERATIVO (procesamiento): ¿descargado, importado, clasificado, conciliado?
 *   - CONTABLE  (registro):      ¿generó póliza? ¿fue revisada y contabilizada?
 *   - FISCAL    (cumplimiento):  ¿tratamiento fiscal validado? ¿obligación determinada?
 *
 * Un CFDI puede estar operativamente procesado, contablemente contabilizado y fiscalmente
 * PENDIENTE de validación: son tres dimensiones, no un único estado "completado".
 *
 * El avance del cierre se calcula a partir de ESTADOS (que derivan de EVIDENCIAS), nunca de
 * pantallas visitadas. Este módulo es puro y es la única fuente de verdad del contrato.
 */

export type EstadoOperativo = 'no_descargado' | 'descargado' | 'importado' | 'clasificado' | 'conciliado';
export type EstadoContable = 'sin_poliza' | 'poliza_propuesta' | 'contabilizada';
export type EstadoFiscal = 'pendiente_validacion' | 'con_hallazgo' | 'validado' | 'determinado';

export interface EstadoCierreDocumento {
  uuid: string;
  operativo: EstadoOperativo;
  contable: EstadoContable;
  fiscal: EstadoFiscal;
}

export type EventoCierre =
  | 'descargar'
  | 'importar'
  | 'clasificar'
  | 'conciliar'
  | 'proponer_poliza'
  | 'contabilizar'
  | 'validar_fiscal'
  | 'determinar';

/** Evidencias reales que respaldan cada transición. */
export type EvidenciaCierre =
  | 'metadata_sat'           // fila en sat_metadata_documents
  | 'xml_importado'          // cfdi_documents + xml_hash
  | 'conceptos_desglosados'  // cfdi_conceptos con cuenta asignada
  | 'match_bancario'         // reconciliation_match confirmado/manual_override
  | 'poliza_draft'           // journal_entry en draft
  | 'poliza_posted'          // journal_entry posted (con posted_by)
  | 'clasificacion_fiscal'   // resultado de clasificacionFiscal (aprobado/rechazado)
  | 'determinacion'          // obligación determinada (ISR/IVA/DIOT)

type Dimension = 'operativo' | 'contable' | 'fiscal';

interface ReglaTransicion {
  evento: EventoCierre;
  dimension: Dimension;
  desde: string[];       // estados previos permitidos
  evidencia: EvidenciaCierre;
  hacia: string;         // estado resultante
}

/** Reglas deterministas de transición (fuente de verdad). */
export const TRANSICIONES: ReglaTransicion[] = [
  { evento: 'descargar',       dimension: 'operativo', desde: ['no_descargado'],            evidencia: 'metadata_sat',          hacia: 'descargado' },
  { evento: 'importar',        dimension: 'operativo', desde: ['descargado'],               evidencia: 'xml_importado',         hacia: 'importado' },
  { evento: 'clasificar',      dimension: 'operativo', desde: ['importado', 'descargado'],  evidencia: 'conceptos_desglosados', hacia: 'clasificado' },
  { evento: 'conciliar',       dimension: 'operativo', desde: ['importado', 'clasificado'], evidencia: 'match_bancario',        hacia: 'conciliado' },
  { evento: 'proponer_poliza', dimension: 'contable',  desde: ['sin_poliza'],               evidencia: 'poliza_draft',          hacia: 'poliza_propuesta' },
  { evento: 'contabilizar',    dimension: 'contable',  desde: ['poliza_propuesta'],         evidencia: 'poliza_posted',         hacia: 'contabilizada' },
  { evento: 'validar_fiscal',  dimension: 'fiscal',    desde: ['pendiente_validacion', 'con_hallazgo'], evidencia: 'clasificacion_fiscal', hacia: 'validado' },
  { evento: 'determinar',      dimension: 'fiscal',    desde: ['validado'],                 evidencia: 'determinacion',         hacia: 'determinado' },
];

export type ResultadoTransicion =
  | { ok: true; estado: EstadoCierreDocumento }
  | { ok: false; error: string };

/** Aplica un evento si el estado previo y la evidencia lo permiten. */
export function transicionar(
  estado: EstadoCierreDocumento,
  evento: EventoCierre,
  evidencias: ReadonlySet<EvidenciaCierre>
): ResultadoTransicion {
  const reglas = TRANSICIONES.filter((r) => r.evento === evento);
  for (const r of reglas) {
    const actual = r.dimension === 'operativo' ? estado.operativo : r.dimension === 'contable' ? estado.contable : estado.fiscal;
    if (!r.desde.includes(actual)) {
      return { ok: false, error: `Transición ${evento} inválida desde ${r.dimension}=${actual} (se requiere ${r.desde.join(' | ')}).` };
    }
    if (!evidencias.has(r.evidencia)) {
      return { ok: false, error: `Falta evidencia ${r.evidencia} para el evento ${evento}.` };
    }
  }
  if (reglas.length === 0) return { ok: false, error: `Evento desconocido: ${evento}.` };

  const sig = { ...estado };
  for (const r of reglas) {
    if (r.dimension === 'operativo') sig.operativo = r.hacia as EstadoOperativo;
    else if (r.dimension === 'contable') sig.contable = r.hacia as EstadoContable;
    else sig.fiscal = r.hacia as EstadoFiscal;
  }
  return { ok: true, estado: sig };
}

/** Avance 0–100 a partir de los ESTADOS (pesos: operativo 40 · contable 30 · fiscal 30). */
export function avanceCierre(estado: EstadoCierreDocumento): number {
  const puntaje: Record<EstadoOperativo | EstadoContable | EstadoFiscal, number> = {
    no_descargado: 0, descargado: 25, importado: 50, clasificado: 75, conciliado: 100,
    sin_poliza: 0, poliza_propuesta: 50, contabilizada: 100,
    pendiente_validacion: 0, con_hallazgo: 40, validado: 80, determinado: 100,
  };
  return Math.round(
    puntaje[estado.operativo] * 0.40 +
    puntaje[estado.contable] * 0.30 +
    puntaje[estado.fiscal] * 0.30
  );
}
