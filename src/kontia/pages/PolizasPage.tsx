/**
 * KONTIA — Pólizas contables
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE ESTA PANTALLA
 *
 * El cruce de nómina une recibos → dispersión → banco. Falta el lado contable: la PÓLIZA.
 * Sin ella no se puede responder la pregunta que un contador hace primero:
 *
 *   «¿Lo que dice la contabilidad coincide con lo que dicen los recibos y el banco?»
 *
 * La póliza trae el dato clave: cuánto quedó **por pagar por SPEI**. Si ese importe no
 * coincide con la suma de los recibos del periodo, hay una diferencia que ningún reporte
 * mostraba junta.
 *
 * CASO REAL
 *
 * «Provisión Nómina Abril 2024»: Sueldos x Pagar SPEI $64,573.20.
 * Recibos de abril: $116,235.20. La contabilidad registra $51,662.00 MENOS.
 *
 * La póliza NO se juzga: se importa, se valida que cuadre y se muestra la diferencia. La
 * atribución (finiquito, ajuste, periodo distinto) es del contador.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  cruzarPolizaConNomina,
  eliminarPoliza,
  importarPoliza,
  listarPolizas,
  movimientosDePoliza,
  type CruceNominaPoliza,
  type PolizaListada,
} from '@/kontia/services/polizaService';
import {
  contabilizarPolizaImportada,
  type CuentaFaltante,
} from '@/kontia/services/posteoService';
import type { MovimientoPoliza } from '@/kontia/services/polizaContpaqi';
import { PageHeader } from '@/kontia/components/ui/page';

const dinero = (n: number | null | undefined) =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const fechaCorta = (iso: string | null) => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

export function PolizasPage() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const fileRef = useRef<HTMLInputElement>(null);

  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [polizas, setPolizas] = useState<PolizaListada[]>([]);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [movimientos, setMovimientos] = useState<MovimientoPoliza[]>([]);
  const [cruce, setCruce] = useState<CruceNominaPoliza | null>(null);
  const [importando, setImportando] = useState(false);
  const [contabilizando, setContabilizando] = useState<string | null>(null);
  const [totalCuentasCatalogo, setTotalCuentasCatalogo] = useState<number | null>(null);

  const orgActiva = activeOrganization?.id ?? null;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
      const entidad =
        (activeLegalEntityId && entities.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : null) ?? activa;
      setLegalEntityId(entidad);
      setOrgId(orgActiva);
      setPolizas(entidad ? await listarPolizas(entidad) : []);
      if (entidad) {
        const { count } = await getSupabase()
          .from('chart_of_accounts')
          .select('id', { count: 'exact', head: true })
          .eq('legal_entity_id', entidad);
        setTotalCuentasCatalogo(typeof count === 'number' ? count : 0);
      } else {
        setTotalCuentasCatalogo(null);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva, activeLegalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const importar = async (file: File) => {
    if (!orgId || !legalEntityId) return;
    setImportando(true);
    setError(null);
    setAviso(null);
    try {
      const contenido = await file.text();
      const res = await importarPoliza({
        organizationId: orgId,
        legalEntityId,
        contenido,
        source: file.name || 'contpaqi',
      });
      setAviso(
        `Póliza ${res.fecha} · ${res.movimientos} movimiento(s) · ` +
          (res.cuadra ? 'cuadra' : `NO cuadra (diferencia ${dinero(res.diferencia)})`) +
          (res.creada ? '' : ' · actualizada')
      );
      if (fileRef.current) fileRef.current.value = '';
      await cargar();
      setAbierta(res.id);
      setMovimientos(await movimientosDePoliza(res.id));
      setCruce(await cruzarPolizaConNomina({ polizaId: res.id }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setImportando(false);
    }
  };

  const ver = async (id: string) => {
    if (abierta === id) {
      setAbierta(null);
      setMovimientos([]);
      setCruce(null);
      return;
    }
    setAbierta(id);
    setMovimientos(await movimientosDePoliza(id));
    try {
      setCruce(await cruzarPolizaConNomina({ polizaId: id }));
    } catch {
      setCruce(null);
    }
  };

  const borrar = async (id: string) => {
    setError(null);
    try {
      await eliminarPoliza(id);
      setAviso('Póliza eliminada.');
      if (abierta === id) {
        setAbierta(null);
        setMovimientos([]);
        setCruce(null);
      }
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  /**
   * Contabiliza la póliza importada: crea el asiento (catálogo + período fiscal) y lo postea.
   * Si faltan cuentas, el servicio devuelve la lista exacta y se pregunta ANTES de crearlas:
   * crear cuentas contables es una decisión del contador, no un efecto colateral.
   */
  const contabilizar = async (id: string) => {
    setError(null);
    setAviso(null);
    setContabilizando(id);
    const exito = (asiento: number, partidas: number, total: number) =>
      setAviso(
        `Póliza contabilizada: asiento #${asiento} · ${partidas} partida(s) · ${dinero(total)}. ` +
          'Ya entra en balanza, estado de resultados y cierre.'
      );
    try {
      const res = await contabilizarPolizaImportada({ polizaId: id });
      exito(res.entry_number, res.lineas, res.total_debe);
      await cargar();
    } catch (e) {
      const err = e as Error & { cuentas?: CuentaFaltante[] };
      if (err.cuentas && err.cuentas.length > 0) {
        const lista = err.cuentas
          .map((c) => `· ${c.codigo} — ${c.nombre} (${c.tipo_inferido})`)
          .join('\n');
        const crear = window.confirm(
          `Faltan ${err.cuentas.length} cuenta(s) en el catálogo contable:\n\n${lista}\n\n` +
            '¿Crearlas en el catálogo (tipo inferido del primer dígito) y contabilizar?'
        );
        if (!crear) {
          setError(err.message);
          return;
        }
        try {
          const res = await contabilizarPolizaImportada({
            polizaId: id,
            crearCuentasFaltantes: true,
          });
          exito(res.entry_number, res.lineas, res.total_debe);
          await cargar();
        } catch (e2) {
          setError((e2 as Error).message);
        }
      } else {
        setError(err.message);
      }
    } finally {
      setContabilizando(null);
    }
  };

  const descuadradas = polizas.filter((p) => !p.cuadra).length;
  const contabilizadas = polizas.filter((p) => p.journal_entry_id !== null).length;

  return (
    <div className="max-w-6xl">
      <PageHeader
        eyebrow="Contabilizar"
        title="Pólizas contables"
        description={
          <>
            La póliza dice a qué cuenta fue cada cargo y cuánto quedó por pagar. Aquí se valida
            que cuadre, se cruza contra los recibos de nómina del mismo periodo y se{' '}
            <strong>contabiliza</strong>: sin asiento, la balanza y el cierre no la ven.
          </>
        }
      />

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/40 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}
      {aviso && (
        <div className="mt-4 p-space-sm rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600">
          <p className="font-label-xs text-emerald-800">{aviso}</p>
        </div>
      )}

      {totalCuentasCatalogo !== null && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 font-label-xs">
          <span>
            Catálogo contable de la entidad activa:{' '}
            <strong className="tabular-nums">{totalCuentasCatalogo}</strong> cuenta(s).
          </span>
          <Link to="/contabilidad/catalogo" className="font-semibold text-primary underline">
            {totalCuentasCatalogo === 0 ? 'Cargar catálogo SAT (Anexo 24)' : 'Administrar catálogo'}
          </Link>
        </div>
      )}

      <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
        {[
          { etiqueta: 'Pólizas', valor: String(polizas.length), detalle: 'importadas' },
          {
            etiqueta: 'Contabilizadas',
            valor: String(contabilizadas),
            detalle: contabilizadas === polizas.length ? 'todas' : `${polizas.length - contabilizadas} pendientes`,
          },
          {
            etiqueta: 'Descuadradas',
            valor: String(descuadradas),
            detalle: descuadradas > 0 ? 'revisar' : 'ninguna',
            alerta: descuadradas > 0,
          },
          {
            etiqueta: 'Movimientos',
            valor: String(polizas.reduce((a, p) => a + p.movimientos, 0)),
            detalle: 'líneas contables',
          },
        ].map((c) => (
          <div
            key={c.etiqueta}
            className={`p-space-sm rounded-xl border ${
              c.alerta
                ? 'border-amber-700 bg-amber-500/5'
                : 'border-outline-variant bg-surface-container-lowest'
            }`}
          >
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
            <p className="font-label-xs text-on-surface-variant mt-0.5">{c.detalle}</p>
          </div>
        ))}
      </div>

      <section className="mt-6 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-md font-semibold">Importar póliza</p>
        <p className="font-label-xs text-on-surface-variant mt-1">
          Layout de CONTPAQi: cabecera <code className="font-mono">P</code> con fecha,
          concepto entre comillas y movimientos <code className="font-mono">M</code> con
          cuenta, debe y haber. Una póliza por archivo.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.pol,.csv,text/plain"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void importar(f);
            }}
            className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
          />
          {importando && (
            <span className="font-label-xs text-on-surface-variant">Importando…</span>
          )}
        </div>
      </section>

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="px-space-sm py-2 bg-surface-container-high flex items-center justify-between">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Pólizas importadas
          </p>
          <p className="font-label-xs text-on-surface-variant">{polizas.length}</p>
        </div>

        {cargando && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        )}
        {!cargando && polizas.length === 0 && (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin pólizas todavía. Exporta la póliza de nómina del mes desde tu sistema
            contable y súbela aquí.
          </p>
        )}

        <div className="divide-y divide-outline-variant">
          {polizas.map((p) => (
            <div key={p.id}>
              <div className="px-space-sm py-2 flex flex-wrap items-center gap-2">
                <span className="font-label-xs text-on-surface-variant tabular-nums">
                  {fechaCorta(p.fecha)}
                </span>
                {p.folio && (
                  <span className="font-label-xs px-1.5 py-0.5 rounded bg-surface-container-high text-on-surface-variant">
                    folio {p.folio}
                  </span>
                )}
                <span className="font-body-sm flex-1 min-w-[200px] truncate">{p.concepto}</span>
                <span className="font-label-xs tabular-nums text-on-surface-variant">
                  {p.movimientos} mov.
                </span>
                <span className="font-body-sm font-semibold tabular-nums">
                  {dinero(p.total_debe)}
                </span>
                <span
                  className={`font-label-xs px-2 py-0.5 rounded-full ${
                    p.cuadra
                      ? 'bg-emerald-500/15 text-emerald-800'
                      : 'bg-red-500/15 text-red-300'
                  }`}
                >
                  {p.cuadra ? 'cuadra' : `descuadre ${dinero(p.diferencia)}`}
                </span>
                {p.journal_entry_id ? (
                  <span
                    className="font-label-xs px-2 py-0.5 rounded-full bg-primary/15 text-primary"
                    title={`Asiento contable #${p.entry_number} (${p.entry_status})`}
                  >
                    contabilizada #{p.entry_number}
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={!p.cuadra || contabilizando === p.id}
                    onClick={() => void contabilizar(p.id)}
                    title={
                      p.cuadra
                        ? 'Contabilizar: crea el asiento y lo postea'
                        : 'La póliza no cuadra: primero hay que corregirla'
                    }
                    className={`font-label-xs px-2 py-0.5 rounded-full ${
                      p.cuadra && contabilizando !== p.id
                        ? 'bg-primary/15 text-primary hover:bg-primary/25'
                        : 'bg-surface-container-high text-on-surface-variant/50 cursor-not-allowed'
                    }`}
                  >
                    {contabilizando === p.id ? 'contabilizando…' : 'contabilizar'}
                  </button>
                )}
                <span className="ml-auto flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void ver(p.id)}
                    className="font-label-xs px-2 py-0.5 rounded-full bg-surface-container-high"
                  >
                    {abierta === p.id ? 'ocultar' : 'ver movimientos'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void borrar(p.id)}
                    className="font-label-xs px-2 py-0.5 rounded-full text-error/80 hover:text-error"
                    title="Eliminar póliza"
                  >
                    ×
                  </button>
                </span>
              </div>

              {abierta === p.id && (
                <div className="px-space-sm pb-space-sm space-y-3">
                  <div className="max-h-96 overflow-y-auto rounded-lg border border-outline-variant">
                    <table className="w-full">
                      <thead className="bg-surface-container-high sticky top-0">
                        <tr className="text-left">
                          <th className="font-label-xs text-on-surface-variant px-2 py-1">#</th>
                          <th className="font-label-xs text-on-surface-variant px-2 py-1">Cuenta</th>
                          <th className="font-label-xs text-on-surface-variant px-2 py-1">Concepto</th>
                          <th className="font-label-xs text-on-surface-variant px-2 py-1 text-right">Debe</th>
                          <th className="font-label-xs text-on-surface-variant px-2 py-1 text-right">Haber</th>
                        </tr>
                      </thead>
                      <tbody>
                        {movimientos.map((m) => (
                          <tr key={m.numero} className="border-t border-outline-variant/60">
                            <td className="font-label-xs text-on-surface-variant px-2 py-1 tabular-nums">
                              {m.numero}
                            </td>
                            <td className="font-mono font-label-xs px-2 py-1">{m.cuenta}</td>
                            <td className="font-label-xs px-2 py-1">{m.concepto}</td>
                            <td className="font-label-xs px-2 py-1 text-right tabular-nums">
                              {m.debe ? dinero(m.debe) : ''}
                            </td>
                            <td className="font-label-xs px-2 py-1 text-right tabular-nums">
                              {m.haber ? dinero(m.haber) : ''}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {cruce && (
                    <div
                      className={`rounded-lg p-space-sm border-l-2 ${
                        Math.abs(cruce.diferencia) <= 0.01
                          ? 'border-emerald-600 bg-emerald-500/5'
                          : 'border-amber-700 bg-amber-500/5'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                          Cruce con nómina
                        </span>
                        <span className="font-label-xs">
                          por pagar en póliza{' '}
                          <strong className="tabular-nums">{dinero(cruce.por_pagar_poliza)}</strong>
                        </span>
                        <span className="font-label-xs text-on-surface-variant">
                          recibos del mes{' '}
                          <strong className="tabular-nums">{dinero(cruce.dispersiones_total)}</strong>
                        </span>
                        <span
                          className={`font-label-xs font-semibold tabular-nums ${
                            Math.abs(cruce.diferencia) <= 0.01
                              ? 'text-emerald-800'
                              : 'text-amber-800'
                          }`}
                        >
                          diferencia {dinero(cruce.diferencia)}
                        </span>
                      </div>
                      <p className="font-label-xs text-on-surface-variant mt-2">
                        {cruce.explicacion}
                      </p>
                      {cruce.dispersiones.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {cruce.dispersiones.map((d) => (
                            <span
                              key={d.id}
                              className="font-label-xs px-2 py-0.5 rounded-full bg-surface-container-high"
                            >
                              {fechaCorta(d.period_date)} · {dinero(d.total)} · {d.estado}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      <p className="mt-4 font-label-xs text-on-surface-variant">
        Una póliza descuadrada se importa igual, marcada: es un hallazgo contable que debe
        quedar registrado. El cruce no afirma cuál es el error; dice cuánto difiere.
      </p>
    </div>
  );
}
