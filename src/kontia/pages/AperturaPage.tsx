// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Saldos iniciales (póliza de apertura)
 * ---------------------------------------------------------------------------
 * DOS FORMAS DE ENTRADA, LA MISMA VALIDACIÓN
 *
 *   1. Pegar/importar desde CONTPAQi o Excel (código o nombre de cuenta + debe + haber).
 *   2. Capturar a mano, fila por fila.
 *
 * Nada se contabiliza si no cuadra. La pantalla muestra la diferencia exacta antes de
 * escribir, y no permite una segunda apertura: duplicaría la posición del balance.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { primerDiaMesActual } from '@/kontia/lib/periodo';
import { getSupabase } from '@/kontia/lib/supabase';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { PageHeader } from '@/kontia/components/ui/page';
import {
  buscarAperturaExistente,
  filaAjusteCuadre,
  generarPolizaApertura,
  parsearSaldosIniciales,
  validarApertura,
  type FilaApertura,
} from '@/kontia/services/contabilidad/aperturaService';
import type { CuentaContable } from '@/kontia/services/contabilidad/tipos';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

interface FilaEditable {
  accountId: string;
  debe: string;
  haber: string;
}

export function AperturaPage() {
  const { activeOrganization } = useAuth();
  const [orgId, setOrgId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [cuentas, setCuentas] = useState<CuentaContable[]>([]);
  const [filas, setFilas] = useState<FilaEditable[]>([
    { accountId: '', debe: '', haber: '' },
    { accountId: '', debe: '', haber: '' },
  ]);
  const [pegado, setPegado] = useState('');
  const [fecha, setFecha] = useState(primerDiaMesActual());
  const [existente, setExistente] = useState<{ id: string; date: string; total: number } | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [cuentaAjusteId, setCuentaAjusteId] = useState('');

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    try {
      const { activa } = await cargarEmpresasYActiva(orgActiva);
      if (!activa) return;
      setEntityId(activa);
      setOrgId(orgActiva);
      const datos = await cargarDatosContables(activa);
      setCuentas(datos.cuentas);
      setExistente(await buscarAperturaExistente(activa));
      // Fecha de migración: la guardada en la entidad o el 1 de enero de su ejercicio.
      const { data: entidadFecha } = await getSupabase()
        .from('legal_entities')
        .select('fiscal_year, migration_date')
        .eq('id', activa)
        .maybeSingle();
      if (entidadFecha) {
        const fy = Number(entidadFecha.fiscal_year ?? new Date().getFullYear());
        setFecha(entidadFecha.migration_date ? String(entidadFecha.migration_date) : `${fy}-01-01`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const filasNumericas: FilaApertura[] = useMemo(
    () =>
      filas
        .map((f) => ({
          accountId: f.accountId,
          debit: Number(String(f.debe).replace(/[$\s,]/g, '') || 0),
          credit: Number(String(f.haber).replace(/[$\s,]/g, '') || 0),
        }))
        .filter((f) => f.accountId),
    [filas]
  );

  const hayFilas = filasNumericas.length > 0;

  const validacion = useMemo(
    () => validarApertura(filasNumericas, cuentas),
    [filasNumericas, cuentas]
  );

  const actualizar = (i: number, campo: keyof FilaEditable, valor: string) => {
    setFilas((prev) => prev.map((f, j) => (j === i ? { ...f, [campo]: valor } : f)));
    setMensaje(null);
  };

  const importar = () => {
    const res = parsearSaldosIniciales(pegado, cuentas);
    const nuevas: FilaEditable[] = res.filas.map((f) => ({
      accountId: f.accountId,
      debe: f.debit ? String(f.debit) : '',
      haber: f.credit ? String(f.credit) : '',
    }));
    if (nuevas.length > 0) setFilas(nuevas);
    const avisos = [
      ...res.errores,
      ...(res.noEncontradas.length > 0
        ? [`Cuentas no encontradas en el catálogo: ${res.noEncontradas.join(', ')}`]
        : []),
      `${res.filas.length} renglón(es) reconocidos.`,
    ];
    setMensaje(avisos.join(' · '));
  };

  const descargarPlantilla = () => {
    const lineas = ['Cuenta;Descripción;Debe;Haber', ...cuentas.map((c) => `${c.code};${c.name};0.00;0.00`)];
    const blob = new Blob(['\uFEFF' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'plantilla-saldos-iniciales.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const aplicarAjuste = () => {
    if (!cuentaAjusteId) return;
    const fila = filaAjusteCuadre(validacion.diferencia, cuentaAjusteId);
    if (!fila) return;
    setFilas((prev) => [
      ...prev,
      {
        accountId: fila.accountId,
        debe: fila.debit ? String(fila.debit) : '',
        haber: fila.credit ? String(fila.credit) : '',
      },
    ]);
    setMensaje(
      `Ajuste de ${dinero(Math.abs(validacion.diferencia))} agregado a la cuenta de ajuste. Revisa y contabiliza.`
    );
  };

  const guardarFecha = async () => {
    if (!entityId) return;
    setError(null);
    const { error: e } = await getSupabase()
      .from('legal_entities')
      .update({ migration_date: fecha || null })
      .eq('id', entityId);
    if (e) { setError(`No se pudo guardar la fecha: ${e.message}`); return; }
    setMensaje(`Fecha de migración guardada: ${fecha}.`);
  };

  const contabilizar = async () => {
    if (!orgId || !entityId || !validacion.valida) return;
    setGuardando(true);
    setError(null);
    try {
      const res = await generarPolizaApertura({
        organizationId: orgId,
        legalEntityId: entityId,
        fecha,
        filas: validacion.filas,
        cuentas,
        ajusteCuentaId: cuentaAjusteId || undefined,
      });
      setMensaje(
        `Póliza de apertura #${res.entryNumber} contabilizada por ${dinero(res.totalDebe)}.`
      );
      setExistente(await buscarAperturaExistente(entityId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="max-w-5xl">
      <PageHeader
        eyebrow="Contabilizar"
        title="Saldos iniciales"
        description="Sin apertura, la balanza cuadra pero los saldos son falsos y el balance general no puede mostrar patrimonio. Esta póliza es la posición de partida."
      />

      {cargando && <p className="mt-4 font-body-sm text-on-surface-variant">Cargando…</p>}

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/25 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}
      {mensaje && (
        <div className="mt-4 p-space-sm rounded-lg bg-surface-container-high border-l-2 border-outline-variant">
          <p className="font-label-xs">{mensaje}</p>
        </div>
      )}

      {!cargando && existente && (
        <section className="mt-4 rounded-xl border border-emerald-700 bg-emerald-500/5 p-space-md">
          <p className="font-label-md font-semibold text-emerald-800">
            La apertura ya está contabilizada
          </p>
          <p className="font-body-sm mt-1">
            {existente.date} · total {dinero(existente.total)} · sólo puede existir una póliza de
            apertura por entidad.
          </p>
          <p className="font-label-xs text-on-surface-variant mt-2">
            Para corregirla, primero revierte esa póliza (no se permite una segunda: duplicaría el
            patrimonio).
          </p>
        </section>
      )}

      {!cargando && !existente && (
        <>
          <section className="mt-4 rounded-xl border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Importar desde CONTPAQi o Excel
            </p>
            <p className="font-label-xs text-on-surface-variant mt-1">
              Pega la tabla con columnas Cuenta · Descripción · Debe · Haber (también acepta CSV.
              Si usas Excel: Guardar como → CSV UTF-8).
            </p>
            <textarea
              value={pegado}
              onChange={(e) => setPegado(e.target.value)}
              rows={4}
              placeholder={'112000100000;Bancos;120000.00;0.00\n310000100000;Capital social;0.00;120000.00'}
              className="mt-2 w-full font-mono font-label-xs p-2 rounded-lg bg-surface-container-lowest border border-outline-variant"
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={importar}
                className="font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold"
              >
                Analizar
              </button>
              <button
                type="button"
                onClick={descargarPlantilla}
                className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant"
              >
                Descargar plantilla CSV
              </button>
            </div>
          </section>

          <section className="mt-4 rounded-xl border border-outline-variant overflow-hidden">
            <div className="px-space-sm py-2 bg-surface-container-high flex items-center gap-2">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant flex-1">
                Asiento de apertura
              </p>
              <label className="flex items-center gap-2 font-label-xs">
                Fecha de migración
                <input
                  type="date"
                  value={fecha}
                  onChange={(e) => setFecha(e.target.value)}
                className="px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant"
              />
              <button
                type="button"
                onClick={() => void guardarFecha()}
                className="rounded-lg border border-outline-variant px-2 py-1 font-label-xs font-semibold"
              >
                Guardar fecha
              </button>
              </label>
            </div>

            <div className="p-space-sm space-y-1">
              <p className="font-label-xs text-on-surface-variant">
                Fecha en la que generaste el balance de comprobación en tu sistema anterior. Es el
                corte único de la migración; la balanza lo usa como saldo inicial.
              </p>
              {filas.map((fila, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select
                    value={fila.accountId}
                    onChange={(e) => actualizar(i, 'accountId', e.target.value)}
                    className="font-label-xs px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant flex-1 min-w-[240px]"
                  >
                    <option value="">— cuenta —</option>
                    {cuentas.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.code} · {c.name}
                      </option>
                    ))}
                  </select>
                  <input
                    value={fila.debe}
                    onChange={(e) => actualizar(i, 'debe', e.target.value)}
                    placeholder="debe"
                    inputMode="decimal"
                    className="font-label-xs w-28 px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant text-right tabular-nums"
                  />
                  <input
                    value={fila.haber}
                    onChange={(e) => actualizar(i, 'haber', e.target.value)}
                    placeholder="haber"
                    inputMode="decimal"
                    className="font-label-xs w-28 px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant text-right tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setFilas((prev) => prev.filter((_, j) => j !== i))}
                    className="font-label-xs px-2 py-1 rounded-lg text-on-surface-variant"
                    aria-label="quitar fila"
                  >
                    quitar
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => setFilas((prev) => [...prev, { accountId: '', debe: '', haber: '' }])}
                className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant"
              >
                + agregar fila
              </button>
            </div>

            <div className="px-space-sm py-2 bg-surface-container-high flex flex-wrap items-center gap-3">
              <span className="font-label-xs">
                Debe <strong className="tabular-nums">{dinero(validacion.totalDebe)}</strong>
              </span>
              <span className="font-label-xs">
                Haber <strong className="tabular-nums">{dinero(validacion.totalHaber)}</strong>
              </span>
              <span
                className={`font-label-xs font-semibold ${
                  validacion.valida ? 'text-emerald-800' : 'text-rose-800'
                }`}
              >
                {validacion.valida
                  ? 'cuadra'
                  : `diferencia ${dinero(validacion.diferencia)}`}
              </span>
              {!validacion.valida && Math.abs(validacion.diferencia) > 0.01 && (
                <span className="font-label-xs flex flex-wrap items-center gap-2">
                  <select
                    value={cuentaAjusteId}
                    onChange={(e) => setCuentaAjusteId(e.target.value)}
                    className="px-2 py-1 rounded-lg bg-surface-container-lowest border border-outline-variant"
                    aria-label="Cuenta de ajuste del saldo inicial"
                  >
                    <option value="">— cuenta de ajuste —</option>
                    {cuentas
                      // Sólo cuentas de balance: el ajuste no puede inventar ingreso ni gasto.
                      .filter((c) => ['asset', 'liability', 'equity'].includes(String(c.accountType)))
                      // La cuenta dedicada se ofrece primero si ya existe en el catálogo.
                      .sort(
                        (a, b) =>
                          Number(b.name.includes('Compensación del saldo de inicio')) -
                          Number(a.name.includes('Compensación del saldo de inicio'))
                      )
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} · {c.name}
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!cuentaAjusteId || guardando}
                    onClick={aplicarAjuste}
                    className="px-2 py-1 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
                  >
                    Llevar la diferencia a la cuenta de ajuste
                  </button>
                </span>
              )}
              <button
                type="button"
                onClick={() => void contabilizar()}
                disabled={!validacion.valida || guardando}
                className="ml-auto font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold disabled:opacity-40"
              >
                {guardando ? 'Contabilizando…' : 'Contabilizar apertura'}
              </button>
            </div>
          </section>

          {hayFilas && validacion.errores.length > 0 && (
            <ul className="mt-2 space-y-1">
              {validacion.errores.map((e, i) => (
                <li key={i} className="font-label-xs text-rose-800">
                  {e.fila > 0 ? `Fila ${e.fila}: ` : ''}
                  {e.mensaje}
                </li>
              ))}
            </ul>
          )}
          {validacion.advertencias.length > 0 && (
            <ul className="mt-2 space-y-1">
              {validacion.advertencias.map((a, i) => (
                <li key={i} className="font-label-xs text-amber-800">
                  {a}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
