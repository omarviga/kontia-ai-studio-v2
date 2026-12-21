// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Reglas de deducibilidad de viáticos (LISR art. 28 fr. V, montos 2026)
 * ---------------------------------------------------------------------------
 * Límites diarios por beneficiario y concepto. El exceso sobre el límite NO es
 * deducible y debe ir a la cuenta de «Gastos no deducibles (sin requisitos
 * fiscales)» como partida separada (decisión del contador). El límite se aplica
 * por DÍA y BENEFICIARIO, sin promediar días entre sí.
 */
export type TipoViatico = 'alimentacion' | 'hospedaje' | 'renta_auto' | 'transporte';

export interface LimitesViatico {
  /** null = sin tope diario. */
  nacional: number | null;
  extranjero: number | null;
}

export const LIMITES_VIATICOS_2026: Record<TipoViatico, LimitesViatico> = {
  alimentacion: { nacional: 750, extranjero: 1500 },
  hospedaje: { nacional: null, extranjero: 3850 },
  renta_auto: { nacional: 850, extranjero: 850 },
  transporte: { nacional: null, extranjero: null },
};

export const KILOMETRAJE_TARIFA = 0.93;
export const KILOMETRAJE_TOPE_KM_ANUAL = 25000;
export const DISTANCIA_MINIMA_KM = 50;

const redondear2 = (n: number) => Math.round(n * 100) / 100;

export interface GastoViatico {
  fecha: string; // YYYY-MM-DD
  beneficiario: string;
  tipo: TipoViatico;
  importe: number; // MXN
  esExtranjero: boolean;
}

export interface ResultadoViatico {
  fecha: string;
  beneficiario: string;
  tipo: TipoViatico;
  importe: number;
  deducible: number;
  /** 0 si no excede; el exceso va a «Gastos no deducibles». */
  exceso: number;
  /** null = sin tope diario. */
  limiteAplicado: number | null;
}

export function limiteDiario(tipo: TipoViatico, esExtranjero: boolean): number | null {
  const l = LIMITES_VIATICOS_2026[tipo];
  return esExtranjero ? l.extranjero : l.nacional;
}

/**
 * Mapeo clave_prodserv (catálogo SAT c_ClaveProdServ) → tipo de viático.
 * Prefijos jerárquicos del catálogo. El de hospedaje se valida con el dato real
 * (el CFDI de hotel trae clave 90111801). Los demás siguen la misma estructura.
 */
const CLAVE_PRODSERV_A_TIPO: Array<{ prefijo: string; tipo: TipoViatico }> = [
  { prefijo: '901118', tipo: 'hospedaje' }, // Hoteles, moteles y similares
  { prefijo: '901015', tipo: 'alimentacion' }, // Restaurantes y servicios de alimentos
  { prefijo: '901116', tipo: 'alimentacion' }, // Otros servicios de alimentos
  { prefijo: '781118', tipo: 'renta_auto' }, // Renta de vehículos
  { prefijo: '781015', tipo: 'transporte' }, // Transporte de pasajeros
  { prefijo: '781117', tipo: 'transporte' }, // Otros servicios de transporte
];

export function tipoViaticoDeClave(clave: string | null | undefined): TipoViatico | null {
  const c = String(clave ?? '').trim();
  if (!c) return null;
  const match = CLAVE_PRODSERV_A_TIPO.find((m) => c.startsWith(m.prefijo));
  return match?.tipo ?? null;
}

/**
 * Aplica el límite DIARIO por beneficiario y tipo. Agrupa los gastos del mismo
 * día/beneficiario/tipo y reparte el límite en orden; lo que rebase es exceso.
 */
/**
 * Rama B — evaluación integrada de un gasto de viático del flujo de gastos.
 * `esExtranjero: null | undefined | 'pendiente'` significa «pendiente de
 * asignar» (p. ej. gasto procesado desde el buzón sin ese campo): con el país
 * incierto NO se aplica límite y la partida queda en revisión (spec del arco).
 */
export type EsExtranjeroViatico = boolean | 'pendiente' | null | undefined;

export interface GastoViaticoIntegrado {
  /** Id del gasto, si viene del flujo de gastos; se devuelve tal cual. */
  id?: string | null;
  fecha: string; // YYYY-MM-DD
  colaboradorNombre: string | null;
  /** Clave c_ClaveProdServ del concepto; de ella se deriva el tipo (Rama A). */
  claveProdServ?: string | null;
  /** Tipo ya clasificado por el llamador; tiene prioridad sobre la clave. */
  tipo?: TipoViatico | null;
  importe: number; // MXN
  esExtranjero: EsExtranjeroViatico;
}

export interface EvaluacionViaticoIntegrada {
  id: string | null;
  fecha: string;
  beneficiario: string;
  tipo: TipoViatico | null;
  importe: number;
  /** Solo es firme cuando `revision` es false; en revisión queda en 0. */
  deducible: number;
  exceso: number;
  limiteAplicado: number | null;
  /** true = el contador debe revisar; nunca bloquea el flujo (decisión Omar). */
  revision: boolean;
  motivosRevision: string[];
}

const fechaValida = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f) && Number.isFinite(Date.parse(`${f}T00:00:00Z`));

/**
 * Conecta Rama A + límite diario al flujo de gastos: clasifica el tipo por
 * clave_prodserv, agrupa por día/beneficiario/tipo con `evaluarViaticosDiario`
 * y marca `revision` cuando falta beneficiario, tipo, fecha válida o el campo
 * nacional/extranjero. En revisión no se inventa un límite: deducible y exceso
 * quedan en 0 hasta que el contador resuelva el dato faltante. El resultado
 * conserva el orden de entrada.
 */
export function evaluarViaticosIntegrado(gastos: GastoViaticoIntegrado[]): EvaluacionViaticoIntegrada[] {
  const base: EvaluacionViaticoIntegrada[] = gastos.map((g) => ({
    id: g.id ?? null,
    fecha: g.fecha,
    beneficiario: String(g.colaboradorNombre ?? '').trim(),
    tipo: g.tipo ?? tipoViaticoDeClave(g.claveProdServ),
    importe: redondear2(Math.max(0, g.importe)),
    deducible: 0,
    exceso: 0,
    limiteAplicado: null,
    revision: false,
    motivosRevision: [],
  }));

  const evaluables: GastoViatico[] = [];
  const indiceEvaluable: number[] = [];
  base.forEach((r, i) => {
    const g = gastos[i];
    if (!fechaValida(r.fecha)) r.motivosRevision.push('fecha del gasto inválida o faltante');
    if (!r.beneficiario) r.motivosRevision.push('falta el beneficiario (colaborador_nombre)');
    if (!r.tipo) r.motivosRevision.push('tipo de viático no identificado: clave_prodserv sin mapeo');
    if (g.esExtranjero === null || g.esExtranjero === undefined || g.esExtranjero === 'pendiente') {
      r.motivosRevision.push('nacional/extranjero pendiente de asignar: no se aplica límite con un país incierto');
    }
    r.revision = r.motivosRevision.length > 0;
    if (!r.revision) {
      evaluables.push({
        fecha: r.fecha,
        beneficiario: r.beneficiario,
        tipo: r.tipo as TipoViatico,
        importe: r.importe,
        esExtranjero: g.esExtranjero as boolean,
      });
      indiceEvaluable.push(i);
    }
  });

  evaluarViaticosDiario(evaluables).forEach((res, j) => {
    const destino = base[indiceEvaluable[j]];
    destino.deducible = res.deducible;
    destino.exceso = res.exceso;
    destino.limiteAplicado = res.limiteAplicado;
  });
  return base;
}

export function evaluarViaticosDiario(gastos: GastoViatico[]): ResultadoViatico[] {
  // El límite se reparte por grupo, pero el resultado conserva el orden de entrada.
  const resultados: ResultadoViatico[] = new Array(gastos.length);
  const gruposIdx = new Map<string, number[]>();
  gastos.forEach((g, i) => {
    const clave = `${g.fecha}|${g.beneficiario}|${g.tipo}|${g.esExtranjero ? 'ext' : 'nac'}`;
    const arr = gruposIdx.get(clave) ?? [];
    arr.push(i);
    gruposIdx.set(clave, arr);
  });
  for (const indices of gruposIdx.values()) {
    const primero = gastos[indices[0]];
    const limite = limiteDiario(primero.tipo, primero.esExtranjero);
    let restante = limite === null ? Number.POSITIVE_INFINITY : limite;
    for (const i of indices) {
      const g = gastos[i];
      const importe = redondear2(g.importe);
      const deducible = redondear2(Math.min(importe, restante));
      const exceso = redondear2(Math.max(0, importe - deducible));
      if (restante !== Number.POSITIVE_INFINITY) restante = redondear2(restante - deducible);
      resultados[i] = {
        fecha: g.fecha,
        beneficiario: g.beneficiario,
        tipo: g.tipo,
        importe,
        deducible,
        exceso,
        limiteAplicado: limite,
      };
    }
  }
  return resultados;
}
