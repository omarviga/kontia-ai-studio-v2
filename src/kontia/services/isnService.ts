// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — ISN estatal (impuesto sobre nóminas)
 * ---------------------------------------------------------------------------
 * Cálculo, provisión y pago del ISN sin presentar ante la autoridad estatal:
 *
 *   base = remuneraciones gravadas del mes
 *   ISN  = base × tasa estatal
 *
 * Sólo Guanajuato está confirmado (3 %, día 22 del mes siguiente, Ley de Hacienda
 * para el Estado de Guanajuato, art. 10). Para cualquier otro estado el cálculo
 * se RECHAZA con el TODO del catálogo: KONTIA no inventa tasas estatales.
 *
 * Contabilidad (siempre propuestas `draft`; la aprobación es humana):
 *   Provisión: Debe Gasto ISN / Haber ISN por pagar
 *   Pago:      Debe ISN por pagar / Haber Bancos
 * El acuse/comprobante del pago se adjunta en el expediente de la obligación
 * (`obligacionEvidenciaService`, tipos `acuse` / `comprobante_pago`).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  catalogoIsn,
  fechaVencimientoMensual,
  type IsnEstado,
} from '@/kontia/services/calendarioFiscalService';
import { obtenerCuentasPorDefecto } from '@/kontia/services/contabilidad/cuentaPorDefectoService';

const redondear2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => redondear2(n).toFixed(2);

export interface CalculoIsn {
  estado: string;
  fundamento: string;
  tasa: number;
  /** Tasa en porcentaje (`3` = 3 %). */
  tasaPorcentaje: number;
  baseRemuneraciones: number;
  isn: number;
  anio: number;
  mes: number;
  periodo: string;
  diaVencimiento: number;
  dueDate: string;
}

/**
 * Cálculo puro del ISN del período. Lanza si el estado no está confirmado en el
 * catálogo (tasa TODO) o si la base no es un importe válido.
 */
export function calcularIsn(entrada: {
  baseRemuneraciones: number;
  estado?: string | null;
  anio: number;
  mes: number;
}): CalculoIsn {
  const ficha: IsnEstado = catalogoIsn(entrada.estado);
  if (!ficha.confirmado || ficha.tasa === null) {
    throw new Error(`ISN de ${ficha.estado}: ${ficha.nota}`);
  }
  const base = Number(entrada.baseRemuneraciones);
  if (!Number.isFinite(base) || base < 0) {
    throw new Error('La base de remuneraciones gravadas debe ser un importe mayor o igual a cero.');
  }
  if (entrada.mes < 1 || entrada.mes > 12) throw new Error(`Mes inválido: ${entrada.mes}.`);
  const isn = redondear2(base * ficha.tasa);
  return {
    estado: ficha.estado,
    fundamento: ficha.fundamento,
    tasa: ficha.tasa,
    tasaPorcentaje: redondear2(ficha.tasa * 100),
    baseRemuneraciones: redondear2(base),
    isn,
    anio: entrada.anio,
    mes: entrada.mes,
    periodo: `${entrada.anio}-${String(entrada.mes).padStart(2, '0')}`,
    diaVencimiento: ficha.diaVencimiento,
    dueDate: fechaVencimientoMensual({
      anio: entrada.anio,
      mes: entrada.mes,
      dia: ficha.diaVencimiento,
    }),
  };
}

/** Desglose auditable que se guarda en `tax_obligations.calculation_inputs`. */
export function payloadCalculoIsn(calculo: CalculoIsn, obligationId: string): Record<string, unknown> {
  return {
    tipo: 'isn',
    version: 'isn-v1',
    obligacion_id: obligationId,
    obligation_key: 'isn_estatal',
    periodo: calculo.periodo,
    estado: calculo.estado,
    fundamento: calculo.fundamento,
    tasa: calculo.tasa,
    tasa_porcentaje: calculo.tasaPorcentaje,
    base_remuneraciones: calculo.baseRemuneraciones,
    importe: calculo.isn,
    dia_vencimiento: calculo.diaVencimiento,
    due_date: calculo.dueDate,
    componentes: {
      base_centavos: Math.round(calculo.baseRemuneraciones * 100),
      isn_centavos: Math.round(calculo.isn * 100),
      formula: 'ISN = base de remuneraciones gravadas x tasa estatal',
    },
  };
}

async function sha256Hex(texto: string): Promise<string | null> {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return null;
  }
}

interface FilaObligacionIsn {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  period_year: number;
  period_month: number;
  obligation_key: string;
  status: string;
  calculated_amount: number | string | null;
  presented_amount: number | string | null;
  paid_amount: number | string | null;
  calculation_inputs: Record<string, unknown> | null;
}

async function leerObligacionIsn(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
}): Promise<FilaObligacionIsn> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('tax_obligations')
    .select(
      'id, organization_id, legal_entity_id, period_year, period_month, obligation_key, status, calculated_amount, presented_amount, paid_amount, calculation_inputs'
    )
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la obligación ISN: ${error.message}`);
  if (!data) throw new Error('La obligación no existe o no pertenece a la empresa activa.');
  const fila = data as FilaObligacionIsn;
  if (String(fila.obligation_key) !== 'isn_estatal') {
    throw new Error('La obligación no es de ISN estatal (isn_estatal).');
  }
  return fila;
}

/** Estado del domicilio fiscal según el perfil del cliente (`client_profiles.state`). */
export async function estadoParaIsn(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<string | null> {
  const sb = getSupabase();
  const { data } = await sb
    .from('client_profiles')
    .select('state')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .maybeSingle();
  return data?.state ? String(data.state) : null;
}

const importeDe = (fila: FilaObligacionIsn): number => {
  const desdeInputs = Number(
    (fila.calculation_inputs as { importe?: unknown } | null)?.importe ?? NaN
  );
  if (Number.isFinite(desdeInputs) && desdeInputs > 0) return redondear2(desdeInputs);
  return redondear2(Number(fila.calculated_amount ?? 0));
};

/**
 * Calcula y persiste el ISN en la obligación: importe calculado + desglose en
 * `calculation_inputs` (visible en el expediente). No presenta ni paga.
 */
export async function persistirCalculoIsn(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
  baseRemuneraciones: number;
  estado?: string | null;
}): Promise<{ calculo: CalculoIsn; hash: string | null; payload: Record<string, unknown> }> {
  const fila = await leerObligacionIsn(entrada);
  const status = String(fila.status);
  if (status !== 'pendiente' && status !== 'calculada') {
    throw new Error(`La obligación está en «${status}»: reábrela para recalcular el ISN.`);
  }
  const estado =
    (typeof entrada.estado === 'string' && entrada.estado.trim().length > 0
      ? entrada.estado
      : null) ??
    (typeof fila.calculation_inputs?.estado === 'string' ? fila.calculation_inputs.estado : null) ??
    (await estadoParaIsn(entrada));
  const calculo = calcularIsn({
    baseRemuneraciones: entrada.baseRemuneraciones,
    estado,
    anio: Number(fila.period_year),
    mes: Number(fila.period_month),
  });
  const payload = payloadCalculoIsn(calculo, entrada.obligationId);
  const hash = await sha256Hex(JSON.stringify(payload));

  const sb = getSupabase();
  const { error } = await sb
    .from('tax_obligations')
    .update({
      status: 'calculada',
      calculated_amount: calculo.isn,
      calculation_hash: hash,
      calculation_inputs: payload,
      calculated_at: new Date().toISOString(),
      calculation_stale: false,
    })
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId);
  if (error) throw new Error(`Guardando el cálculo ISN: ${error.message}`);
  return { calculo, hash, payload };
}

export interface ResultadoPropuestaIsn {
  proposalId: string;
  importe: number;
  fecha: string;
  lineas: Array<{ account_id: string; debit: string; credit: string; concept: string }>;
}

function cuentaRequerida(
  mapa: Awaited<ReturnType<typeof obtenerCuentasPorDefecto>>,
  tipo: 'gasto_isn' | 'isn_por_pagar' | 'bancos'
): string {
  const cuenta = mapa[tipo];
  if (!cuenta) {
    throw new Error(
      `Falta la cuenta por defecto "${tipo}". Configúrala en /configuracion/cuentas-por-defecto.`
    );
  }
  return cuenta;
}

/** Provisión del ISN (borrador): Debe Gasto ISN / Haber ISN por pagar, al cierre del mes. */
export async function crearProvisionIsn(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
  fecha?: string;
}): Promise<ResultadoPropuestaIsn> {
  const fila = await leerObligacionIsn(entrada);
  const importe = importeDe(fila);
  if (!(importe > 0)) throw new Error('Primero calcula el ISN de la obligación: no hay importe que provisionar.');
  const cuentas = await obtenerCuentasPorDefecto(entrada.legalEntityId);
  const gasto = cuentaRequerida(cuentas, 'gasto_isn');
  const pasivo = cuentaRequerida(cuentas, 'isn_por_pagar');
  const anio = Number(fila.period_year);
  const mes = Number(fila.period_month);
  const fecha =
    entrada.fecha ?? new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
  const estado = typeof fila.calculation_inputs?.estado === 'string' ? fila.calculation_inputs.estado : 'estatal';
  const periodo = `${anio}-${String(mes).padStart(2, '0')}`;
  const lineas = [
    {
      account_id: gasto,
      debit: fmt(importe),
      credit: '0.00',
      concept: `Gasto ISN ${estado} ${periodo}`,
    },
    {
      account_id: pasivo,
      debit: '0.00',
      credit: fmt(importe),
      concept: `ISN por pagar ${estado} ${periodo}`,
    },
  ];
  const sb = getSupabase();
  const { data, error } = await sb.rpc('save_accounting_proposal', {
    p_entity: entrada.legalEntityId,
    p_key: `isn-provision:${entrada.obligationId}`,
    p_date: fecha,
    p_concept: `Provisión ISN ${estado} ${periodo}`,
    p_lines: lineas,
  });
  if (error) throw new Error(`Creando la provisión ISN: ${error.message}`);
  return { proposalId: String(data), importe, fecha, lineas };
}

/**
 * Pago del ISN (borrador): Debe ISN por pagar / Haber Bancos.
 * No marca la obligación como pagada: eso lo hace el contador con el comprobante
 * y el acuse adjuntos en el expediente de la obligación.
 */
export async function crearPagoIsn(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
  fechaPago: string;
  importe?: number;
}): Promise<ResultadoPropuestaIsn> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entrada.fechaPago)) {
    throw new Error('La fecha de pago debe tener formato AAAA-MM-DD.');
  }
  const fila = await leerObligacionIsn(entrada);
  const importe = redondear2(
    Number(entrada.importe ?? fila.paid_amount ?? fila.presented_amount ?? importeDe(fila)) || 0
  );
  if (!(importe > 0)) throw new Error('No hay importe de ISN que pagar: calcula la obligación primero.');
  const cuentas = await obtenerCuentasPorDefecto(entrada.legalEntityId);
  const pasivo = cuentaRequerida(cuentas, 'isn_por_pagar');
  const bancos = cuentaRequerida(cuentas, 'bancos');
  const estado = typeof fila.calculation_inputs?.estado === 'string' ? fila.calculation_inputs.estado : 'estatal';
  const periodo = `${Number(fila.period_year)}-${String(Number(fila.period_month)).padStart(2, '0')}`;
  const lineas = [
    {
      account_id: pasivo,
      debit: fmt(importe),
      credit: '0.00',
      concept: `Pago ISN ${estado} ${periodo}`,
    },
    {
      account_id: bancos,
      debit: '0.00',
      credit: fmt(importe),
      concept: `Pago ISN ${estado} ${periodo}`,
    },
  ];
  const sb = getSupabase();
  const { data, error } = await sb.rpc('save_accounting_proposal', {
    p_entity: entrada.legalEntityId,
    p_key: `isn-pago:${entrada.obligationId}:${entrada.fechaPago}`,
    p_date: entrada.fechaPago,
    p_concept: `Pago ISN ${estado} ${periodo}`,
    p_lines: lineas,
  });
  if (error) throw new Error(`Creando el pago ISN: ${error.message}`);
  return { proposalId: String(data), importe, fecha: entrada.fechaPago, lineas };
}
