/**
 * KONTIA — Exportación directa a PDF y Excel de recibos de nómina por periodo
 * ---------------------------------------------------------------------------
 * Carga los recibos de nómina reales persistidos para la empresa activa:
 *   1. CFDI tipo N proyectados en DFN (`fiscal_documents` + `document_complements`
 *      + `fiscal_document_parties` + `sat_metadata`).
 *   2. Como respaldo operativo, si aún no hay CFDI tipo N en DFN, lee las líneas
 *      de las dispersiones bancarias (`payroll_disbursements` / `payroll_disbursement_lines`).
 *
 * Agrupa los recibos por periodo (`YYYY-MM`) y genera:
 *   - Libro Excel (`.xlsx`, vía `xlsx-js-style`) con estilos de marca:
 *       · Hoja «Resumen por periodo»
 *       · Hoja «Detalle general»
 *       · Una hoja por periodo con totales
 *   - Documento PDF (`.pdf`, vía `pdfmake` en orientación horizontal) con
 *     cabecera de marca, tarjetas KPI y una sección paginada por periodo.
 */
import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from 'pdfmake/interfaces';
import type { WorkBook, WorkSheet } from 'xlsx-js-style';
import { diaSiguiente } from '@/kontia/lib/periodo';
import { getSupabase } from '@/kontia/lib/supabase';
import { renderPdf } from '@/kontia/services/pdfActa';
import {
  COLOR_XLSX,
  anchoColumnas,
  estiloDato,
  estiloEncabezado,
  estiloTotal,
  rellenoCebra,
} from '@/kontia/services/reportes/estiloXlsx';
import type { CanonicalDocument } from '@/kontia/services/nomina/modeloCanonico';
import {
  listarLineasDispersion,
  type DispersionListada,
} from '@/kontia/services/nominaService';

export type OrigenReciboNomina = 'cfdi_dfn' | 'dispersion';

export type FuenteIsrNomina = 'deduccion_002' | 'respaldo_taxes_withheld' | 'ninguno';

export type FuenteGravadoNomina =
  | 'cfdi_total_gravado'
  | 'suma_percepciones'
  | 'fallback_percepciones'
  | 'cero';

export interface DetalleDeduccionNomina {
  /** Clave c_TipoDeduccion del SAT (p. ej. 001 IMSS, 002 ISR, 009/010 INFONAVIT). */
  code: string;
  description: string;
  amount: number;
  category: 'ISR' | 'IMSS' | 'INFONAVIT' | 'OTRO';
}

export interface DetalleOtroPagoNomina {
  /** Clave c_TipoOtroPago del SAT (p. ej. 002 Subsidio para el empleo). */
  code: string;
  description: string;
  amount: number;
}

export interface ReciboNominaExportable {
  id: string;
  uuid: string;
  /** Periodo contable en formato AAAA-MM. */
  periodo: string;
  /** Fecha de pago (o emisión si no existe) en formato AAAA-MM-DD. */
  fechaPago: string;
  periodicidad: string;
  numEmpleado: string;
  nombre: string;
  rfc: string;
  departamento: string;
  puesto: string;
  percepciones: number;
  gravado: number;
  exento: number;
  deducciones: number;
  isrRetenido: number;
  imssObrero: number;
  infonavit: number;
  otrosPagos: number;
  neto: number;
  estatusSat: string;
  origen: OrigenReciboNomina;
  /** Suma de deducciones distintas de ISR, IMSS e INFONAVIT. */
  otrasDeducciones?: number | undefined;
  /** Subsidio para el empleo efectivamente entregado (OtroPago clave 002). */
  subsidioEmpleo?: number | undefined;
  /** Suma real de todas las partidas del nodo Deducciones del CFDI tipo N. */
  sumaDeduccionesDetalle?: number | undefined;
  /** Origen del monto de ISR retenido utilizado para conciliación. */
  fuenteIsr?: FuenteIsrNomina | undefined;
  /** Origen de la base gravada utilizada para cálculo contra Anexo 8 RMF. */
  fuenteGravado?: FuenteGravadoNomina | undefined;
  /** Clave SAT original de PeriodicidadPago (p. ej. 02, 03, 04, 05). */
  periodicidadClave?: string | undefined;
  /** Partidas individuales de deducciones del complemento Nómina 1.2. */
  deduccionesDetalle?: DetalleDeduccionNomina[] | undefined;
  /** Partidas individuales de otros pagos del complemento Nómina 1.2. */
  otrosPagosDetalle?: DetalleOtroPagoNomina[] | undefined;
}

export interface TotalesPeriodoNomina {
  recibos: number;
  percepciones: number;
  gravado: number;
  exento: number;
  deducciones: number;
  isrRetenido: number;
  imssObrero: number;
  infonavit: number;
  otrosPagos: number;
  neto: number;
}

export interface PeriodoNominaAgrupado {
  periodo: string;
  etiqueta: string;
  recibos: ReciboNominaExportable[];
  totales: TotalesPeriodoNomina;
}

export interface MetaExportacionNomina {
  empresaNombre?: string | null;
  empresaRfc?: string | null;
  periodoFiltro?: string | null;
  generadoEn?: string;
}

export interface ConteosRecibosNomina {
  total: number;
  vigentes: number;
  cancelados: number;
}

export interface CargaRecibosNominaResultado {
  recibos: ReciboNominaExportable[];
  origenPrincipal: OrigenReciboNomina | 'vacio';
  totalServidor?: number;
  truncado?: boolean;
  conteos?: ConteosRecibosNomina;
  advertencia?: string;
}

export const TAMANO_PAGINA_RECIBOS_NOMINA = 200;
export const MAX_FILAS_RECIBOS_NOMINA = 5000;

export function esReciboNominaCancelado(recibo: Pick<ReciboNominaExportable, 'estatusSat'>): boolean {
  const s = (recibo.estatusSat ?? '').trim().toUpperCase();
  return s.includes('CANCEL');
}

const MESES_ES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];

const PERIODICIDADES_SAT: Record<string, string> = {
  '01': 'Diario',
  '02': 'Semanal',
  '03': 'Catorcenal',
  '04': 'Quincenal',
  '05': 'Mensual',
  '06': 'Bimestral',
  '07': 'Unidad obra',
  '08': 'Comisión',
  '09': 'Precio alzado',
  '10': 'Decenal',
  '99': 'Otra periodicidad',
};

const TIPOS_DEDUCCION_SAT: Record<string, string> = {
  '001': 'Seguridad social (IMSS)',
  '002': 'ISR',
  '003': 'Aportaciones a retiro, cesantía y vejez',
  '004': 'Otros',
  '005': 'Aportaciones a Fondo de vivienda',
  '006': 'Descuento por incapacidad',
  '007': 'Pensión alimenticia',
  '008': 'Renta',
  '009': 'Préstamos INFONAVIT',
  '010': 'Pago por crédito de vivienda',
  '011': 'Pago de abonos INFONACOT',
  '012': 'Anticipo de salarios',
  '013': 'Pagos hechos con exceso al trabajador',
  '014': 'Errores',
  '015': 'Pérdidas',
  '016': 'Averías',
  '017': 'Adquisición de artículos de la empresa',
  '018': 'Cuotas cajas de ahorro / cooperativas',
  '019': 'Cuotas sindicales',
  '020': 'Ausencia (Ausentismo)',
  '021': 'Cuotas obrero patronales',
  '022': 'Impuestos Locales',
  '023': 'Aportaciones voluntarias',
  '071': 'Ajuste en Subsidio para el empleo',
  '107': 'Ajuste al Subsidio Causado',
};

export function etiquetaTipoDeduccionSat(codigo?: string | null): string {
  const limpio = String(codigo ?? '').trim();
  if (!limpio) return 'Sin clave';
  return TIPOS_DEDUCCION_SAT[limpio] ?? `Deducción ${limpio}`;
}

const COLOR_PDF = {
  azul: '#173b52',
  azulOscuro: '#0b2537',
  teal: '#137d75',
  tealSuave: '#d8eeea',
  tealClaro: '#a9d8d0',
  texto: '#14283c',
  mutado: '#51657a',
  borde: '#dde6ef',
  cebra: '#f8fafc',
  blanco: '#ffffff',
} as const;

type XlsxLib = typeof import('xlsx-js-style');
let xlsxCache: XlsxLib | null = null;
async function cargarXlsx(): Promise<XlsxLib> {
  xlsxCache ??= await import('xlsx-js-style');
  return xlsxCache;
}

const r2 = (n: number): number => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

const fmtMoneda = (n: number): string =>
  r2(n).toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const fmtFechaCorta = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || '—';
};

export function etiquetaPeriodoNomina(periodo: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(periodo);
  if (!m) return periodo || 'Sin periodo';
  const mesIdx = Number(m[2]) - 1;
  const nombreMes = MESES_ES[mesIdx];
  return nombreMes ? `${nombreMes} ${m[1]}` : periodo;
}

export function etiquetaPeriodicidad(codigo?: string | null): string {
  const limpio = String(codigo ?? '').trim();
  if (!limpio) return '—';
  return PERIODICIDADES_SAT[limpio] ?? limpio;
}

function periodoDesdeFecha(fechaIso: string | null | undefined): string {
  const limpio = String(fechaIso ?? '').trim();
  const m = /^(\d{4}-\d{2})/.exec(limpio);
  return m?.[1] ?? 'sin-periodo';
}

function fechaSoloDia(fechaIso: string | null | undefined): string {
  const limpio = String(fechaIso ?? '').trim();
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(limpio);
  return m?.[1] ?? '';
}

function esDocumentoCanonicoNomina(payload: unknown): payload is { nomina?: Partial<CanonicalDocument> | null } {
  return typeof payload === 'object' && payload !== null;
}

/**
 * Convierte una fila de `fiscal_documents` (con joins de DFN) en un recibo
 * exportable, extrayendo percepciones, ISR, IMSS, INFONAVIT y neto real.
 */
export function mapearDfnAReciboExportable(row: Record<string, unknown>): ReciboNominaExportable {
  const compRel = row['document_complements'] as
    | { payload?: unknown }
    | Array<{ payload?: unknown }>
    | null
    | undefined;
  const payload = Array.isArray(compRel) ? compRel[0]?.payload : compRel?.payload;
  const nominaRaw =
    esDocumentoCanonicoNomina(payload) && payload.nomina && typeof payload.nomina === 'object'
      ? (payload.nomina as Partial<CanonicalDocument>)
      : null;

  const partiesRel = row['fiscal_document_parties'] as
    | Array<{ role?: string; rfc?: string; business_name?: string }>
    | null
    | undefined;
  const receiverParty = Array.isArray(partiesRel)
    ? partiesRel.find((p) => String(p.role ?? '').toUpperCase() === 'RECEIVER')
    : undefined;

  const satRel = row['sat_metadata'] as
    | { sat_status?: string; cancelled?: boolean }
    | Array<{ sat_status?: string; cancelled?: boolean }>
    | null
    | undefined;
  const satRow = Array.isArray(satRel) ? satRel[0] : satRel;

  const deductions = Array.isArray(nominaRaw?.deductions) ? nominaRaw.deductions : [];
  const deduccionesDetalle: DetalleDeduccionNomina[] = [];
  let isrRetenido = 0;
  let imssObrero = 0;
  let infonavit = 0;
  let otrasDeducciones = 0;
  let sumaDeduccionesDetalle = 0;
  let tieneDeduccionIsr = false;

  for (const d of deductions) {
    const code = String(d?.code ?? '').trim();
    const rawDesc = String(d?.description ?? '').trim();
    const desc = rawDesc.toLowerCase();
    const amount = Number(d?.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    let category: DetalleDeduccionNomina['category'] = 'OTRO';
    if (code === '002' || (code !== '071' && code !== '107' && desc.includes('isr'))) {
      category = 'ISR';
      isrRetenido += amount;
      tieneDeduccionIsr = true;
    } else if (code === '001' || desc.includes('imss') || desc.includes('seguridad social')) {
      category = 'IMSS';
      imssObrero += amount;
    } else if (
      code === '005' ||
      code === '009' ||
      code === '010' ||
      desc.includes('infonavit') ||
      desc.includes('vivienda')
    ) {
      category = 'INFONAVIT';
      infonavit += amount;
    } else {
      otrasDeducciones += amount;
    }

    sumaDeduccionesDetalle += amount;
    deduccionesDetalle.push({
      code: code || '004',
      description: rawDesc || etiquetaTipoDeduccionSat(code),
      amount: r2(amount),
      category,
    });
  }

  let fuenteIsr: FuenteIsrNomina = tieneDeduccionIsr ? 'deduccion_002' : 'ninguno';

  // Si el complemento no trae desglose de deducciones, usamos taxes_withheld como respaldo de ISR.
  if (deductions.length === 0) {
    const withheld = Number(row['taxes_withheld'] ?? 0);
    if (Number.isFinite(withheld) && withheld > 0) {
      isrRetenido = withheld;
      fuenteIsr = 'respaldo_taxes_withheld';
    }
  }

  const otherPayments = Array.isArray(nominaRaw?.otherPayments) ? nominaRaw.otherPayments : [];
  const otrosPagosDetalle: DetalleOtroPagoNomina[] = [];
  let subsidioEmpleo = 0;
  for (const o of otherPayments) {
    const code = String(o?.code ?? '').trim();
    const rawDesc = String(o?.description ?? '').trim();
    const desc = rawDesc.toLowerCase();
    const amount = Number(o?.amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (code === '002' || desc.includes('subsidio')) {
      subsidioEmpleo += amount;
    }
    otrosPagosDetalle.push({
      code: code || '999',
      description: rawDesc || `Otro pago ${code || '999'}`,
      amount: r2(amount),
    });
  }

  const fechaPago =
    fechaSoloDia(nominaRaw?.document?.fechaPago) ||
    fechaSoloDia(nominaRaw?.document?.fechaEmision) ||
    fechaSoloDia(row['issue_date'] as string | null) ||
    '';

  const periodoPorFechaPago = periodoDesdeFecha(fechaPago);
  const periodo =
    nominaRaw?.document?.fechaPago && /^\d{4}-\d{2}$/.test(periodoPorFechaPago)
      ? periodoPorFechaPago
      : nominaRaw?.accounting?.fiscalYear && nominaRaw?.accounting?.month
        ? `${nominaRaw.accounting.fiscalYear}-${String(nominaRaw.accounting.month).padStart(2, '0')}`
        : periodoPorFechaPago;

  const earnings = Array.isArray(nominaRaw?.earnings) ? nominaRaw.earnings : [];
  const sumPercepcionesGravadas = earnings.reduce(
    (acc, e) => acc + (Number.isFinite(Number(e?.taxableAmount)) ? Number(e?.taxableAmount) : 0),
    0,
  );
  const sumPercepcionesExentas = earnings.reduce(
    (acc, e) => acc + (Number.isFinite(Number(e?.exemptAmount)) ? Number(e?.exemptAmount) : 0),
    0,
  );

  const percepciones = r2(
    Number(nominaRaw?.totals?.totalEarnings ?? row['subtotal'] ?? 0),
  );
  const gravadoTotalRaw = Number(nominaRaw?.totals?.taxableAmount ?? 0);
  const exentoTotalRaw = Number(nominaRaw?.totals?.exemptAmount ?? 0);

  let gravado = r2(gravadoTotalRaw);
  let exento = r2(exentoTotalRaw);
  let fuenteGravado: FuenteGravadoNomina = 'cero';

  if (gravado > 0) {
    fuenteGravado = 'cfdi_total_gravado';
  } else if (sumPercepcionesGravadas > 0) {
    gravado = r2(sumPercepcionesGravadas);
    fuenteGravado = 'suma_percepciones';
  } else if (percepciones > 0 && exento === 0 && sumPercepcionesExentas === 0) {
    fuenteGravado = 'fallback_percepciones';
  }

  if (exento === 0 && sumPercepcionesExentas > 0) {
    exento = r2(sumPercepcionesExentas);
  }

  const deducciones = r2(
    Number(nominaRaw?.totals?.totalDeductions ?? row['discount'] ?? row['taxes_withheld'] ?? 0),
  );
  const otrosPagos = r2(
    Number(
      nominaRaw?.totals?.totalOtherPayments ??
        otrosPagosDetalle.reduce((acc, o) => acc + o.amount, 0),
    ),
  );
  const neto = r2(Number(nominaRaw?.totals?.netAmount ?? row['total'] ?? 0));

  const estatusSat = satRow?.cancelled
    ? 'CANCELADO'
    : String(satRow?.sat_status ?? nominaRaw?.document?.estatusSAT ?? 'VIGENTE').toUpperCase();

  const periodicidadClave = String(nominaRaw?.accounting?.periodicity ?? '').trim();

  return {
    id: String(row['id'] ?? row['uuid_cfdi'] ?? ''),
    uuid: String(row['uuid_cfdi'] ?? nominaRaw?.document?.documentId ?? '').toUpperCase(),
    periodo,
    fechaPago,
    periodicidad: etiquetaPeriodicidad(periodicidadClave),
    periodicidadClave,
    numEmpleado: String(nominaRaw?.employee?.employeeNumber ?? ''),
    nombre: String(
      nominaRaw?.document?.nombreReceptor || receiverParty?.business_name || 'Sin nombre',
    ).trim(),
    rfc: String(
      nominaRaw?.employee?.rfc || nominaRaw?.document?.rfcReceptor || receiverParty?.rfc || '',
    )
      .trim()
      .toUpperCase(),
    departamento: String(nominaRaw?.employee?.department ?? '').trim(),
    puesto: String(nominaRaw?.employee?.position ?? '').trim(),
    percepciones,
    gravado,
    exento,
    deducciones,
    isrRetenido: r2(isrRetenido),
    imssObrero: r2(imssObrero),
    infonavit: r2(infonavit),
    otrasDeducciones: r2(otrasDeducciones),
    subsidioEmpleo: r2(subsidioEmpleo),
    sumaDeduccionesDetalle: r2(sumaDeduccionesDetalle),
    otrosPagos,
    neto,
    estatusSat,
    origen: 'cfdi_dfn',
    fuenteIsr,
    fuenteGravado,
    deduccionesDetalle,
    otrosPagosDetalle,
  };
}

/** Agrupa recibos por periodo (`YYYY-MM`), ordenando del periodo más reciente al más antiguo. */
export function agruparRecibosPorPeriodo(recibos: ReciboNominaExportable[]): PeriodoNominaAgrupado[] {
  const mapa = new Map<string, ReciboNominaExportable[]>();
  for (const r of recibos) {
    const key = r.periodo || 'sin-periodo';
    const lista = mapa.get(key) ?? [];
    lista.push(r);
    mapa.set(key, lista);
  }

  return [...mapa.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([periodo, lista]) => {
      const ordenados = [...lista].sort((a, b) => {
        const cmpFecha = b.fechaPago.localeCompare(a.fechaPago);
        if (cmpFecha !== 0) return cmpFecha;
        return a.nombre.localeCompare(b.nombre, 'es-MX');
      });

      const totales = ordenados.reduce<TotalesPeriodoNomina>(
        (acc, r) => ({
          recibos: acc.recibos + 1,
          percepciones: r2(acc.percepciones + r.percepciones),
          gravado: r2(acc.gravado + r.gravado),
          exento: r2(acc.exento + r.exento),
          deducciones: r2(acc.deducciones + r.deducciones),
          isrRetenido: r2(acc.isrRetenido + r.isrRetenido),
          imssObrero: r2(acc.imssObrero + r.imssObrero),
          infonavit: r2(acc.infonavit + r.infonavit),
          otrosPagos: r2(acc.otrosPagos + r.otrosPagos),
          neto: r2(acc.neto + r.neto),
        }),
        {
          recibos: 0,
          percepciones: 0,
          gravado: 0,
          exento: 0,
          deducciones: 0,
          isrRetenido: 0,
          imssObrero: 0,
          infonavit: 0,
          otrosPagos: 0,
          neto: 0,
        },
      );

      return {
        periodo,
        etiqueta: etiquetaPeriodoNomina(periodo),
        recibos: ordenados,
        totales,
      };
    });
}

type SupabaseNominaClient = ReturnType<typeof getSupabase>;

/**
 * Calcula los conteos exactos del servidor (total, vigentes, cancelados)
 * para los recibos CFDI tipo N acotados a organización, empresa y rango de fechas.
 */
export async function cargarConteosRecibosNomina(opts: {
  organizationId: string;
  legalEntityId: string;
  desde?: string;
  hasta?: string;
  supabase?: SupabaseNominaClient;
}): Promise<ConteosRecibosNomina | undefined> {
  const sb = opts.supabase ?? getSupabase();
  const baseQuery = (selectCols: string) => {
    let q = sb
      .from('fiscal_documents')
      .select(selectCols, { count: 'exact', head: true })
      .eq('tenant_id', opts.organizationId)
      .eq('legal_entity_id', opts.legalEntityId)
      .eq('cfdi_type', 'N')
      .neq('workflow_status', 'REJECTED');
    if (opts.desde) q = q.gte('issue_date', opts.desde);
    if (opts.hasta) q = q.lt('issue_date', diaSiguiente(opts.hasta));
    return q;
  };

  try {
    const [totalRes, canceladosRes] = await Promise.all([
      baseQuery('id'),
      baseQuery('id, sat_metadata!inner(cancelled)').eq('sat_metadata.cancelled', true),
    ]);
    if (totalRes.error) return undefined;
    const total = Number(totalRes.count ?? 0);
    if (canceladosRes.error) {
      return { total, vigentes: total, cancelados: 0 };
    }
    const cancelados = Math.min(total, Math.max(0, Number(canceladosRes.count ?? 0)));
    return {
      total,
      vigentes: Math.max(0, total - cancelados),
      cancelados,
    };
  } catch {
    return undefined;
  }
}

/**
 * Carga recibos de nómina reales para la empresa activa.
 * Prioriza CFDI tipo N proyectados en DFN y pagina en lotes de 200 desde el
 * servidor para no truncar el periodo filtrado. Usa dispersiones como respaldo.
 */
export async function cargarRecibosNominaPorPeriodo(params: {
  organizationId: string;
  legalEntityId: string;
  dispersiones?: DispersionListada[];
  /** Fecha inicial del periodo (AAAA-MM-DD, inclusiva). */
  desde?: string;
  /** Fecha final del periodo (AAAA-MM-DD, inclusiva). */
  hasta?: string;
  /** Cuando es true, recorre todas las páginas del rango desde servidor (default true). */
  cargarTodo?: boolean;
  /** Tope de seguridad al cargar el periodo completo (default 5000). */
  maxFilas?: number;
  supabase?: SupabaseNominaClient;
}): Promise<CargaRecibosNominaResultado> {
  const sb = params.supabase ?? getSupabase();
  const cargarTodo = params.cargarTodo ?? true;
  const maxFilas = params.maxFilas ?? MAX_FILAS_RECIBOS_NOMINA;
  const desde = params.desde?.trim() || undefined;
  const hasta = params.hasta?.trim() || undefined;
  const hastaExclusiva = hasta ? diaSiguiente(hasta) : undefined;
  let dfnAdvertencia: string | undefined;

  const conteosPromise = cargarConteosRecibosNomina({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    ...(desde ? { desde } : {}),
    ...(hasta ? { hasta } : {}),
    supabase: sb,
  });

  try {
    const filasAcumuladas: Array<Record<string, unknown>> = [];
    let offset = 0;
    let totalServidor: number | undefined;
    let truncado = false;

    const selectCols =
      'id, uuid_cfdi, document_type, cfdi_type, issue_date, subtotal, discount, taxes_withheld, total, workflow_status, ' +
      'fiscal_document_parties(role, rfc, business_name), ' +
      'document_complements(payload), ' +
      'sat_metadata(sat_status, cancelled)';

    while (true) {
      const limitePagina = Math.min(TAMANO_PAGINA_RECIBOS_NOMINA, maxFilas - filasAcumuladas.length);
      if (limitePagina <= 0) {
        truncado = true;
        break;
      }

      let query = sb
        .from('fiscal_documents')
        .select(selectCols, offset === 0 ? { count: 'exact' } : undefined)
        .eq('tenant_id', params.organizationId)
        .eq('legal_entity_id', params.legalEntityId)
        .eq('cfdi_type', 'N')
        .neq('workflow_status', 'REJECTED');

      if (desde) query = query.gte('issue_date', desde);
      if (hastaExclusiva) query = query.lt('issue_date', hastaExclusiva);

      const orden = query.order('issue_date', { ascending: false });
      const res =
        typeof orden.range === 'function'
          ? await orden.range(offset, offset + limitePagina - 1)
          : await orden;

      if (res.error) {
        dfnAdvertencia = `No se pudieron leer CFDI tipo N de DFN (${res.error.message}).`;
        break;
      }

      const lote = Array.isArray(res.data)
        ? (res.data as unknown as Array<Record<string, unknown>>)
        : [];
      if (offset === 0 && typeof res.count === 'number') {
        totalServidor = res.count;
      }

      filasAcumuladas.push(...lote);
      offset += lote.length;

      if (!cargarTodo || typeof orden.range !== 'function') break;
      if (lote.length < limitePagina) break;
      if (totalServidor !== undefined && offset >= totalServidor) break;
      if (filasAcumuladas.length >= maxFilas) {
        truncado = totalServidor === undefined || offset < totalServidor;
        break;
      }
    }

    const conteosServidor = await conteosPromise;

    if (!dfnAdvertencia && filasAcumuladas.length > 0) {
      const recibos = filasAcumuladas.map((row) => mapearDfnAReciboExportable(row));
      const canceladosLocal = recibos.filter(esReciboNominaCancelado).length;
      const totalFinal = conteosServidor?.total ?? totalServidor ?? recibos.length;
      const canceladosFinal = conteosServidor?.cancelados ?? canceladosLocal;
      const conteos: ConteosRecibosNomina = {
        total: totalFinal,
        vigentes: Math.max(0, totalFinal - canceladosFinal),
        cancelados: canceladosFinal,
      };
      return {
        recibos,
        origenPrincipal: 'cfdi_dfn',
        totalServidor: totalFinal,
        truncado,
        conteos,
        ...(truncado
          ? {
              advertencia: `Se cargaron los primeros ${recibos.length} de ${totalFinal} recibos del periodo; acota el rango de fechas para ver el resto.`,
            }
          : {}),
      };
    }

    // Si hay filtro de fechas activo y DFN respondió vacío sin error, no caemos a dispersiones de otros meses.
    if (!dfnAdvertencia && (desde || hasta)) {
      const dispersionesFiltradas = (params.dispersiones ?? []).filter((d) => {
        const f = fechaSoloDia(d.period_date);
        if (desde && f < desde) return false;
        if (hasta && f > hasta) return false;
        return true;
      });
      if (dispersionesFiltradas.length === 0) {
        return {
          recibos: [],
          origenPrincipal: 'cfdi_dfn',
          totalServidor: 0,
          truncado: false,
          conteos: { total: 0, vigentes: 0, cancelados: 0 },
        };
      }
    }
  } catch (err) {
    dfnAdvertencia = err instanceof Error ? err.message : 'Error consultando CFDI de nómina.';
  }

  // Respaldo operativo: líneas de dispersiones bancarias reales persistidas (respetando filtro de fechas).
  const dispersiones = (params.dispersiones ?? []).filter((d) => {
    const f = fechaSoloDia(d.period_date);
    if (desde && f < desde) return false;
    if (hasta && f > hasta) return false;
    return true;
  });
  if (dispersiones.length > 0) {
    const recibosDisp: ReciboNominaExportable[] = [];
    for (const d of dispersiones) {
      const lineas = await listarLineasDispersion(d.id);
      const fechaPago = fechaSoloDia(d.period_date);
      const periodo = periodoDesdeFecha(fechaPago);
      for (const l of lineas) {
        recibosDisp.push({
          id: `${d.id}-${l.sec}`,
          uuid: '',
          periodo,
          fechaPago,
          periodicidad: 'Dispersión',
          numEmpleado: String(l.sec),
          nombre: l.nombre || 'Sin nombre',
          rfc: (l.rfc || '').toUpperCase(),
          departamento: '',
          puesto: '',
          percepciones: r2(l.monto),
          gravado: 0,
          exento: 0,
          deducciones: 0,
          isrRetenido: 0,
          imssObrero: 0,
          infonavit: 0,
          otrosPagos: 0,
          neto: r2(l.monto),
          estatusSat: d.estado.toUpperCase(),
          origen: 'dispersion',
        });
      }
    }
    if (recibosDisp.length > 0) {
      return {
        recibos: recibosDisp,
        origenPrincipal: 'dispersion',
        totalServidor: recibosDisp.length,
        truncado: false,
        conteos: { total: recibosDisp.length, vigentes: recibosDisp.length, cancelados: 0 },
        advertencia: dfnAdvertencia
          ? `${dfnAdvertencia} Mostrando líneas de dispersiones importadas.`
          : 'No hay CFDI tipo N en DFN todavía; se muestran las líneas de dispersiones bancarias importadas.',
      };
    }
  }

  return {
    recibos: [],
    origenPrincipal: 'vacio',
    totalServidor: 0,
    truncado: false,
    conteos: { total: 0, vigentes: 0, cancelados: 0 },
    ...(dfnAdvertencia ? { advertencia: dfnAdvertencia } : {}),
  };
}

function sumarTotalesGlobales(grupos: PeriodoNominaAgrupado[]): TotalesPeriodoNomina {
  return grupos.reduce<TotalesPeriodoNomina>(
    (acc, g) => ({
      recibos: acc.recibos + g.totales.recibos,
      percepciones: r2(acc.percepciones + g.totales.percepciones),
      gravado: r2(acc.gravado + g.totales.gravado),
      exento: r2(acc.exento + g.totales.exento),
      deducciones: r2(acc.deducciones + g.totales.deducciones),
      isrRetenido: r2(acc.isrRetenido + g.totales.isrRetenido),
      imssObrero: r2(acc.imssObrero + g.totales.imssObrero),
      infonavit: r2(acc.infonavit + g.totales.infonavit),
      otrosPagos: r2(acc.otrosPagos + g.totales.otrosPagos),
      neto: r2(acc.neto + g.totales.neto),
    }),
    {
      recibos: 0,
      percepciones: 0,
      gravado: 0,
      exento: 0,
      deducciones: 0,
      isrRetenido: 0,
      imssObrero: 0,
      infonavit: 0,
      otrosPagos: 0,
      neto: 0,
    },
  );
}

function nombreHojaSeguro(texto: string, usados: Set<string>): string {
  const base = texto
    .replace(/[\\/?*[\]:]/g, '-')
    .trim()
    .slice(0, 31) || 'Periodo';
  if (!usados.has(base)) {
    usados.add(base);
    return base;
  }
  let idx = 2;
  while (idx < 100) {
    const sufijo = `_${idx}`;
    const candidato = base.slice(0, 31 - sufijo.length) + sufijo;
    if (!usados.has(candidato)) {
      usados.add(candidato);
      return candidato;
    }
    idx++;
  }
  return base;
}

function estilizarHojaTabla(
  XLSX: XlsxLib,
  filas: Array<Array<string | number>>,
  filaEncabezado: number,
  columnasNumericas: Set<number>,
  columnasEnteras: Set<number>,
  tieneTotalFinal: boolean,
): WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet(filas);
  const numCols = filas.reduce((m, f) => Math.max(m, f.length), 0);
  const ultimaFila = filas.length - 1;
  ws['!cols'] = anchoColumnas(filas).map((wch) => ({ wch }));

  if (filaEncabezado >= 0 && ultimaFila > filaEncabezado) {
    ws['!autofilter'] = {
      ref: XLSX.utils.encode_range({
        s: { r: filaEncabezado, c: 0 },
        e: { r: tieneTotalFinal ? ultimaFila - 1 : ultimaFila, c: Math.max(0, numCols - 1) },
      }),
    };
  }

  for (let r = 0; r <= ultimaFila; r++) {
    const esTitulo = r === 0 && filaEncabezado > 0;
    const esSubtitulo = r === 1 && filaEncabezado > 1;
    const esEncabezado = r === filaEncabezado;
    const esTotal = tieneTotalFinal && r === ultimaFila && r > filaEncabezado;
    const esDato = r > filaEncabezado && !esTotal;

    for (let c = 0; c < numCols; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;
      const alinear: 'left' | 'right' = columnasNumericas.has(c) ? 'right' : 'left';

      if (esTitulo && c === 0) {
        cell.s = {
          font: { bold: true, sz: 13, name: 'Calibri', color: { rgb: COLOR_XLSX.azulTexto } },
          alignment: { horizontal: 'left', vertical: 'center' },
        };
      } else if (esSubtitulo && c === 0) {
        cell.s = {
          font: { sz: 10, name: 'Calibri', color: { rgb: COLOR_XLSX.mutado } },
          alignment: { horizontal: 'left', vertical: 'center' },
        };
      } else if (esEncabezado) {
        cell.s = estiloEncabezado(alinear);
      } else if (esTotal) {
        cell.s = estiloTotal(alinear);
      } else if (esDato) {
        cell.s = estiloDato(alinear, rellenoCebra(r - filaEncabezado));
      }

      if ((esDato || esTotal) && columnasNumericas.has(c) && typeof cell.v === 'number' && cell.s) {
        cell.s.numFmt = columnasEnteras.has(c) ? '#,##0' : '#,##0.00';
      }
    }
  }

  return ws;
}

/**
 * Construye el libro Excel multi-hoja estilizado de recibos agrupados por periodo.
 */
export async function construirWorkbookNominaPeriodos(
  grupos: PeriodoNominaAgrupado[],
  meta: MetaExportacionNomina = {},
): Promise<WorkBook> {
  if (grupos.length === 0) {
    throw new Error('No hay recibos de nómina para exportar.');
  }

  const XLSX = await cargarXlsx();
  const wb = XLSX.utils.book_new();
  const usados = new Set<string>();
  const global = sumarTotalesGlobales(grupos);
  const fechaGen = (meta.generadoEn ?? new Date().toISOString()).replace('T', ' ').slice(0, 16);
  const subtitulo = [
    meta.empresaNombre || 'Entidad fiscal activa',
    meta.empresaRfc ? `RFC ${meta.empresaRfc}` : null,
    meta.periodoFiltro ? `Periodo: ${etiquetaPeriodoNomina(meta.periodoFiltro)}` : 'Todos los periodos',
    `Generado ${fechaGen}`,
  ]
    .filter(Boolean)
    .join(' · ');

  // Hoja 1: Resumen por periodo
  const filasResumen: Array<Array<string | number>> = [
    ['KONTIA — Resumen de recibos de nómina por periodo'],
    [subtitulo],
    [],
    [
      'Periodo',
      'Clave',
      'Recibos',
      'Percepciones',
      'Gravado',
      'Exento',
      'Deducciones',
      'ISR retenido',
      'IMSS obrero',
      'INFONAVIT',
      'Otros pagos',
      'Neto a pagar',
    ],
    ...grupos.map((g) => [
      g.etiqueta,
      g.periodo,
      g.totales.recibos,
      g.totales.percepciones,
      g.totales.gravado,
      g.totales.exento,
      g.totales.deducciones,
      g.totales.isrRetenido,
      g.totales.imssObrero,
      g.totales.infonavit,
      g.totales.otrosPagos,
      g.totales.neto,
    ]),
    [
      'TOTAL GENERAL',
      `${grupos.length} periodo(s)`,
      global.recibos,
      global.percepciones,
      global.gravado,
      global.exento,
      global.deducciones,
      global.isrRetenido,
      global.imssObrero,
      global.infonavit,
      global.otrosPagos,
      global.neto,
    ],
  ];
  const wsResumen = estilizarHojaTabla(
    XLSX,
    filasResumen,
    3,
    new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    new Set([2]),
    true,
  );
  XLSX.utils.book_append_sheet(wb, wsResumen, nombreHojaSeguro('Resumen por periodo', usados));

  // Hoja 2: Detalle general
  const encabezadosDetalle = [
    'Periodo',
    'Fecha de pago',
    'UUID',
    'Núm. emp.',
    'Trabajador',
    'RFC',
    'Departamento',
    'Periodicidad',
    'Percepciones',
    'Gravado',
    'Exento',
    'Deducciones',
    'ISR retenido',
    'IMSS obrero',
    'INFONAVIT',
    'Otros pagos',
    'Neto a pagar',
    'Estatus',
    'Origen',
  ];
  const aFilaRecibo = (r: ReciboNominaExportable): Array<string | number> => [
    r.periodo,
    fmtFechaCorta(r.fechaPago),
    r.uuid || '—',
    r.numEmpleado || '—',
    r.nombre,
    r.rfc || '—',
    r.departamento || '—',
    r.periodicidad,
    r.percepciones,
    r.gravado,
    r.exento,
    r.deducciones,
    r.isrRetenido,
    r.imssObrero,
    r.infonavit,
    r.otrosPagos,
    r.neto,
    r.estatusSat,
    r.origen === 'cfdi_dfn' ? 'CFDI Nómina 1.2' : 'Dispersión bancaria',
  ];

  const todosRecibos = grupos.flatMap((g) => g.recibos);
  const filasDetalle: Array<Array<string | number>> = [
    ['KONTIA — Detalle general de recibos de nómina'],
    [subtitulo],
    [],
    encabezadosDetalle,
    ...todosRecibos.map(aFilaRecibo),
    [
      'TOTAL GENERAL',
      '',
      '',
      `${global.recibos} recibo(s)`,
      '',
      '',
      '',
      '',
      global.percepciones,
      global.gravado,
      global.exento,
      global.deducciones,
      global.isrRetenido,
      global.imssObrero,
      global.infonavit,
      global.otrosPagos,
      global.neto,
      '',
      '',
    ],
  ];
  const colsMonedaDetalle = new Set([8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const wsDetalle = estilizarHojaTabla(XLSX, filasDetalle, 3, colsMonedaDetalle, new Set(), true);
  XLSX.utils.book_append_sheet(wb, wsDetalle, nombreHojaSeguro('Detalle general', usados));

  // Hojas 3..N: una hoja por periodo
  for (const g of grupos) {
    const filasPeriodo: Array<Array<string | number>> = [
      [`KONTIA — Recibos de nómina · ${g.etiqueta} (${g.periodo})`],
      [subtitulo],
      [],
      encabezadosDetalle,
      ...g.recibos.map(aFilaRecibo),
      [
        `TOTAL ${g.periodo}`,
        '',
        '',
        `${g.totales.recibos} recibo(s)`,
        '',
        '',
        '',
        '',
        g.totales.percepciones,
        g.totales.gravado,
        g.totales.exento,
        g.totales.deducciones,
        g.totales.isrRetenido,
        g.totales.imssObrero,
        g.totales.infonavit,
        g.totales.otrosPagos,
        g.totales.neto,
        '',
        '',
      ],
    ];
    const wsPeriodo = estilizarHojaTabla(XLSX, filasPeriodo, 3, colsMonedaDetalle, new Set(), true);
    XLSX.utils.book_append_sheet(wb, wsPeriodo, nombreHojaSeguro(`Nom_${g.periodo}`, usados));
  }

  return wb;
}

export async function exportarNominaPeriodosXlsx(
  grupos: PeriodoNominaAgrupado[],
  meta: MetaExportacionNomina = {},
): Promise<ArrayBuffer> {
  const XLSX = await cargarXlsx();
  const wb = await construirWorkbookNominaPeriodos(grupos, meta);
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

function nombreArchivoBase(meta: MetaExportacionNomina): string {
  const rfc = (meta.empresaRfc || 'empresa').replace(/[^a-zA-Z0-9_-]/g, '');
  const periodo = (meta.periodoFiltro || 'todos-periodos').replace(/[^a-zA-Z0-9_-]/g, '');
  return `recibos-nomina-${rfc}-${periodo}`;
}

export async function descargarNominaPeriodosXlsx(
  grupos: PeriodoNominaAgrupado[],
  meta: MetaExportacionNomina = {},
): Promise<string> {
  const buffer = await exportarNominaPeriodosXlsx(grupos, meta);
  const nombre = `${nombreArchivoBase(meta)}.xlsx`;
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return nombre;
}

/**
 * Construye la definición declarativa `pdfmake` (horizontal) para exportar los
 * recibos de nómina agrupados por periodo.
 */
export function construirDefinicionPdfNominaPeriodos(
  grupos: PeriodoNominaAgrupado[],
  meta: MetaExportacionNomina = {},
): TDocumentDefinitions {
  if (grupos.length === 0) {
    throw new Error('No hay recibos de nómina para exportar a PDF.');
  }

  const global = sumarTotalesGlobales(grupos);
  const fechaGen = (meta.generadoEn ?? new Date().toISOString()).replace('T', ' ').slice(0, 16);
  const subtitulo = [
    meta.empresaNombre || 'Entidad fiscal activa',
    meta.empresaRfc ? `RFC ${meta.empresaRfc}` : null,
    meta.periodoFiltro ? `Periodo: ${etiquetaPeriodoNomina(meta.periodoFiltro)}` : 'Todos los periodos',
    `Generado ${fechaGen}`,
  ]
    .filter(Boolean)
    .join(' · ');

  const tarjetaKpi = (titulo: string, valor: string, detalle: string, acento?: string): Content => ({
    stack: [
      { text: titulo.toUpperCase(), fontSize: 7, bold: true, color: COLOR_PDF.mutado },
      { text: valor, fontSize: 13, bold: true, color: acento ?? COLOR_PDF.azulOscuro, margin: [0, 2, 0, 1] },
      { text: detalle, fontSize: 6.5, color: COLOR_PDF.mutado },
    ],
    fillColor: COLOR_PDF.cebra,
    margin: [5, 5, 5, 5],
  });

  const tablaLayout: CustomTableLayout = {
    hLineWidth: (i, node) => (i === 0 || i === 1 || i === node.table.body.length ? 0.8 : 0.4),
    vLineWidth: () => 0,
    hLineColor: (i, node) =>
      i === 0 || i === 1 || i === node.table.body.length ? COLOR_PDF.azul : COLOR_PDF.borde,
    fillColor: (rowIndex, node) => {
      if (rowIndex === 0) return COLOR_PDF.azul;
      if (rowIndex === node.table.body.length - 1) return COLOR_PDF.tealSuave;
      return rowIndex % 2 === 0 ? COLOR_PDF.cebra : null;
    },
    paddingLeft: () => 5,
    paddingRight: () => 5,
    paddingTop: () => 4,
    paddingBottom: () => 4,
  };

  const seccionesPeriodo: Content[] = [];
  grupos.forEach((g, idx) => {
    const encabezados: Content[] = [
      { text: 'Fecha pago', fontSize: 7, bold: true, color: COLOR_PDF.blanco },
      { text: 'Trabajador / RFC', fontSize: 7, bold: true, color: COLOR_PDF.blanco },
      { text: 'UUID / Emp.', fontSize: 7, bold: true, color: COLOR_PDF.blanco },
      { text: 'Periodicidad', fontSize: 7, bold: true, color: COLOR_PDF.blanco },
      { text: 'Percepciones', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
      { text: 'ISR ret.', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
      { text: 'IMSS obr.', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
      { text: 'Deducciones', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
      { text: 'Otros pagos', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
      { text: 'Neto a pagar', fontSize: 7, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    ];

    const filasDatos: Content[][] = g.recibos.map((r) => [
      { text: fmtFechaCorta(r.fechaPago), fontSize: 7, color: COLOR_PDF.texto },
      {
        stack: [
          { text: r.nombre, fontSize: 7, bold: true, color: COLOR_PDF.texto },
          { text: r.rfc || '—', fontSize: 6.2, color: COLOR_PDF.mutado },
        ],
      },
      {
        stack: [
          { text: r.uuid ? r.uuid.slice(0, 18) : 'Sin UUID', fontSize: 6.3, color: COLOR_PDF.texto },
          { text: r.numEmpleado ? `Emp. ${r.numEmpleado}` : r.origen === 'cfdi_dfn' ? 'CFDI 1.2' : 'Dispersión', fontSize: 6, color: COLOR_PDF.mutado },
        ],
      },
      { text: r.periodicidad, fontSize: 6.8, color: COLOR_PDF.texto },
      { text: fmtMoneda(r.percepciones), fontSize: 7, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(r.isrRetenido), fontSize: 7, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(r.imssObrero), fontSize: 7, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(r.deducciones), fontSize: 7, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(r.otrosPagos), fontSize: 7, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(r.neto), fontSize: 7, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
    ]);

    const filaTotal: TableCell[] = [
      { text: `TOTAL ${g.periodo}`, colSpan: 4, fontSize: 7.5, bold: true, color: COLOR_PDF.azulOscuro },
      { text: '' },
      { text: '' },
      { text: '' },
      { text: fmtMoneda(g.totales.percepciones), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
      { text: fmtMoneda(g.totales.isrRetenido), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
      { text: fmtMoneda(g.totales.imssObrero), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
      { text: fmtMoneda(g.totales.deducciones), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
      { text: fmtMoneda(g.totales.otrosPagos), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
      { text: fmtMoneda(g.totales.neto), fontSize: 7.5, bold: true, alignment: 'right', color: COLOR_PDF.teal },
    ];

    seccionesPeriodo.push({
      margin: [0, idx === 0 ? 10 : 14, 0, 0],
      stack: [
        {
          columns: [
            {
              text: `${g.etiqueta} (${g.periodo})`,
              fontSize: 10.5,
              bold: true,
              color: COLOR_PDF.azulOscuro,
            },
            {
              text: `${g.totales.recibos} recibo(s) · Neto ${fmtMoneda(g.totales.neto)}`,
              fontSize: 8,
              bold: true,
              color: COLOR_PDF.teal,
              alignment: 'right',
            },
          ],
          margin: [0, 0, 0, 4],
        },
        {
          table: {
            headerRows: 1,
            dontBreakRows: true,
            widths: [50, '*', 78, 52, 60, 56, 56, 60, 54, 62],
            body: [encabezados, ...filasDatos, filaTotal],
          },
          layout: tablaLayout,
        },
      ],
    });
  });

  return {
    pageSize: 'LETTER',
    pageOrientation: 'landscape',
    pageMargins: [28, 28, 28, 34],
    defaultStyle: { font: 'Roboto', fontSize: 8, color: COLOR_PDF.texto },
    info: {
      title: `Recibos de nómina por periodo · ${meta.empresaRfc || 'KONTIA'}`,
      author: 'KONTIA',
      subject: 'Reporte de recibos de nómina agrupados por periodo',
    },
    content: [
      {
        table: {
          widths: ['*', 'auto'],
          body: [
            [
              {
                stack: [
                  { text: 'KONTIA · NÓMINA', fontSize: 7.5, bold: true, color: COLOR_PDF.tealClaro },
                  {
                    text: 'Recibos de Nómina por Periodo',
                    fontSize: 16,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  { text: subtitulo, fontSize: 7.5, color: '#dce6ef' },
                ],
                margin: [10, 8, 10, 8],
              },
              {
                stack: [
                  { text: 'NETO TOTAL', fontSize: 7, bold: true, color: COLOR_PDF.tealClaro, alignment: 'right' },
                  {
                    text: fmtMoneda(global.neto),
                    fontSize: 15,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    alignment: 'right',
                    margin: [0, 2, 0, 0],
                  },
                  {
                    text: `${global.recibos} recibo(s) · ${grupos.length} periodo(s)`,
                    fontSize: 7,
                    color: '#dce6ef',
                    alignment: 'right',
                  },
                ],
                margin: [10, 8, 10, 8],
              },
            ],
          ],
        },
        layout: 'noBorders',
        fillColor: COLOR_PDF.azul,
      },
      {
        margin: [0, 8, 0, 2],
        columns: [
          tarjetaKpi('Periodos', String(grupos.length), meta.periodoFiltro ? 'Filtro aplicado' : 'Todos los periodos'),
          tarjetaKpi('Recibos', String(global.recibos), 'Incluidos en el reporte'),
          tarjetaKpi('Percepciones', fmtMoneda(global.percepciones), `Gravado ${fmtMoneda(global.gravado)}`),
          tarjetaKpi('ISR Retenido', fmtMoneda(global.isrRetenido), `IMSS ${fmtMoneda(global.imssObrero)}`),
          tarjetaKpi('Deducciones', fmtMoneda(global.deducciones), `Otros pagos ${fmtMoneda(global.otrosPagos)}`),
          tarjetaKpi('Neto a pagar', fmtMoneda(global.neto), 'Importe dispersado / pagado', COLOR_PDF.teal),
        ],
        columnGap: 6,
      },
      ...seccionesPeriodo,
      {
        text: 'Documento informativo generado por KONTIA a partir de los comprobantes CFDI de Nómina 1.2 (DFN) o dispersiones bancarias registradas en la empresa activa.',
        fontSize: 6.5,
        color: COLOR_PDF.mutado,
        margin: [0, 14, 0, 0],
      },
    ],
    footer: (currentPage: number, pageCount: number) => ({
      margin: [28, 6, 28, 0],
      columns: [
        { text: `KONTIA · Nómina · ${meta.empresaRfc || 'Entidad activa'}`, fontSize: 6.5, color: COLOR_PDF.mutado },
        { text: `Página ${currentPage} de ${pageCount}`, fontSize: 6.5, color: COLOR_PDF.mutado, alignment: 'right' },
      ],
    }),
  };
}

export async function descargarNominaPeriodosPdf(
  grupos: PeriodoNominaAgrupado[],
  meta: MetaExportacionNomina = {},
): Promise<string> {
  const doc = construirDefinicionPdfNominaPeriodos(grupos, meta);
  const blob = await renderPdf(doc);
  const nombre = `${nombreArchivoBase(meta)}.pdf`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return nombre;
}
