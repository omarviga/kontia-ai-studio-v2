/**
 * KONTIA — Clasificación asistida y masiva de conceptos CFDI (Entregable 1B.3)
 * ---------------------------------------------------------------------------
 * Propone clasificación CONTABLE y FISCAL por separado, reutilizando el motor existente
 * `clasificarConcepto` (catálogo oficial, NUNCA prefijo ni palabras). No inventa confianza.
 * La aprobación humana es explícita: sin decisión, el concepto se EXCLUYE (no se auto-aprueba).
 */
import {
  clasificarConcepto,
  type EntradaCatalogo,
  type Naturaleza,
} from '../clasificacionFiscal';
import type { DecisionGastoActivo } from './gastoActivo';

export interface ConceptoParaClasificar {
  cfdiUuid: string;
  numero: number;
  claveProdServ: string;
  descripcion: string;
  /** RFC del proveedor (recibido) o del cliente (emitido); base de la memoria contable. */
  contraparteRfc?: string | null;
}

export interface ContextoClasificacion {
  /** Catálogo oficial del SAT (clave → entrada). */
  catalogo: ReadonlyMap<string, EntradaCatalogo>;
  /** Naturaleza revisada por clave (sat_clave_clasificacion). */
  clasificaciones: ReadonlyMap<string, Naturaleza>;
  /** Naturaleza confirmada por documento (`${uuid}:${numero}` → naturaleza). */
  naturalezaConfirmadaPorConcepto: ReadonlyMap<string, Naturaleza>;
  /** Historial contable: claveProdServ → cuenta (última cuenta usada). */
  cuentaPorClave: ReadonlyMap<string, string>;
  /** Regla fija del despacho: `RFC|clave` → cuenta. Manda sobre el historial. */
  reglaPorProveedorClave?: ReadonlyMap<string, string>;
  /** Historial por contraparte: `RFC|clave` → cuenta. Manda sobre el historial por clave. */
  cuentaPorProveedorClave?: ReadonlyMap<string, string>;
  /** Regla contable del concepto (`${uuid}:${numero}` → cuenta) según gasto vs activo. */
  reglaContablePorConcepto?: ReadonlyMap<string, string>;
  /** Cuenta confirmada por documento (`${uuid}:${numero}` → cuenta). */
  cuentaConfirmadaPorConcepto: ReadonlyMap<string, string>;
}

export interface PropuestaClasificacion {
  clave: string; // `${uuid}:${numero}`
  cfdiUuid: string;
  numero: number;
  /** ClaveProdServ del concepto (para guardar reglas desde la corrección). */
  claveProdServ: string;
  /** RFC de la contraparte, si se conoce: llave de la memoria contable. */
  contraparteRfc: string | null;
  // contable
  cuentaSugerida: string | null;
  contableOrigen: 'regla' | 'regla_contable' | 'historial' | 'confirmada' | 'sin_evidencia';
  // fiscal
  naturalezaSugerida: Naturaleza | null;
  fiscalOrigen: 'catalogo' | 'confirmada' | 'sin_evidencia';
  /** Similitud de descripciones del catálogo (métrica de priorización, NO confianza inventada). */
  certeza: number;
  /** true cuando falta evidencia suficiente (cuenta o naturaleza) y se requiere revisión humana. */
  requiereRevision: boolean;
  /**
   * Decisión gasto vs activo (Fase 2). Solo se calcula para CFDI recibidos; null en
   * emitidos o cuando no hay evidencia. Es un aviso para el contador, no una cuenta.
   */
  gastoActivo?: DecisionGastoActivo | null;
}

export function proponerClasificacion(
  concepto: ConceptoParaClasificar,
  contexto: ContextoClasificacion
): PropuestaClasificacion {
  const clave = `${concepto.cfdiUuid}:${concepto.numero}`;
  const contraparte = concepto.contraparteRfc?.trim().toUpperCase() || null;
  const llavePar = contraparte ? `${contraparte}|${concepto.claveProdServ}` : null;

  // CONTABLE: confirmada > regla fija > historial por contraparte > regla contable
  // (gasto vs activo por UsoCFDI/ClaveUnidad) > historial por clave.
  // La regla contable estructural va por encima del historial genérico por clave,
  // pero por debajo de la memoria de la propia contraparte: el caso típico es una
  // inversión (UsoCFDI I01–I08) que no debe caer en el gasto de otra compra igual.
  let cuentaSugerida: string | null = null;
  let contableOrigen: PropuestaClasificacion['contableOrigen'] = 'sin_evidencia';
  const cuentaConfirmada = contexto.cuentaConfirmadaPorConcepto.get(clave);
  if (cuentaConfirmada) {
    cuentaSugerida = cuentaConfirmada;
    contableOrigen = 'confirmada';
  } else {
    const regla = llavePar ? contexto.reglaPorProveedorClave?.get(llavePar) : undefined;
    const historialPar = llavePar ? contexto.cuentaPorProveedorClave?.get(llavePar) : undefined;
    const porReglaContable = contexto.reglaContablePorConcepto?.get(clave);
    if (regla) {
      cuentaSugerida = regla;
      contableOrigen = 'regla';
    } else if (historialPar) {
      cuentaSugerida = historialPar;
      contableOrigen = 'historial';
    } else if (porReglaContable) {
      cuentaSugerida = porReglaContable;
      contableOrigen = 'regla_contable';
    } else {
      const porClave = contexto.cuentaPorClave.get(concepto.claveProdServ);
      if (porClave) {
        cuentaSugerida = porClave;
        contableOrigen = 'historial';
      }
    }
  }

  // FISCAL: reutiliza clasificarConcepto (catálogo + clasificación revisada + confirmación humana).
  const confirmada = contexto.naturalezaConfirmadaPorConcepto.get(clave);
  const resultado = clasificarConcepto(
    { clave_prodserv: concepto.claveProdServ, descripcion: concepto.descripcion },
    new Map(contexto.catalogo),
    new Map(contexto.clasificaciones),
    confirmada
  );
  const naturalezaSugerida = resultado.naturaleza === 'indeterminado' ? null : resultado.naturaleza;
  const fiscalOrigen: PropuestaClasificacion['fiscalOrigen'] =
    confirmada ? 'confirmada'
    : resultado.origen_naturaleza === 'clave_clasificada' || resultado.origen_naturaleza === 'revision_documento' ? 'catalogo'
    : 'sin_evidencia';

  return {
    clave,
    cfdiUuid: concepto.cfdiUuid,
    numero: concepto.numero,
    claveProdServ: concepto.claveProdServ,
    contraparteRfc: contraparte,
    cuentaSugerida,
    contableOrigen,
    naturalezaSugerida,
    fiscalOrigen,
    certeza: resultado.similitud,
    requiereRevision: cuentaSugerida === null || naturalezaSugerida === null,
  };
}

// ---------------------------------------------------------------------------
// Decisiones (aprobación humana, sin auto-aprobación)
// ---------------------------------------------------------------------------
export type DecisionConcepto = 'aprobar' | 'rechazar' | 'excluir';

export interface ResultadoDecisiones {
  aprobadas: PropuestaClasificacion[];
  rechazadas: string[];
  excluidas: string[];
}

/** Aplica decisiones explícitas. Sin decisión → se EXCLUYE (nunca se aprueba por defecto). */
export function aplicarDecisiones(
  propuestas: PropuestaClasificacion[],
  decisiones: ReadonlyMap<string, DecisionConcepto>
): ResultadoDecisiones {
  const aprobadas: PropuestaClasificacion[] = [];
  const rechazadas: string[] = [];
  const excluidas: string[] = [];
  for (const p of propuestas) {
    const d = decisiones.get(p.clave) ?? 'excluir';
    if (d === 'aprobar') aprobadas.push(p);
    else if (d === 'rechazar') rechazadas.push(p.clave);
    else excluidas.push(p.clave);
  }
  return { aprobadas, rechazadas, excluidas };
}

// ---------------------------------------------------------------------------
// Cuenta elegida por propuesta (selector del panel de clasificación)
// ---------------------------------------------------------------------------
/**
 * Cuenta efectiva de una propuesta: la elegida por el usuario, o la sugerencia
 * si no hay elección. `elegida` es `undefined` cuando no hay elección (usa la
 * sugerencia); `null` cuando el usuario quitó explícitamente la cuenta.
 */
export function cuentaEfectivaPropuesta(
  elegida: string | null | undefined,
  cuentaSugerida: string | null,
): string | null {
  return elegida !== undefined ? elegida : cuentaSugerida;
}

/** Etiqueta de la cuenta de una propuesta: código + nombre, o 'sin sugerencia'. */
export function etiquetaCuentaPropuesta(
  cuenta: { code: string; name: string } | undefined,
  cuentaId: string | null,
): string {
  if (cuenta) return `${cuenta.code} · ${cuenta.name}`;
  if (cuentaId) return `cuenta ${cuentaId.slice(0, 8)}…`;
  return 'sin sugerencia';
}

/** true cuando aprobar no haría nada (sin cuenta y sin naturaleza que guardar). */
export function sinNadaQueAplicarPropuesta(
  cuentaId: string | null,
  naturalezaSugerida: Naturaleza | null,
): boolean {
  return !cuentaId && !naturalezaSugerida;
}
