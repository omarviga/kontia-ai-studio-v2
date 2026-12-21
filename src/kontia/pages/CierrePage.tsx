import {Link} from 'react-router-dom';
/**
 * KONTIA — Cierre de período
 * ---------------------------------------------------------------------------
 * POR QUÉ ES UNA PANTALLA Y NO UN BOTÓN EN LA BALANZA
 *
 * Cerrar un período genera una póliza, materializa saldos, bloquea el período e impide
 * cambios retroactivos. No es una acción rápida: es un cierre contable. Por eso checklist,
 * confirmación explícita y el estado visible de cada verificación antes de pulsar.
 *
 * LA PANTALLA NO ES LA AUTORIDAD
 *
 * La función SQL vuelve a validar dentro de la transacción. El checklist aquí existe para que
 * el usuario vea QUÉ falta antes de confirmar, no para sustituir la validación.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  autocerrarPeriodosVacios,
  cerrarPeriodo,
  listarPeriodos,
  reabrirPeriodo,
  verificarCierre,
  type ItemChecklist,
  type PeriodoFiscal,
} from '@/kontia/services/contabilidad/cierreService';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const etiqueta = (p: { anio: number; mes: number }) =>
  `${String(p.mes).padStart(2, '0')}/${p.anio}`;

export function CierrePage() {
  const { activeOrganization } = useAuth();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [periodos, setPeriodos] = useState<PeriodoFiscal[]>([]);
  const [seleccionado, setSeleccionado] = useState<string>('');
  const [checklist, setChecklist] = useState<ItemChecklist[]>([]);
  const [puedeCerrar, setPuedeCerrar] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exito, setExito] = useState<string | null>(null);

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    try {
      const { activa } = await cargarEmpresasYActiva(orgActiva);
      if (!activa) return;
      setEntityId(activa);
      setOrgId(orgActiva);
      const lista = await listarPeriodos(activa);
      setPeriodos(lista);
      // Por defecto: el primer período abierto con pólizas; si no, el primero abierto.
      const candidato =
        lista.find((p) => p.status !== 'closed' && p.polizas > 0) ??
        lista.find((p) => p.status !== 'closed') ??
        lista[0];
      if (candidato) setSeleccionado(candidato.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const periodo = useMemo(
    () => periodos.find((p) => p.id === seleccionado) ?? null,
    [periodos, seleccionado]
  );

  useEffect(() => {
    if (!entityId || !periodo) return;
    let vigente = true;
    void (async () => {
      const verif = await verificarCierre({ legalEntityId: entityId, periodo });
      if (!vigente) return;
      setChecklist(verif.items);
      setPuedeCerrar(verif.puedeCerrar);
    })();
    return () => {
      vigente = false;
    };
  }, [entityId, periodo]);

  const ejecutar = async (accion: 'cerrar' | 'reabrir') => {
    if (!orgId || !entityId || !periodo) return;
    const nombre = etiqueta(periodo);
    const texto =
      accion === 'cerrar'
        ? `¿Cerrar ${nombre}? Se generará la póliza de cierre, se materializarán los saldos del siguiente período y el período quedará bloqueado.`
        : `¿Reabrir ${nombre}? Se revertirá la póliza de cierre y se eliminarán los saldos iniciales materializados.`;
    if (!window.confirm(texto)) return;
    setOcupado(true);
    setError(null);
    setExito(null);
    try {
      if (accion === 'cerrar') {
        const res = await cerrarPeriodo({ organizationId: orgId, legalEntityId: entityId, periodoId: periodo.id });
        setExito(
          `${nombre} cerrado · utilidad ${dinero(Number(res.utilidad))} · ` +
            `saldos materializados: ${res.saldos_materializados}` +
            (res.poliza_cierre_numero ? ` · póliza de cierre #${res.poliza_cierre_numero}` : '') +
            ((res.periodos_autocerrados?.length ?? 0) > 0
              ? ` · ${res.periodos_autocerrados.length} período(s) vacío(s) autocerrado(s)`
              : '')
        );
      } else {
        const res = await reabrirPeriodo({ organizationId: orgId, legalEntityId: entityId, periodoId: periodo.id });
        setExito(`${nombre} reabierto · pólizas de cierre revertidas: ${res.polizas_cierre_revertidas}`);
      }
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(false);
    }
  };

  const autocerrar = async () => {
    if (!orgId || !entityId) return;
    const abierto = periodos.find((p) => p.status !== 'closed' && p.polizas > 0);
    if (!abierto) return;
    if (!window.confirm(`¿Cerrar los períodos vacíos anteriores a ${etiqueta(abierto)}?`)) return;
    setOcupado(true);
    try {
      const res = await autocerrarPeriodosVacios({
        organizationId: orgId,
        legalEntityId: entityId,
        hastaAnio: abierto.anio,
        hastaMes: abierto.mes,
      });
      setExito(`Autocierre: ${res.total} período(s) vacío(s) cerrado(s)`);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(false);
    }
  };

  const cerrados = periodos.filter((p) => p.status === 'closed').length;

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Cierre de período</h1>
          <Link className="underline" to="/contabilidad/diagnostico-cierre">Consultar diagnóstico mensual y pendientes</Link>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Cerrar genera la póliza de cierre, materializa los saldos del siguiente período y
            bloquea el período. Sin cierre, una póliza puede cambiar retroactivamente un balance
            ya emitido.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void autocerrar()}
          disabled={ocupado || cargando}
          className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
        >
          Autocerrar períodos vacíos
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

      <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
        {[
          { etiqueta: 'Períodos', valor: String(periodos.length) },
          { etiqueta: 'Abiertos', valor: String(periodos.filter((p) => p.status !== 'closed').length) },
          { etiqueta: 'Cerrados', valor: String(cerrados) },
          { etiqueta: 'En el período', valor: periodo ? `${periodo.polizas} póliza(s)` : '—' },
        ].map((c) => (
          <div key={c.etiqueta} className="p-space-sm rounded-xl border border-outline-variant bg-surface-container-lowest">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
          </div>
        ))}
      </div>

      {cargando && <p className="mt-4 font-body-sm text-on-surface-variant">Cargando períodos…</p>}

      {!cargando && (
        <div className="mt-4 grid md:grid-cols-[280px_1fr] gap-space-sm">
          <section className="rounded-xl border border-outline-variant overflow-hidden">
            <p className="px-space-sm py-2 bg-surface-container-high font-label-xs uppercase tracking-wider text-on-surface-variant">
              Períodos con actividad
            </p>
            <div className="max-h-[26rem] overflow-y-auto divide-y divide-outline-variant">
              {periodos
                // Sólo períodos con actividad o el seleccionado: los vacíos autocerrados serían
                // 39 filas de «0 pólizas» que no ayudan a decidir nada.
                .filter((p) => p.polizas > 0 || p.id === seleccionado)
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSeleccionado(p.id)}
                    className={`w-full px-space-sm py-1.5 flex items-center gap-2 text-left ${
                      p.id === seleccionado ? 'bg-primary/15' : ''
                    }`}
                  >
                    <span className="font-mono font-label-xs w-16">{etiqueta(p)}</span>
                    <span className="font-label-xs text-on-surface-variant flex-1">
                      {p.polizas} póliza(s)
                    </span>
                    <span
                      className={`font-label-xs px-2 py-0.5 rounded-full ${
                        p.status === 'closed'
                          ? 'bg-surface-container-high text-on-surface-variant'
                          : 'bg-emerald-500/15 text-emerald-800'
                      }`}
                    >
                      {p.status === 'closed' ? 'cerrado' : 'abierto'}
                    </span>
                  </button>
                ))}
            </div>
            {cerrados > 0 && (
              <p className="px-space-sm py-2 font-label-xs text-on-surface-variant">
                {cerrados} período(s) vacío(s) cerrado(s) — ocultos aquí; suman al conteo.
              </p>
            )}
          </section>

          <section className="rounded-xl border border-outline-variant p-space-sm">
            {!periodo && (
              <p className="font-body-sm text-on-surface-variant">Selecciona un período.</p>
            )}
            {periodo && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-label-md font-semibold">
                    {etiqueta(periodo)} · {periodo.status === 'closed' ? 'cerrado' : 'abierto'}
                  </p>
                  {periodo.status === 'closed' ? (
                    <button
                      type="button"
                      onClick={() => void ejecutar('reabrir')}
                      disabled={ocupado}
                      className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
                    >
                      {ocupado ? 'Procesando…' : 'Reabrir período'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void ejecutar('cerrar')}
                      disabled={ocupado || !puedeCerrar}
                      className="font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-40"
                    >
                      {ocupado ? 'Procesando…' : 'Cerrar período'}
                    </button>
                  )}
                </div>

                <ul className="mt-3 space-y-1.5">
                  {checklist.map((i) => (
                    <li key={i.clave} className="flex gap-2">
                      <span
                        className={`font-label-xs mt-0.5 ${
                          i.ok ? 'text-emerald-800' : 'text-rose-800'
                        }`}
                      >
                        {i.ok ? 'OK' : 'NO'}
                      </span>
                      <div>
                        <p className="font-label-xs font-semibold">{i.titulo}</p>
                        <p className="font-label-xs text-on-surface-variant">{i.detalle}</p>
                      </div>
                    </li>
                  ))}
                </ul>

                {periodo.status !== 'closed' && !puedeCerrar && (
                  <p className="mt-3 font-label-xs text-amber-800">
                    Resuelve los puntos marcados «NO» para habilitar el cierre.
                  </p>
                )}
                {periodo.status === 'closed' && (
                  <p className="mt-3 font-label-xs text-on-surface-variant">
                    Reabrir sólo es posible si el período siguiente no tiene pólizas. La póliza de
                    cierre se revierte (no se borra): el rastro queda.
                  </p>
                )}
              </>
            )}
          </section>
        </div>
      )}

      <p className="mt-4 font-label-xs text-on-surface-variant">
        El cierre es una sola transacción en la base: si una de las cuatro operaciones falla, se
        revierten todas. La auditoría registra <code>period_closed</code>,{' '}
        <code>period_reopened</code> y <code>period_auto_closed</code>.
      </p>
    </div>
  );
}
