// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Open Banking: conexiones y sincronización
 * ---------------------------------------------------------------------------
 * FLUJO
 *
 *   conectar → consentimiento del proveedor → cuentas ligadas a `bank_accounts`
 *   sincronizar → movimientos normalizados a `bank_transactions` (estado pending)
 *   revocar → el consentimiento deja de sincronizar
 *
 * POR QUÉ LOS MOVIMIENTOS ENTRAN A `bank_transactions`
 *
 * El motor de conciliación ya trabaja sobre esa tabla. Si Open Banking tuviera su propia tabla,
 * habría dos mundos que no se cruzan y el contador tendría que conciliar dos veces. La
 * deduplicación la garantiza el índice único `(bank_account_id, content_hash)`.
 *
 * IDEMPOTENCIA
 *
 * `content_hash` se calcula con identificador del movimiento + fecha + signo + importe +
 * referencia + descripción. Sincronizar dos veces el mismo día no duplica nada: se ignora en
 * silencio y se reporta cuántos se omitieron.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import { resolverProveedor } from './registry';
import type { NombreProveedorOpenBanking } from './contrato';
import { hashCanonicoMovimiento, sha256Hex } from './hash';
import { normalizarConcepto } from '@/kontia/services/extractoService';

/** SHA-256 en hexadecimal, igual que el resto del sistema. */
/** Compatibilidad: el hash vive en `hash.ts` para que sandbox y Belvo usen el mismo. */
export const sha256 = sha256Hex;

export interface ConexionBancaria {
  id: string;
  provider: NombreProveedorOpenBanking;
  externalId: string;
  displayName: string;
  status: 'pending' | 'active' | 'revoked' | 'error';
  consentedAt: string | null;
  revokedAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  cuentas: Array<{
    id: string;
    bankAccountId: string;
    externalAccountId: string;
    accountNumber: string;
    bankName: string;
    currency: string;
    balance: number;
    lastSyncAt: string | null;
  }>;
}

export interface ResultadoSincronizacion {
  conexionId: string;
  importId: string | null;
  movimientosRecibidos: number;
  importados: number;
  duplicados: number;
  cuentasSincronizadas: number;
  desde: string;
  hasta: string;
}

/** Lista las conexiones con sus cuentas ligadas. */
export async function listarConexiones(legalEntityId: string): Promise<ConexionBancaria[]> {
  const sb = getSupabase();
  const { data: conexiones, error } = await sb
    .from('bank_connections')
    .select('id, provider, external_id, display_name, status, consented_at, revoked_at, last_sync_at, last_error')
    .eq('legal_entity_id', legalEntityId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Leyendo conexiones: ${error.message}`);
  if (!conexiones || conexiones.length === 0) return [];

  const ids = conexiones.map((c) => String(c.id));
  const { data: ligas } = await sb
    .from('bank_connection_accounts')
    .select('id, connection_id, bank_account_id, external_account_id, last_sync_at')
    .in('connection_id', ids);
  const idsCuentas = (ligas ?? []).map((l) => String(l.bank_account_id));
  const { data: cuentasBanco } = idsCuentas.length
    ? await sb
        .from('bank_accounts')
        .select('id, bank_name, account_number, currency, current_balance')
        .in('id', idsCuentas)
    : { data: [] as Array<Record<string, unknown>> };

  const porId = new Map((cuentasBanco ?? []).map((c): [string, Record<string, unknown>] => [String(c.id), c]));
  return conexiones.map((c) => ({
    id: String(c.id),
    provider: String(c.provider) as NombreProveedorOpenBanking,
    externalId: String(c.external_id),
    displayName: String(c.display_name ?? c.external_id),
    status: String(c.status) as ConexionBancaria['status'],
    consentedAt: c.consented_at === null ? null : String(c.consented_at),
    revokedAt: c.revoked_at === null ? null : String(c.revoked_at),
    lastSyncAt: c.last_sync_at === null ? null : String(c.last_sync_at),
    lastError: c.last_error === null ? null : String(c.last_error),
    cuentas: (ligas ?? [])
      .filter((l) => String(l.connection_id) === String(c.id))
      .map((l) => {
        const banco = porId.get(String(l.bank_account_id));
        return {
          id: String(l.id),
          bankAccountId: String(l.bank_account_id),
          externalAccountId: String(l.external_account_id),
          accountNumber: String(banco?.account_number ?? ''),
          bankName: String(banco?.bank_name ?? ''),
          currency: String(banco?.currency ?? 'MXN'),
          balance: Number(banco?.current_balance ?? 0),
          lastSyncAt: l.last_sync_at === null ? null : String(l.last_sync_at),
        };
      }),
  }));
}

/**
 * Crea la conexión con el proveedor y liga sus cuentas a `bank_accounts`.
 *
 * Si la cuenta ya existe (mismo número de cuenta en la entidad) se reutiliza: no se duplican
 * cuentas bancarias por conectar dos veces el mismo banco.
 */
export async function conectarBanco(entrada: {
  organizationId: string;
  legalEntityId: string;
  rfc: string;
  legalName: string;
  provider?: NombreProveedorOpenBanking;
}): Promise<{ conexionId: string; cuentasLigadas: number; provider: NombreProveedorOpenBanking }> {
  const provider = resolverProveedor(entrada.provider);
  const sb = getSupabase();
  const userId = (await sb.auth.getUser()).data.user?.id ?? null;

  const consentimiento = await provider.createLink({
    legalEntityId: entrada.legalEntityId,
    rfc: entrada.rfc,
    legalName: entrada.legalName,
  });

  const { data: conexion, error } = await sb
    .from('bank_connections')
    .upsert(
      {
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        provider: provider.name,
        external_id: consentimiento.externalId,
        display_name: consentimiento.displayName,
        status: 'active',
        consent_url: consentimiento.consentUrl ?? null,
        consented_at: new Date().toISOString(),
        revoked_at: null,
        // Un consentimiento nuevo re-sincroniza el histórico: conservar el `last_sync_at` de una
        // conexión previa dejaría un hueco de movimientos que nadie notaría.
        last_sync_at: null,
        last_error: null,
        created_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'legal_entity_id,provider,external_id' }
    )
    .select('id')
    .single();
  if (error || !conexion) throw new Error(`Creando la conexión: ${error?.message}`);

  const conexionId = String(conexion.id);
  const cuentas = await provider.listAccounts(consentimiento.externalId);
  let ligadas = 0;

  for (const cuenta of cuentas) {
    const { data: existente } = await sb
      .from('bank_accounts')
      .select('id')
      .eq('legal_entity_id', entrada.legalEntityId)
      .eq('account_number', cuenta.accountNumber)
      .maybeSingle();

    let bankAccountId: string;
    if (existente?.id) {
      bankAccountId = String(existente.id);
      await sb
        .from('bank_accounts')
        .update({ current_balance: cuenta.balance, updated_at: new Date().toISOString() })
        .eq('id', bankAccountId);
    } else {
      const { data: creada, error: errCuenta } = await sb
        .from('bank_accounts')
        .insert({
          organization_id: entrada.organizationId,
          legal_entity_id: entrada.legalEntityId,
          bank_name: cuenta.bankName,
          account_number: cuenta.accountNumber,
          clabe: cuenta.clabe ?? null,
          currency: cuenta.currency,
          current_balance: cuenta.balance,
          is_active: true,
        })
        .select('id')
        .single();
      if (errCuenta || !creada) throw new Error(`Creando cuenta bancaria: ${errCuenta?.message}`);
      bankAccountId = String(creada.id);
    }

    const { error: errLiga } = await sb.from('bank_connection_accounts').upsert(
      {
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        connection_id: conexionId,
        bank_account_id: bankAccountId,
        external_account_id: cuenta.externalAccountId,
        account_number_mask: cuenta.accountNumber.slice(-6),
        currency: cuenta.currency,
        metadata: { bank_name: cuenta.bankName, clabe: cuenta.clabe ?? null },
      },
      { onConflict: 'connection_id,external_account_id' }
    );
    if (!errLiga) ligadas++;
  }

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'bank_connection_created',
    entityType: 'bank_connection',
    entityId: conexionId,
    payload: { provider: provider.name, external_id: consentimiento.externalId, cuentas_ligadas: ligadas },
  });

  return { conexionId, cuentasLigadas: ligadas, provider: provider.name };
}

/**
 * Sincroniza los movimientos de una conexión.
 *
 * Ventana: desde el último `last_sync_at` menos 7 días (solape deliberado: un movimiento puede
 * aparecer con retraso). Si nunca se ha sincronizado, 90 días. La deduplicación hace que el
 * solape no cueste duplicados.
 */
export async function sincronizarConexion(entrada: {
  organizationId: string;
  legalEntityId: string;
  conexionId: string;
}): Promise<ResultadoSincronizacion> {
  const sb = getSupabase();
  const { data: conexion, error } = await sb
    .from('bank_connections')
    .select('id, provider, external_id, status, last_sync_at')
    .eq('id', entrada.conexionId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .single();
  if (error || !conexion) throw new Error(`Conexión no encontrada: ${error?.message}`);
  if (String(conexion.status) !== 'active') {
    throw new Error(
      `La conexión está en estado «${conexion.status}». Sólo una conexión activa puede sincronizar.`
    );
  }

  const provider = resolverProveedor(String(conexion.provider) as NombreProveedorOpenBanking);
  const { data: ligas } = await sb
    .from('bank_connection_accounts')
    .select('id, bank_account_id, external_account_id')
    .eq('connection_id', entrada.conexionId);
  if (!ligas || ligas.length === 0) {
    throw new Error('La conexión no tiene cuentas ligadas. Vuelve a conectar el banco.');
  }

  const hoy = new Date().toISOString().slice(0, 10);
  const base = conexion.last_sync_at
    ? new Date(`${String(conexion.last_sync_at).slice(0, 10)}T00:00:00Z`)
    : new Date();
  base.setUTCDate(base.getUTCDate() - (conexion.last_sync_at ? 7 : 90));
  const desde = base.toISOString().slice(0, 10);

  const movimientos = await provider.listTransactions(String(conexion.external_id), desde, hoy);
  if (movimientos.length === 0) {
    await sb
      .from('bank_connections')
      .update({ last_sync_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', entrada.conexionId);
    return {
      conexionId: entrada.conexionId,
      importId: null,
      movimientosRecibidos: 0,
      importados: 0,
      duplicados: 0,
      cuentasSincronizadas: ligas.length,
      desde,
      hasta: hoy,
    };
  }

  const userId = (await sb.auth.getUser()).data.user?.id ?? null;
  const payloadHash = await sha256(JSON.stringify(movimientos));

  // 1. Lote de importación: trazabilidad de qué se recibió y cuándo.
  const { data: importacion, error: errImport } = await sb
    .from('bank_imports')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      bank_account_id: String(ligas[0].bank_account_id),
      source: 'open_banking',
      file_name: null,
      file_hash: payloadHash,
      file_size_bytes: null,
      file_storage_path: null,
      imported_by: userId,
      row_count: movimientos.length,
      rows_imported: 0,
      rows_duplicated: 0,
      rows_failed: 0,
      status: 'processing',
      error_details: null,
    })
    .select('id')
    .single();
  if (errImport || !importacion) throw new Error(`Registrando la sincronización: ${errImport?.message}`);
  const importId = String(importacion.id);

  // 2. Partidas nuevas (el índice único por cuenta y content_hash descarta duplicados).
  const porCuentaExterna = new Map(ligas.map((l) => [String(l.external_account_id), String(l.bank_account_id)]));
  let importados = 0;
  let duplicados = 0;

  for (const mov of movimientos) {
    const bankAccountId = porCuentaExterna.get(mov.accountExternalId);
    if (!bankAccountId) {
      duplicados++;
      continue;
    }
    const contentHash = await sha256(
      [mov.externalMovementId, mov.date, mov.direction, mov.amount.toFixed(2), mov.reference ?? '', mov.description].join('|')
    );
    const { data: insertadas, error: errTx } = await sb
      .from('bank_transactions')
      .upsert(
        {
          organization_id: entrada.organizationId,
          legal_entity_id: entrada.legalEntityId,
          bank_account_id: bankAccountId,
          import_id: importId,
          transaction_date: mov.date,
          description: mov.description,
          normalized_description: normalizarConcepto(mov.description),
          reference: mov.reference ?? null,
          operation_number: mov.externalMovementId,
          transaction_type: mov.direction,
          amount: mov.amount,
          balance_after: mov.balanceAfter ?? null,
          status: 'pending',
          content_hash: contentHash,
          raw_data: { ...mov.raw, provider: provider.name },
        },
        { onConflict: 'bank_account_id,content_hash', ignoreDuplicates: true }
      )
      .select('id');
    if (errTx) continue;
    if ((insertadas ?? []).length > 0) importados++;
    else duplicados++;
  }

  // 3. Saldos y estado de la sincronización.
  const cuentasProveedor = await provider.listAccounts(String(conexion.external_id));
  for (const l of ligas) {
    const cuenta = cuentasProveedor.find((c) => c.externalAccountId === String(l.external_account_id));
    if (cuenta) {
      await sb
        .from('bank_accounts')
        .update({ current_balance: cuenta.balance, updated_at: new Date().toISOString() })
        .eq('id', String(l.bank_account_id));
    }
    await sb
      .from('bank_connection_accounts')
      .update({ last_sync_at: new Date().toISOString() })
      .eq('id', String(l.id));
  }

  await sb
    .from('bank_imports')
    .update({
      rows_imported: importados,
      rows_duplicated: duplicados,
      status: 'completed',
    })
    .eq('id', importId);

  await sb
    .from('bank_connections')
    .update({ last_sync_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() })
    .eq('id', entrada.conexionId);

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'bank_sync_completed',
    entityType: 'bank_connection',
    entityId: entrada.conexionId,
    payload: {
      provider: provider.name,
      import_id: importId,
      movimientos: movimientos.length,
      importados,
      duplicados,
      desde,
      hasta: hoy,
    },
  });

  return {
    conexionId: entrada.conexionId,
    importId,
    movimientosRecibidos: movimientos.length,
    importados,
    duplicados,
    cuentasSincronizadas: ligas.length,
    desde,
    hasta: hoy,
  };
}

/** Revoca el consentimiento. A partir de aquí la sincronización falla. */
export async function revocarConexion(entrada: {
  organizationId: string;
  legalEntityId: string;
  conexionId: string;
}): Promise<void> {
  const sb = getSupabase();
  const { data: conexion } = await sb
    .from('bank_connections')
    .select('id, provider, external_id, status')
    .eq('id', entrada.conexionId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .single();
  if (!conexion) throw new Error('Conexión no encontrada.');

  const provider = resolverProveedor(String(conexion.provider) as NombreProveedorOpenBanking);
  await provider.deleteLink(String(conexion.external_id));

  const { error } = await sb
    .from('bank_connections')
    .update({ status: 'revoked', revoked_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', entrada.conexionId);
  if (error) throw new Error(`Revocando la conexión: ${error.message}`);

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'bank_connection_revoked',
    entityType: 'bank_connection',
    entityId: entrada.conexionId,
    payload: { provider: provider.name, external_id: String(conexion.external_id) },
  });
}
