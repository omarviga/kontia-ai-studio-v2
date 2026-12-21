// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cobranza: pagos de clientes y su cruce contra facturación
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * Todo lo construido mira las salidas (nómina, pólizas, SPEI). El estado de cuenta tiene
 * otra mitad —el dinero que entra— y el sistema no la conocía. El reporte de BBVA trae cada
 * pago de cliente con el **UUID de la factura pagada**, que es el enlace para saber:
 *
 *   - qué facturas están cobradas y cuáles no,
 *   - si entró dinero sin factura que lo ampare (riesgo fiscal),
 *   - si se cobró dos veces la misma factura.
 *
 * LA DISTINCIÓN QUE EVITA FALSOS POSITIVOS
 *
 * Sólo hay CFDI importados de algunos meses. Si un pago trae un UUID que no está en la base,
 * lo correcto NO es llamarlo «sin factura»: es **falta importar ese CFDI**. Se marca
 * `cfdi_no_importado`. Llamarlo hallazgo sería alarmar por un dato que no tenemos.
 *
 *   aplicado .......... el UUID existe entre los CFDI importados.
 *   cfdi_no_importado . el UUID no está en la base porque falta importar ese CFDI.
 *   sin_referencia .... el pago no trae UUID (candidato a ingreso sin factura, con revisión).
 */

export type EstadoPago = 'aplicado' | 'cfdi_no_importado' | 'sin_referencia';

export interface PagoCobranza {
  fecha: string;
  monto: number;
  cliente: string;
  rfc_cliente: string;
  forma_pago: string;
  referencia: string;
  cfdi_uuid: string | null;
}

export interface ErrorCobranza {
  numero: number;
  contenido: string;
  motivo: string;
}

const MESES: Record<string, number> = {
  ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6,
  JUL: 7, AGO: 8, SEP: 9, OCT: 10, NOV: 11, DIC: 12,
};

/** dd/MMM/aaaa (27/ENE/2024) → aaaa-mm-dd. Devuelve '' si no es válida. */
export function fechaCobranzaAISO(texto: string): string {
  const m = texto.trim().match(/^(\d{1,2})\/([A-Za-zÁÉÍÓÚáéíóú]{3})\/(\d{4})$/);
  if (!m) return '';
  const [, d, mesTxt, a] = m;
  const mes = MESES[mesTxt.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')];
  if (!mes) return '';
  const dia = d.padStart(2, '0');
  const mm = String(mes).padStart(2, '0');
  const f = new Date(Number(a), mes - 1, Number(dia));
  if (f.getFullYear() !== Number(a) || f.getMonth() !== mes - 1 || f.getDate() !== Number(dia)) {
    return '';
  }
  return `${a}-${mm}-${dia}`;
}

/** Divide una línea CSV respetando comillas (los importes traen comas: "12,122.00"). */
export function dividirCsv(linea: string): string[] {
  const campos: string[] = [];
  let actual = '';
  let entre = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (c === '"') {
      if (entre && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else {
        entre = !entre;
      }
      continue;
    }
    if (c === ',' && !entre) {
      campos.push(actual);
      actual = '';
      continue;
    }
    actual += c;
  }
  campos.push(actual);
  return campos.map((c) => c.trim());
}

function aMonto(texto: string): number {
  const limpio = (texto ?? '').replace(/[$\s]/g, '').replace(/,/g, '');
  if (limpio === '') return Number.NaN;
  const n = Number.parseFloat(limpio);
  return Number.isFinite(n) ? n : Number.NaN;
}

const REGEX_UUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

/**
 * Parsea el reporte de cobranza de BBVA («Movimientos por Cuenta Bancaria»).
 *
 * No se asume la posición de las columnas: se localiza la línea de encabezado por su
 * contenido y se mapean las columnas por nombre. El archivo trae preámbulo (nombre del
 * reporte, cuenta, periodo) que cambia de un mes a otro.
 */
export function parsearCobranza(contenido: string): {
  pagos: PagoCobranza[];
  errores: ErrorCobranza[];
} {
  const lineas = contenido.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const iPistas = lineas.findIndex(
    (l) => /fecha\s*pago/i.test(l) && /cargo\s*\/?\s*abono/i.test(l)
  );
  if (iPistas === -1) {
    throw new Error(
      'No se encontró la línea de encabezados de cobranza (debe incluir «Fecha Pago» y ' +
        '«Cargo/Abono»). ¿Es el reporte «Movimientos por Cuenta Bancaria» del banco?'
    );
  }

  const cabeceras = dividirCsv(lineas[iPistas]);
  const idx = (nombre: RegExp): number =>
    cabeceras.findIndex((c) => nombre.test(c.trim()));

  const iFecha = idx(/^fecha\s*pago$/i);
  const iMonto = idx(/^cargo\s*\/?\s*abono$/i);
  const iUuid = idx(/^uuid$/i);
  const iCliente = idx(/^cliente\s*\/?\s*proveedor$/i);
  const iForma = idx(/^forma\s*de\s*pago$/i);
  const iFolio = idx(/^folio$/i);

  if (iFecha === -1 || iMonto === -1) {
    throw new Error('El reporte de cobranza no tiene las columnas «Fecha Pago» o «Cargo/Abono».');
  }

  const pagos: PagoCobranza[] = [];
  const errores: ErrorCobranza[] = [];

  for (let i = iPistas + 1; i < lineas.length; i++) {
    const texto = lineas[i].trim();
    if (texto === '') continue;
    const campos = dividirCsv(texto);
    if (campos.length < 2) continue;

    const fechaTxt = campos[iFecha] ?? '';
    // Las líneas que no empiezan con fecha son pies de página o notas del reporte.
    if (!/^\d{1,2}\/[A-Za-zÁÉÍÓÚáéíóú]{3}\/\d{4}$/.test(fechaTxt.trim())) continue;

    const fecha = fechaCobranzaAISO(fechaTxt);
    if (!fecha) {
      errores.push({ numero: i + 1, contenido: texto.slice(0, 90), motivo: `fecha inválida: «${fechaTxt}»` });
      continue;
    }

    const monto = aMonto(campos[iMonto] ?? '');
    if (!Number.isFinite(monto)) {
      errores.push({ numero: i + 1, contenido: texto.slice(0, 90), motivo: `importe inválido: «${campos[iMonto]}»` });
      continue;
    }
    if (monto <= 0) {
      // Un movimiento en cero no es un cobro: se reporta, no se importa.
      errores.push({
        numero: i + 1,
        contenido: texto.slice(0, 90),
        motivo: `importe no positivo (${monto.toFixed(2)}): no se importa como cobro`,
      });
      continue;
    }

    const uuidTxt = iUuid >= 0 ? (campos[iUuid] ?? '').trim().toUpperCase() : '';
    if (uuidTxt !== '' && !REGEX_UUID.test(uuidTxt)) {
      errores.push({ numero: i + 1, contenido: texto.slice(0, 90), motivo: `UUID inválido: «${uuidTxt}»` });
      continue;
    }

    pagos.push({
      fecha,
      monto: Math.round(monto * 100) / 100,
      cliente: iCliente >= 0 ? (campos[iCliente] ?? '').trim() : '',
      rfc_cliente: '',
      forma_pago: iForma >= 0 ? (campos[iForma] ?? '').trim() : '',
      referencia: iFolio >= 0 ? (campos[iFolio] ?? '').trim() : '',
      cfdi_uuid: uuidTxt === '' ? null : uuidTxt,
    });
  }

  return { pagos, errores };
}

/** Clasifica un pago según si su CFDI está entre los importados. */
export function clasificarPago(
  cfdiUuid: string | null,
  uuidsCfdi: ReadonlySet<string>
): EstadoPago {
  if (!cfdiUuid) return 'sin_referencia';
  return uuidsCfdi.has(cfdiUuid.toUpperCase()) ? 'aplicado' : 'cfdi_no_importado';
}

// ---------------------------------------------------------------------------
// Persistencia y consultas
// ---------------------------------------------------------------------------

import { getSupabase } from '@/kontia/lib/supabase';
import { calculateSha256 } from './normalization';
import { registrarDecisionAudit } from './auditDecision';

export interface ResultadoImportacionCobranza {
  pagos: number;
  insertados: number;
  yaExistian: number;
  aplicados: number;
  cfdiNoImportado: number;
  sinReferencia: number;
  totalImportado: number;
  errores: ErrorCobranza[];
  vinculadosABanco: number;
}

function hashPago(p: PagoCobranza): string {
  return `${p.fecha}|${p.monto.toFixed(2)}|${p.cfdi_uuid ?? ''}|${p.cliente}|${p.referencia}`;
}

/** Importa los pagos de clientes de un reporte de cobranza (idempotente). */
export async function importarCobranza(entrada: {
  organizationId: string;
  legalEntityId: string;
  contenido: string;
  source?: string;
  userId?: string;
}): Promise<ResultadoImportacionCobranza> {
  const { pagos, errores } = parsearCobranza(entrada.contenido);
  const sb = getSupabase();
  const userId = entrada.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para importar la cobranza.');

  // CFDI emitidos importados: el universo contra el que se puede verificar un pago.
  const { data: cfdis } = await sb
    .from('cfdi_documents')
    .select('uuid')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_type', 'I');
  const uuidsCfdi = new Set((cfdis ?? []).map((c) => String(c.uuid).toUpperCase()));

  const { data: previos } = await sb
    .from('collection_payments')
    .select('content_hash')
    .eq('legal_entity_id', entrada.legalEntityId);
  const hashes = new Set((previos ?? []).map((p) => String(p.content_hash)));

  // Movimientos bancarios de ingreso, para vincular el pago con su depósito.
  const { data: banco } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, amount, transaction_type')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('transaction_type', 'credit');

  let insertados = 0;
  let yaExistian = 0;
  let aplicados = 0;
  let cfdiNoImportado = 0;
  let sinReferencia = 0;
  let vinculados = 0;
  let totalImportado = 0;

  for (const p of pagos) {
    const hash = await calculateSha256(hashPago(p));
    if (hashes.has(hash)) {
      yaExistian++;
      continue;
    }
    const estado = clasificarPago(p.cfdi_uuid, uuidsCfdi);
    if (estado === 'aplicado') aplicados++;
    else if (estado === 'cfdi_no_importado') cfdiNoImportado++;
    else sinReferencia++;

    const candidato = (banco ?? []).find(
      (m) =>
        Math.abs(Number(m.amount) - p.monto) <= 0.01 &&
        Math.abs(
          new Date(String(m.transaction_date)).getTime() - new Date(`${p.fecha}T12:00:00`).getTime()
        ) <= 3 * 86_400_000
    );

    const { error } = await sb.from('collection_payments').insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      fecha: p.fecha,
      monto: p.monto,
      rfc_cliente: p.rfc_cliente || null,
      cliente: p.cliente || null,
      forma_pago: p.forma_pago || null,
      referencia: p.referencia || null,
      cfdi_uuid: p.cfdi_uuid,
      bank_transaction_id: candidato ? String(candidato.id) : null,
      estado,
      source: entrada.source ?? 'bbva_cobranza',
      content_hash: hash,
    });
    if (error) {
      errores.push({ numero: 0, contenido: p.cliente, motivo: error.message });
      continue;
    }
    if (candidato) vinculados++;
    hashes.add(hash);
    insertados++;
    totalImportado += p.monto;
  }

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'collection_imported',
    entityType: 'collection_payment',
    entityId: entrada.legalEntityId,
    payload: {
      pagos: pagos.length,
      insertados,
      ya_existian: yaExistian,
      aplicados,
      cfdi_no_importado: cfdiNoImportado,
      sin_referencia: sinReferencia,
      total_importado: Math.round(totalImportado * 100) / 100,
      vinculados_a_banco: vinculados,
    },
  });

  return {
    pagos: pagos.length,
    insertados,
    yaExistian,
    aplicados,
    cfdiNoImportado,
    sinReferencia,
    totalImportado: Math.round(totalImportado * 100) / 100,
    errores,
    vinculadosABanco: vinculados,
  };
}

export interface PagoListado extends PagoCobranza {
  id: string;
  estado: EstadoPago;
  bank_transaction_id: string | null;
}

/** Pagos de cobranza de un ente, más recientes primero. */
export async function listarCobranza(legalEntityId: string): Promise<PagoListado[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('collection_payments')
    .select('id, fecha, monto, cliente, rfc_cliente, forma_pago, referencia, cfdi_uuid, estado, bank_transaction_id')
    .eq('legal_entity_id', legalEntityId)
    .order('fecha', { ascending: false })
    .limit(500);
  if (error) throw new Error(`Leyendo cobranza: ${error.message}`);
  return (data ?? []).map((p) => ({
    id: String(p.id),
    fecha: String(p.fecha),
    monto: Number(p.monto),
    cliente: String(p.cliente ?? ''),
    rfc_cliente: String(p.rfc_cliente ?? ''),
    forma_pago: String(p.forma_pago ?? ''),
    referencia: String(p.referencia ?? ''),
    cfdi_uuid: p.cfdi_uuid === null ? null : String(p.cfdi_uuid),
    estado: String(p.estado) as EstadoPago,
    bank_transaction_id:
      p.bank_transaction_id === null ? null : String(p.bank_transaction_id),
  }));
}

export interface ResumenCobranza {
  pagos: number;
  total: number;
  aplicados: number;
  cfdiNoImportado: number;
  sinReferencia: number;
  porMes: Array<{ mes: string; pagos: number; total: number }>;
  porEstado: Array<{ estado: EstadoPago; pagos: number; total: number }>;
  topClientes: Array<{ cliente: string; pagos: number; total: number }>;
  duplicados: Array<{ cfdi_uuid: string; pagos: number; total: number; fechas: string[] }>;
}

/** Resumen de cobranza y detección de cobros repetidos sobre el mismo CFDI. */
export async function resumenCobranza(
  legalEntityId: string
): Promise<ResumenCobranza> {
  const pagos = await listarCobranza(legalEntityId);
  const total = Math.round(pagos.reduce((a, p) => a + p.monto, 0) * 100) / 100;

  const porMes = new Map<string, { pagos: number; total: number }>();
  const porEstado = new Map<EstadoPago, { pagos: number; total: number }>();
  const porCliente = new Map<string, { pagos: number; total: number }>();
  const porUuid = new Map<string, { pagos: number; total: number; fechas: string[] }>();

  for (const p of pagos) {
    const mes = p.fecha.slice(0, 7);
    const m = porMes.get(mes) ?? { pagos: 0, total: 0 };
    m.pagos++;
    m.total = Math.round((m.total + p.monto) * 100) / 100;
    porMes.set(mes, m);

    const e = porEstado.get(p.estado) ?? { pagos: 0, total: 0 };
    e.pagos++;
    e.total = Math.round((e.total + p.monto) * 100) / 100;
    porEstado.set(p.estado, e);

    const clave = p.cliente || '(sin cliente)';
    const cl = porCliente.get(clave) ?? { pagos: 0, total: 0 };
    cl.pagos++;
    cl.total = Math.round((cl.total + p.monto) * 100) / 100;
    porCliente.set(clave, cl);

    if (p.cfdi_uuid) {
      const u = porUuid.get(p.cfdi_uuid) ?? { pagos: 0, total: 0, fechas: [] };
      u.pagos++;
      u.total = Math.round((u.total + p.monto) * 100) / 100;
      u.fechas.push(p.fecha);
      porUuid.set(p.cfdi_uuid, u);
    }
  }

  return {
    pagos: pagos.length,
    total,
    aplicados: porEstado.get('aplicado')?.pagos ?? 0,
    cfdiNoImportado: porEstado.get('cfdi_no_importado')?.pagos ?? 0,
    sinReferencia: porEstado.get('sin_referencia')?.pagos ?? 0,
    porMes: [...porMes.entries()]
      .map(([mes, v]) => ({ mes, ...v }))
      .sort((a, b) => a.mes.localeCompare(b.mes)),
    porEstado: [...porEstado.entries()].map(([estado, v]) => ({ estado, ...v })),
    topClientes: [...porCliente.entries()]
      .map(([cliente, v]) => ({ cliente, ...v }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 8),
    duplicados: [...porUuid.entries()]
      .filter(([, v]) => v.pagos > 1)
      .map(([cfdi_uuid, v]) => ({ cfdi_uuid, ...v }))
      .sort((a, b) => b.total - a.total),
  };
}

/** Elimina la cobranza importada de un ente (para recargar desde cero). */
export async function eliminarCobranza(legalEntityId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('collection_payments')
    .delete()
    .eq('legal_entity_id', legalEntityId);
  if (error) throw new Error(`Eliminando cobranza: ${error.message}`);
}
