/**
 * KONTIA — Open Banking (conexiones bancarias)
 * ---------------------------------------------------------------------------
 * QUÉ MUESTRA
 *
 *  - Conexiones con su estado (activa / revocada), cuentas ligadas, saldo y última sincronización.
 *  - Conectar (sandbox hoy; Belvo cuando existan credenciales), sincronizar y revocar.
 *
 * LO QUE EL USUARIO DEBE ENTENDER
 *
 * Revocar el consentimiento **detiene** la sincronización: no es un botón de "desconectar" visual,
 * es un corte real. Y eliminar una conexión no borra los movimientos ya importados: éstos viven en
 * `bank_transactions` y siguen siendo parte del libro.
 */
import { useCallback, useEffect, useState } from 'react';
import { cargarEntidadActiva } from '@/kontia/lib/activeEntity';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  conectarBanco,
  listarConexiones,
  revocarConexion,
  sincronizarConexion,
  type ConexionBancaria,
} from '@/kontia/services/openbanking/openBankingService';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const fechaHora = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca';

export function OpenBankingPage() {
  const { activeOrganization } = useAuth();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [entity, setEntity] = useState<{ id: string; rfc: string; legalName: string } | null>(null);
  const [conexiones, setConexiones] = useState<ConexionBancaria[]>([]);
  const [cargando, setCargando] = useState(true);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exito, setExito] = useState<string | null>(null);

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
      const entidad = entities.find((e) => e.id === activa) ?? null;
      if (!entidad) return;
      setOrgId(orgActiva);
      setEntity({
        id: entidad.id,
        rfc: entidad.rfc,
        legalName: entidad.legal_name ?? '',
      });
      setConexiones(await listarConexiones(entidad.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const conectar = async () => {
    if (!orgId || !entity) return;
    setOcupado('conectar');
    setError(null);
    setExito(null);
    try {
      const res = await conectarBanco({
        organizationId: orgId,
        legalEntityId: entity.id,
        rfc: entity.rfc,
        legalName: entity.legalName,
      });
      setExito(`Conexión creada (${res.provider}) · ${res.cuentasLigadas} cuenta(s) ligada(s)`);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(null);
    }
  };

  const sincronizar = async (c: ConexionBancaria) => {
    if (!orgId || !entity) return;
    setOcupado(c.id);
    setError(null);
    setExito(null);
    try {
      const res = await sincronizarConexion({
        organizationId: orgId,
        legalEntityId: entity.id,
        conexionId: c.id,
      });
      setExito(
        `Sincronizado: ${res.importados} movimiento(s) nuevo(s) · ` +
          `${res.duplicados} duplicado(s) omitido(s) · ${res.cuentasSincronizadas} cuenta(s)`
      );
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(null);
    }
  };

  const revocar = async (c: ConexionBancaria) => {
    if (!orgId || !entity) return;
    if (
      !window.confirm(
        `¿Revocar el consentimiento de ${c.displayName}? La sincronización se detiene y no se ` +
          'puede reactivar sin volver a conectar. Los movimientos ya importados se conservan.'
      )
    ) {
      return;
    }
    setOcupado(c.id);
    setError(null);
    setExito(null);
    try {
      await revocarConexion({ organizationId: orgId, legalEntityId: entity.id, conexionId: c.id });
      setExito('Consentimiento revocado. La conexión ya no puede sincronizar.');
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Open Banking</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Conexiones bancarias con consentimiento. Los movimientos sincronizados entran a la
            conciliación como cualquier extracto.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void conectar()}
          disabled={ocupado !== null || cargando}
          className="font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-40"
        >
          {ocupado === 'conectar' ? 'Conectando…' : 'Conectar banco (sandbox)'}
        </button>
      </div>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/25 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}
      {exito && (
        <div className="mt-4 p-space-sm rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600">
          <p className="font-label-xs text-emerald-800">{exito}</p>
        </div>
      )}

      <div className="mt-4 rounded-xl border border-amber-700 bg-amber-500/10 p-space-sm">
        <p className="font-label-xs text-amber-800">
          Modo sandbox: los datos son simulados y deterministas. Belvo se habilita cuando existan
          sus credenciales (<code>BELVO_SECRET_ID</code> / <code>BELVO_SECRET_PASSWORD</code>).
        </p>
      </div>

      {cargando && <p className="mt-4 font-body-sm text-on-surface-variant">Cargando…</p>}

      {!cargando && conexiones.length === 0 && (
        <p className="mt-4 font-body-sm text-on-surface-variant">
          No hay conexiones. «Conectar banco» crea una conexión sandbox con dos cuentas y seis
          movimientos para probar el flujo completo.
        </p>
      )}

      <div className="mt-4 space-y-space-sm">
        {conexiones.map((c) => (
          <section
            key={c.id}
            className="rounded-xl border border-outline-variant bg-surface-container-lowest overflow-hidden"
          >
            <div className="px-space-sm py-2 bg-surface-container-high flex flex-wrap items-center gap-2">
              <span className="font-label-xs font-semibold flex-1">{c.displayName}</span>
              <span
                className={`font-label-xs px-2 py-0.5 rounded-full ${
                  c.status === 'active'
                    ? 'bg-emerald-500/15 text-emerald-800'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                {c.status === 'active' ? 'activa' : c.status}
              </span>
              <span className="font-label-xs text-on-surface-variant">
                última sincronización: {fechaHora(c.lastSyncAt)}
              </span>
              {c.status === 'active' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void sincronizar(c)}
                    disabled={ocupado !== null}
                    className="font-label-xs px-3 py-1 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-40"
                  >
                    {ocupado === c.id ? 'Sincronizando…' : 'Sincronizar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void revocar(c)}
                    disabled={ocupado !== null}
                    className="font-label-xs px-3 py-1 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
                  >
                    Revocar
                  </button>
                </>
              ) : (
                <span className="font-label-xs text-on-surface-variant">
                  revocada el {fechaHora(c.revokedAt)}
                </span>
              )}
            </div>

            <ul className="divide-y divide-outline-variant/50">
              {c.cuentas.map((cuenta) => (
                <li key={cuenta.id} className="px-space-sm py-1.5 flex flex-wrap items-center gap-2">
                  <span className="font-mono font-label-xs w-40">{cuenta.accountNumber}</span>
                  <span className="font-label-xs flex-1">{cuenta.bankName}</span>
                  <span className="font-label-xs text-on-surface-variant">{cuenta.currency}</span>
                  <span className="font-label-xs tabular-nums font-semibold">
                    {dinero(cuenta.balance)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      {conexiones.length > 0 && (
        <p className="mt-4 font-label-xs text-on-surface-variant">
          Los movimientos sincronizados quedan en estado «pendiente» dentro de la conciliación.
          Revocar no borra lo importado: el libro conserva lo que ya entró.
        </p>
      )}
    </div>
  );
}
