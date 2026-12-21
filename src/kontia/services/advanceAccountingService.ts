// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Póliza automática del anticipo (propuesta, no posteo ciego)
 * ---------------------------------------------------------------------------
 * Al confirmar un cobro con anticipo se genera AUTOMÁTICAMENTE la propuesta de póliza combinada:
 *
 *   Debe  Bancos             (aplicado + anticipo = depósito total)
 *   Haber Clientes           (aplicado)
 *   Haber Anticipos clientes (anticipo)
 *
 * POR QUÉ NO SE INSERTA DIRECTO EN journal_entries:
 *  · Las tablas de asientos no dan INSERT al cliente por RLS (sólo `accounting_proposals`).
 *  · `approve_accounting_proposal` valida período abierto, numeración, cuentas de la entidad,
 *    cuadre exacto y deja la póliza en la cadena de auditoría.
 *  · `guard_accounting_event` impide contabilizar dos veces el mismo movimiento bancario; una
 *    inserción directa sin propuesta no reclama esa identidad.
 *  · La póliza de sólo el anticipo dejaría Bancos corto por el importe aplicado: no cuadraría con
 *    el estado de cuenta, que es justo lo que se quiere evitar.
 *
 * Las cuentas las elige el contador (selección explícita); aquí no se adivinan códigos.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { obtenerCobroDetalle } from './paymentCollectionsService';
import { obtenerAnticipoDeCobro } from './customerAdvancesService';
import {
  cancelarPropuestaBorrador,
  cuentasDesdePropuesta,
  listarCuentasPoliza,
  obtenerPropuestaCobro,
  prepararPropuestaCobro,
  type CuentaPoliza,
  type LineaPropuestaCobro,
  type PropuestaCobro,
} from './collectionAccountingService';
import {
  cancelarAnticipoDisponible,
  obtenerAnticipoPorId,
} from './customerAdvancesService';

// Reexportado para que la UI del asistente tipa sus selectores sin importar dos servicios.
export type { CuentaPoliza, PropuestaCobro } from './collectionAccountingService';

export interface CuentasSugeridas {
  banco: string | null;
  clientes: string | null;
  anticipos: string | null;
  ambiguas: string[];
}

const norm = (texto: string): string =>
  String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * Sugerencia de cuentas por nombre y tipo. Nunca decide cuando hay más de una candidata:
 * devuelve null y reporta la ambigüedad para que la UI pida elegir.
 */
export function resolverCuentasSugeridas(
  cuentas: CuentaPoliza[],
  opciones: { bancoNombre?: string | null } = {}
): CuentasSugeridas {
  const activos = (cuentas ?? []).filter((c) => c.type === 'asset');
  const pasivos = (cuentas ?? []).filter((c) => c.type === 'liability');
  const ambiguas: string[] = [];

  const bancos = activos.filter((c) => /banco/i.test(norm(c.name)));
  let banco: string | null = null;
  const tokenBanco = norm(opciones.bancoNombre ?? '').split(/\s+/).filter((t) => t.length >= 3);
  if (tokenBanco.length > 0) {
    const porNombre = bancos.filter((c) => tokenBanco.some((t) => norm(c.name).includes(t)));
    if (porNombre.length === 1) banco = porNombre[0].id;
  }
  if (!banco && bancos.length === 1) banco = bancos[0].id;
  if (!banco) ambiguas.push('bancos');

  const clientes = activos.filter((c) => /cliente/i.test(norm(c.name)));
  const cliente = clientes.length === 1 ? clientes[0].id : null;
  if (!cliente) ambiguas.push('clientes');

  const anticipos = pasivos.filter((c) => /anticipo/i.test(norm(c.name)));
  const anticipo = anticipos.length === 1 ? anticipos[0].id : null;
  if (!anticipo && anticipos.length > 1) ambiguas.push('anticipos');

  return { banco, clientes: cliente, anticipos: anticipo, ambiguas };
}

export interface ResultadoPolizaAutomatica {
  creada: boolean;
  proposalId: string | null;
  motivo: string | null;
  propuesta: PropuestaCobro | null;
}

/**
 * Genera (idempotente) la propuesta de póliza del cobro confirmado, usando cuentas explícitas o,
 * si no se pasan, una sugerencia no ambigua del catálogo. NO postea: la aprobación es humana.
 */
export async function generarPolizaAnticipo(entrada: {
  organizationId: string;
  collectionId: string;
  bancoAccountId?: string | null;
  clienteAccountId?: string | null;
  anticipoAccountId?: string | null;
}): Promise<ResultadoPolizaAutomatica> {
  const detalle = await obtenerCobroDetalle(entrada.collectionId, entrada.organizationId);
  if (detalle.applicationStatus !== 'confirmed') {
    return { creada: false, proposalId: null, motivo: 'El cobro aún no está confirmado.', propuesta: null };
  }
  const anticipo = await obtenerAnticipoDeCobro({
    organizationId: entrada.organizationId,
    collectionId: entrada.collectionId,
  });
  const anticipoCents = anticipo?.amountCents ?? 0;

  let banco = entrada.bancoAccountId || null;
  let clientes = entrada.clienteAccountId || null;
  let anticipos = entrada.anticipoAccountId || null;
  if (!banco || !clientes || (anticipoCents > 0 && !anticipos)) {
    const cuentas = await listarCuentasPoliza({
      organizationId: entrada.organizationId,
      legalEntityId: detalle.legalEntityId,
    });
    const sugeridas = resolverCuentasSugeridas(cuentas);
    banco = banco || sugeridas.banco;
    clientes = clientes || sugeridas.clientes;
    anticipos = anticipos || sugeridas.anticipos;
    const faltantes = [
      !banco ? 'bancos' : null,
      !clientes ? 'clientes' : null,
      anticipoCents > 0 && !anticipos ? 'anticipos de clientes' : null,
    ].filter(Boolean) as string[];
    if (faltantes.length > 0) {
      return {
        creada: false,
        proposalId: null,
        motivo:
          'No se pudo elegir la cuenta de ' +
          faltantes.join(', ') +
          '. Selecciónala explícitamente (el catálogo no tiene un único candidato).',
        propuesta: null,
      };
    }
  }

  let proposalId: string | null = null;
  try {
    const r = await prepararPropuestaCobro({
      organizationId: entrada.organizationId,
      legalEntityId: detalle.legalEntityId,
      collectionId: detalle.id,
      collectionNumber: detalle.collectionNumber,
      collectionDate: detalle.collectionDate,
      importeAplicadoCents: detalle.amountCents,
      anticipoCents,
      bancoAccountId: banco as string,
      clienteAccountId: clientes as string,
      anticipoAccountId: anticipos,
    });
    proposalId = r.proposalId;
  } catch (e) {
    return { creada: false, proposalId: null, motivo: (e as Error).message, propuesta: null };
  }
  const propuesta = await obtenerPropuestaCobro({
    organizationId: entrada.organizationId,
    collectionId: detalle.id,
  });
  return { creada: true, proposalId, motivo: null, propuesta };
}

// ---------------------------------------------------------------------------
// Cancelación del anticipo: cancelar propuesta en borrador o corregir la póliza posteada
// ---------------------------------------------------------------------------

export type AccionCancelacion = 'solo-cancelar' | 'cancelar-propuesta' | 'crear-correccion';

/**
 * Decide qué hacer al cancelar un anticipo:
 *  · sin propuesta → sólo cancelar el anticipo;
 *  · propuesta en borrador → eliminarla (no debe quedar esperando aprobación);
 *  · propuesta contabilizada → crear una corrección (Debe Anticipos / Haber Bancos): la póliza del
 *    cobro sigue siendo válida y reversarla completa quitaría también el cargo a clientes.
 */
export function decidirAccionCancelacion(propuesta: PropuestaCobro | null): AccionCancelacion {
  if (!propuesta) return 'solo-cancelar';
  if (propuesta.status === 'draft') return 'cancelar-propuesta';
  return 'crear-correccion';
}

/** Partidas de la corrección al cancelar un anticipo ya contabilizado. */
export function construirLineasCorreccionAnticipo(entrada: {
  anticipoCents: number;
  bancoAccountId: string;
  anticipoAccountId: string;
  folio?: string;
}): LineaPropuestaCobro[] {
  const anticipo = Math.trunc(Number(entrada.anticipoCents));
  if (anticipo <= 0) throw new Error('El importe del anticipo debe ser mayor a cero.');
  if (!entrada.bancoAccountId || !entrada.anticipoAccountId) {
    throw new Error('Selecciona las cuentas de bancos y de anticipos para la corrección.');
  }
  if (entrada.bancoAccountId === entrada.anticipoAccountId) {
    throw new Error('Las cuentas de la corrección deben ser distintas.');
  }
  const importe = (anticipo / 100).toFixed(2);
  const folio = entrada.folio ? ` (${entrada.folio})` : '';
  return [
    { account_id: entrada.anticipoAccountId, concept: `Cancelación de anticipo${folio} · reclasificación`, debit: importe, credit: '0.00' },
    { account_id: entrada.bancoAccountId, concept: `Cancelación de anticipo${folio} · ajuste de bancos`, debit: '0.00', credit: importe },
  ];
}

export interface ResultadoCancelacionAnticipo {
  accion: AccionCancelacion;
  proposalId: string | null;
  mensaje: string;
}

/**
 * Cancela el anticipo y deja la contabilidad coherente. La corrección se crea como PROPUESTA:
 * la aprobación sigue siendo humana.
 */
export async function cancelarAnticipoConPoliza(entrada: {
  organizationId: string;
  collectionId: string;
  advanceId: string;
  motivo: string;
  bancoAccountId?: string | null;
  anticipoAccountId?: string | null;
}): Promise<ResultadoCancelacionAnticipo> {
  const motivo = String(entrada.motivo ?? '').trim();
  if (motivo.length < 10) throw new Error('El motivo de cancelación debe tener al menos 10 caracteres.');
  const detalle = await obtenerCobroDetalle(entrada.collectionId, entrada.organizationId);
  const anticipo = await obtenerAnticipoPorId({ organizationId: entrada.organizationId, advanceId: entrada.advanceId });
  if (!anticipo) throw new Error('El anticipo no existe o no pertenece a la organización.');
  if (anticipo.status === 'cancelled') throw new Error('El anticipo ya está cancelado.');

  const propuesta = await obtenerPropuestaCobro({
    organizationId: entrada.organizationId,
    collectionId: entrada.collectionId,
  });
  const accion = decidirAccionCancelacion(propuesta);

  if (accion === 'cancelar-propuesta') {
    await cancelarPropuestaBorrador({ collectionId: entrada.collectionId, motivo });
  }

  let proposalId: string | null = null;
  if (accion === 'crear-correccion' && propuesta) {
    const cuentas = cuentasDesdePropuesta(propuesta.lines);
    const banco = entrada.bancoAccountId || cuentas.banco;
    const anticipoCuenta = entrada.anticipoAccountId || cuentas.anticipo;
    if (!banco || !anticipoCuenta) {
      throw new Error('No se pudieron identificar las cuentas de bancos/anticipos en la póliza; selecciónalas explícitamente.');
    }
    const lineas = construirLineasCorreccionAnticipo({
      anticipoCents: anticipo.amountCents,
      bancoAccountId: banco,
      anticipoAccountId: anticipoCuenta,
      folio: anticipo.customerRfc,
    });
    const sb = getSupabase();
    const { data, error } = await sb.rpc('save_accounting_proposal', {
      p_entity: detalle.legalEntityId,
      p_key: `ppd-cancel-${entrada.advanceId}`,
      p_date: new Date().toISOString().slice(0, 10),
      p_concept: `Corrección: cancelación de anticipo de ${anticipo.customerName || anticipo.customerRfc}`,
      p_lines: lineas,
    });
    if (error) throw new Error('Creando la corrección contable: ' + error.message);
    proposalId = String(data);
  }

  await cancelarAnticipoDisponible(entrada.advanceId, motivo);
  return {
    accion,
    proposalId,
    mensaje:
      accion === 'crear-correccion'
        ? 'Anticipo cancelado. Se creó una propuesta de corrección (Debe Anticipos / Haber Bancos); apruébala en la póliza del cobro.'
        : accion === 'cancelar-propuesta'
          ? 'Anticipo cancelado y propuesta de póliza en borrador eliminada.'
          : 'Anticipo cancelado; no había póliza que ajustar.',
  };
}

/** Cuentas del catálogo + sugerencia, para pintar los selectores del asistente. */
export async function cargarCuentasYSeleccion(entrada: {
  organizationId: string;
  legalEntityId: string;
}): Promise<{ cuentas: CuentaPoliza[]; sugeridas: CuentasSugeridas }> {
  const cuentas = await listarCuentasPoliza(entrada);
  return { cuentas, sugeridas: resolverCuentasSugeridas(cuentas) };
}
