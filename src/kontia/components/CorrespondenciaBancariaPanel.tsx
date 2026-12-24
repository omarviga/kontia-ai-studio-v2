// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Correspondencia bancaria-contable (panel de configuración)
 * ---------------------------------------------------------------------------
 * Panel para /cuentas: vincula cada cuenta bancaria con su cuenta contable de
 * Bancos (`bank_account_links`, migración 0169). Sin este vínculo el motor de
 * conciliación NO genera pólizas de cobro/pago: `buildProposedJournalEntry`
 * lanza «Sin correspondencia bancaria-contable...» y el match queda en
 * `polizasSinCuenta` (eso es lo que pasó en ene 2026 con la comercializadora:
 * 168 matches confirmados, 0 pólizas).
 *
 * POR QUÉ ESTE PANEL EXISTE (hueco, no bug de código roto): la configuración
 * de la empresa («Cuentas por defecto») guarda 8 tipos de operación en
 * `cuenta_por_defecto` (gasto_general, ingresos, iva_acreditable,
 * iva_trasladado, proveedores, clientes, retencion_isr, retencion_iva) y el
 * motor de conciliación NUNCA la lee; la correspondencia bancaria vive en
 * otra tabla (`bank_account_links`) que hasta ahora no tenía ninguna
 * superficie de configuración en la app. Este panel es esa superficie.
 *
 * El guardado usa la RPC `vincular_cuenta_bancaria` (atómica, con CAS por
 * `expectedLinkId`): cierra el vínculo vigente si lo hay y crea el nuevo.
 * El desplegable solo ofrece cuentas de ACTIVO del catálogo de la entidad
 * (una cuenta bancaria es un activo; no se inventa ninguna cuenta).
 */
import { useCallback, useEffect, useState } from 'react';
import {
  correspondenciaActiva,
  inicializarCuentasBancoCatalogo,
  listarCuentasActivoCatalogo,
  vincularCuentaBancaria,
  type CuentaActivoBanco,
  type VinculoBancario,
} from '@/kontia/services/contabilidad/correspondenciaBancaria';
import type { BankAccount } from '@/kontia/types/kontia';
import { Alert } from '@/kontia/components/ui/alert';
import { Button } from '@/kontia/components/ui/button';
import { LoadingState } from '@/kontia/components/ui/loading';
import { notificarActualizacionBancos } from '@/kontia/hooks/useBankRealtimeSync';

export function CorrespondenciaBancariaPanel({
  organizationId,
  legalEntityId,
  bankAccounts,
}: {
  organizationId: string;
  legalEntityId: string;
  bankAccounts: BankAccount[];
}) {
  const [loading, setLoading] = useState(true);
  const [inicializando, setInicializando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vinculos, setVinculos] = useState<VinculoBancario[]>([]);
  const [cuentasActivo, setCuentasActivo] = useState<CuentaActivoBanco[]>([]);
  const [inactivasCount, setInactivasCount] = useState(0);
  const [seleccion, setSeleccion] = useState<Record<string, string>>({});
  const [guardando, setGuardando] = useState<Record<string, boolean>>({});
  const [mensaje, setMensaje] = useState<{ texto: string; tono: 'success' | 'error' } | null>(null);

  const cargar = useCallback(async () => {
    setLoading(true);
    setError(null);
    setMensaje(null);
    try {
      const [v, catalogo] = await Promise.all([
        correspondenciaActiva(legalEntityId),
        listarCuentasActivoCatalogo(organizationId, legalEntityId),
      ]);
      setVinculos(v);
      setCuentasActivo(catalogo.cuentas);
      setInactivasCount(catalogo.inactivasCount);
      const inicial: Record<string, string> = {};
      for (const link of v) inicial[link.bankAccountId] = link.accountId;
      setSeleccion(inicial);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const vinculoPorCuenta = new Map(vinculos.map((v) => [v.bankAccountId, v]));

  async function inicializarCatalogo() {
    setInicializando(true);
    setMensaje(null);
    try {
      const primera = bankAccounts[0];
      const etiqueta = primera ? `${primera.bank_name} ${primera.account_number}` : undefined;
      const res = await inicializarCuentasBancoCatalogo({
        organizationId,
        legalEntityId,
        ...(etiqueta ? { bankAccountLabel: etiqueta } : {}),
      });
      setCuentasActivo(res.cuentas);
      setInactivasCount(res.inactivasCount);
      if (res.cuentaSugeridaId) {
        setSeleccion((prev) => {
          const next = { ...prev };
          for (const b of bankAccounts) {
            if (!next[b.id]) next[b.id] = res.cuentaSugeridaId!;
          }
          return next;
        });
      }
      setMensaje({
        texto: 'Catálogo base y cuenta de Bancos (102.01) listos. Ya puedes guardar el vínculo de cada cuenta.',
        tono: 'success',
      });
    } catch (e) {
      setMensaje({
        texto: `No se pudo inicializar el catálogo: ${e instanceof Error ? e.message : String(e)}`,
        tono: 'error',
      });
    } finally {
      setInicializando(false);
    }
  }

  async function guardar(bankAccountId: string) {
    const accountId = seleccion[bankAccountId];
    if (!accountId) return;
    const actual = vinculoPorCuenta.get(bankAccountId);
    if (actual && actual.accountId === accountId) {
      setMensaje({ texto: 'Esa cuenta ya está vinculada.', tono: 'success' });
      return;
    }
    setGuardando((prev) => ({ ...prev, [bankAccountId]: true }));
    setMensaje(null);
    try {
      const res = await vincularCuentaBancaria({
        organizationId,
        legalEntityId,
        bankAccountId,
        accountId,
        motivo: actual ? 'Cambio de correspondencia bancaria-contable' : 'Vinculación inicial bancaria-contable',
        expectedLinkId: actual?.id,
      });
      setMensaje({
        texto: res.yaVinculado
          ? 'La cuenta ya estaba vinculada a esa cuenta contable.'
          : 'Correspondencia guardada. El motor ya puede generar pólizas de cobro/pago para esta cuenta.',
        tono: 'success',
      });
      notificarActualizacionBancos({
        organizationId,
        legalEntityId,
        bankAccountId,
        motivo: 'vinculo_contable_guardado',
      });
      await cargar();
    } catch (e) {
      setMensaje({
        texto: `No se pudo guardar: ${e instanceof Error ? e.message : String(e)}`,
        tono: 'error',
      });
    } finally {
      setGuardando((prev) => ({ ...prev, [bankAccountId]: false }));
    }
  }

  if (loading) return <LoadingState label="Cargando correspondencia bancaria…" />;

  if (error) {
    return (
      <Alert
        tone="danger"
        title="No se pudo cargar la correspondencia bancaria"
        action={
          <Button variant="secondary" size="sm" onClick={() => void cargar()}>
            Reintentar
          </Button>
        }
      >
        {error} — El resto de la página sigue funcionando; la conciliación no
        generará pólizas de cobro/pago hasta vincular las cuentas.
      </Alert>
    );
  }

  return (
    <section aria-label="Correspondencia bancaria-contable" className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <h2 className="font-label-md font-semibold text-on-surface">Correspondencia bancaria-contable</h2>
      <p className="mt-1 font-body-sm text-on-surface-variant">
        Cada cuenta bancaria debe tener su cuenta contable de Bancos. Sin este
        vínculo, el motor de conciliación encuentra los matches pero NO genera
        las pólizas de cobro/pago (los movimientos quedan conciliados sin
        contabilizar). El cambio aplica a los movimientos a partir de la fecha
        de vinculación; los ya conciliados sin póliza se generan con el script
        de regularización.
      </p>

      {mensaje && (
        <div className="mt-3">
          <Alert tone={mensaje.tono === 'success' ? 'success' : 'danger'}>{mensaje.texto}</Alert>
        </div>
      )}

      {cuentasActivo.length === 0 && (
        <div className="mt-3">
          <Alert
            tone="warning"
            title={
              inactivasCount > 0
                ? `Hay ${inactivasCount} cuenta(s) de activo inactivas en el catálogo`
                : 'No hay cuentas de activo en el catálogo de esta empresa'
            }
            action={
              <Button
                variant="primary"
                size="sm"
                disabled={inicializando}
                onClick={() => void inicializarCatalogo()}
              >
                {inicializando ? 'Creando…' : 'Crear catálogo base y cuenta de Bancos'}
              </Button>
            }
          >
            Inicializa las cuentas estándar (incluida Bancos 102.01) para poder vincular tus
            cuentas bancarias y generar pólizas.
          </Alert>
        </div>
      )}

      {bankAccounts.length === 0 ? (
        <p className="mt-3 font-body-sm text-on-surface-variant">
          No hay cuentas bancarias registradas para esta entidad.
        </p>
      ) : (
        <table className="mt-3 w-full border-collapse font-body-sm">
          <thead>
            <tr className="text-left font-label-sm text-on-surface-variant">
              <th className="border-b border-outline-variant py-2 pr-2">Cuenta bancaria</th>
              <th className="border-b border-outline-variant py-2 pr-2">Cuenta contable vinculada</th>
              <th className="border-b border-outline-variant py-2">Cambiar</th>
            </tr>
          </thead>
          <tbody>
            {bankAccounts.map((banco) => {
              const vinculo = vinculoPorCuenta.get(banco.id);
              const elegido = seleccion[banco.id] ?? '';
              return (
                <tr key={banco.id} className="align-top">
                  <td className="border-b border-outline-variant py-2 pr-2">
                    <span className="font-semibold text-on-surface">{banco.bank_name}</span>
                    <br />
                    <span className="text-on-surface-variant">
                      · {banco.account_number} · {banco.currency}
                    </span>
                  </td>
                  <td className="border-b border-outline-variant py-2 pr-2">
                    {vinculo ? (
                      <span>
                        {vinculo.accountCode} · {vinculo.accountName}
                        <br />
                        <span className="text-on-surface-variant">vigente desde {vinculo.validFrom}</span>
                      </span>
                    ) : (
                      <span className="font-semibold text-on-error-container">
                        Sin vincular — el motor no podrá generar pólizas de cobro/pago para esta cuenta.
                      </span>
                    )}
                  </td>
                  <td className="border-b border-outline-variant py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`Cuenta contable para ${banco.bank_name} ${banco.account_number}`}
                        value={elegido}
                        onChange={(e) =>
                          setSeleccion((prev) => ({ ...prev, [banco.id]: e.target.value }))
                        }
                        className="h-8 min-w-56 rounded-lg border border-outline-variant bg-surface px-2 font-body-sm text-on-surface"
                      >
                        <option value="">— Elegir cuenta contable —</option>
                        {cuentasActivo.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.code} · {c.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!elegido || guardando[banco.id] === true || elegido === vinculo?.accountId}
                        onClick={() => void guardar(banco.id)}
                      >
                        {guardando[banco.id] ? 'Guardando…' : vinculo ? 'Cambiar vínculo' : 'Vincular'}
                      </Button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
