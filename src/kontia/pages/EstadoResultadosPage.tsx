// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Estado de resultados
 * ---------------------------------------------------------------------------
 * REGLAS (fijadas en test:contabilidad-calculo, sección 9)
 *
 *   ingresos (revenue)  → suma (saldo acreedor)
 *   costos   (cost)     → resta
 *   gastos   (expense)  → resta
 *   sat_poliza_type 'A' → EXCLUIR (posición, no flujo)
 *   sat_poliza_type 'C' → EXCLUIR (si no, el cierre deja todo en cero y reporta utilidad 0)
 *
 * SE MUESTRAN UTILIDAD BRUTA Y NETA
 *
 * La bruta (ingresos − costos) es el KPI operativo: separa el costo directo de la operación.
 * Muchos sistemas sólo muestran la neta y el empresario pierde el margen bruto.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { mesActual } from '@/kontia/lib/periodo';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { calcularEstadoResultados } from '@/kontia/services/contabilidad/calcularEstadoResultados';
import type { DatosContables } from '@/kontia/services/contabilidad/tipos';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { generarPdfReporteFinanciero } from '@/kontia/services/pdfActa';
import { construirIndicadoresReporte, formatoCambio, formatoPorcentaje } from '@/kontia/services/contabilidad/indicadoresEstadoResultados';
import { calcularTendencia, mesesConDatos } from '@/kontia/services/contabilidad/tendenciaEstadoResultados';
import { TendenciaEstadoResultados } from '@/kontia/components/reportes/TendenciaEstadoResultados';
import { construirAuditoriaEstadoResultados, type AuditoriaReporte } from '@/kontia/services/contabilidad/auditoriaReporte';
import { obtenerEstadoPeriodo } from '@/kontia/services/contabilidad/estadoPeriodoService';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

function rangoMes(mes: string): { desde: string; hasta: string } {
  const [anio, m] = mes.split('-').map(Number);
  const desde = `${anio}-${String(m).padStart(2, '0')}-01`;
  const hasta = new Date(Date.UTC(anio, m, 0)).toISOString().slice(0, 10);
  return { desde, hasta };
}

function mesAnterior(mes: string): string {
  const [anio, m] = mes.split('-').map(Number);
  const d = new Date(anio, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function EstadoResultadosPage() {
  const { activeOrganization } = useAuth();
  const [entityId, setEntityId] = useState<string | null>(null);
  const [identidad, setIdentidad] = useState({ empresa: '', rfc: '' });
  const [datos, setDatos] = useState<DatosContables | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mes, setMes] = useState(mesActual());

  const orgActiva = activeOrganization?.id ?? null;

  useEffect(() => {
    if (!orgActiva) return;
    let vigente = true;
    void (async () => {
      setCargando(true);
      setError(null);
      try {
        const sb = getSupabase();
        const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
        const entidad = activa;
        const ent = entities.find((e) => e.id === activa);
        void sb;
        if (!vigente) return;
        setEntityId(entidad);
        setIdentidad({ empresa: ent?.legal_name ?? '', rfc: ent?.rfc ?? '' });
        if (!entidad) {
          setDatos(null);
          return;
        }
        const d = await cargarDatosContables(entidad);
        if (!vigente) return;
        setDatos(d);
        const primera = d.polizas.map((p) => p.date.slice(0, 7)).sort()[0];
        if (primera) setMes(primera);
      } catch (e) {
        if (vigente) setError((e as Error).message);
      } finally {
        if (vigente) setCargando(false);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [orgActiva]);

  const actual = useMemo(
    () => (datos ? calcularEstadoResultados(datos, rangoMes(mes)) : null),
    [datos, mes]
  );
  const anterior = useMemo(
    () => (datos ? calcularEstadoResultados(datos, rangoMes(mesAnterior(mes))) : null),
    [datos, mes]
  );

  const indicadoresReporte = useMemo(
    () => (actual && anterior ? construirIndicadoresReporte(actual, anterior) : null),
    [actual, anterior]
  );

  const tendencia = useMemo(
    () => (datos ? calcularTendencia(datos, mes, 6) : []),
    [datos, mes]
  );
  const tendenciaConDatos = useMemo(() => mesesConDatos(tendencia), [tendencia]);

  const [auditoria, setAuditoria] = useState<AuditoriaReporte | null>(null);
  useEffect(() => {
    if (!datos || !actual || !entityId || !orgActiva) {
      setAuditoria(null);
      return;
    }
    let vigente = true;
    const [anio, m] = mes.split('-').map(Number);
    void (async () => {
      try {
        const estadoPeriodo = await obtenerEstadoPeriodo({ organizationId: orgActiva, legalEntityId: entityId, anio, mes: m });
        const a = await construirAuditoriaEstadoResultados({ datos, periodo: rangoMes(mes), estado: actual, identidad: { ...identidad, organizationId: orgActiva, legalEntityId: entityId }, estadoPeriodo });
        if (vigente) setAuditoria(a);
      } catch {
        if (vigente) setAuditoria(null);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [datos, actual, mes, identidad, entityId, orgActiva]);

  const filasExportacion: Array<Array<string | number>> = actual
    ? [
        ['Estado de resultados', mes],
        [],
        ['Concepto', mes, mesAnterior(mes)],
        ['Ingresos', actual.ingresos.toFixed(2), String(anterior?.ingresos ?? 0)],
        ['(-) Costos', actual.costos.toFixed(2), String(anterior?.costos ?? 0)],
        ['= Utilidad bruta', actual.utilidadBruta.toFixed(2), String(anterior?.utilidadBruta ?? 0)],
        ['(-) Gastos', actual.gastos.toFixed(2), String(anterior?.gastos ?? 0)],
        ['= Utilidad neta', actual.utilidadOperativa.toFixed(2), String(anterior?.utilidadOperativa ?? 0)],
      ]
    : [];

  // «Sin movimientos» no es «sin pólizas»: puede haber pólizas que sólo tocan cuentas de
  // balance. Mostrar .00 sin explicarlo haría creer que el negocio no facturó.
  const sinMovimientos =
    actual !== null &&
    actual.ingresos === 0 &&
    actual.costos === 0 &&
    actual.gastos === 0;

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Estado de resultados</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Ingresos − costos − gastos. Excluye la apertura (posición) y el cierre (deja las
            cuentas de resultado en cero).
          </p>
        </div>
        <ReporteExport filas={filasExportacion} nombre={`estado-resultados-${mes}`} disabled={!actual || cargando || !!error || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)}
          indicadores={indicadoresReporte ?? undefined}
          auditoria={auditoria ?? undefined}
          pdf={() => generarPdfReporteFinanciero({ ...identidad, periodo: mes, anterior: mesAnterior(mes), sinMovimientos, indicadores: indicadoresReporte?.indicadores, tendencia: tendenciaConDatos, trazabilidad: auditoria?.trazabilidad }, filasExportacion)} />
      </div>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/25 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}

      <label className="mt-4 inline-flex flex-col gap-1">
        <span className="font-label-xs text-on-surface-variant">Período</span>
        <input
          type="month"
          value={mes}
          onChange={(e) => setMes(e.target.value)}
          className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
        />
      </label>

      {cargando && <p className="mt-4 font-body-sm text-on-surface-variant">Cargando…</p>}

      {!cargando && sinMovimientos && (
        <div className="mt-4 p-space-sm rounded-lg bg-surface-container-high border-l-2 border-outline-variant">
          <p className="font-label-xs">
            Sin movimientos en cuentas de resultado en {mes}. Las {actual?.polizasIncluidas ?? 0}{' '}
            póliza(s) contabilizadas del período sólo tocan cuentas de balance (bancos, clientes,
            proveedores). No es que el negocio no haya facturado: es que ese movimiento todavía no
            está contabilizado en ingresos/gastos.
          </p>
        </div>
      )}

      {!cargando && actual && !sinMovimientos && (
        <>
          <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-space-sm">
            {[
              { etiqueta: 'Ingresos', valor: dinero(actual.ingresos), detalle: `${formatoCambio(indicadoresReporte?.indicadores.crecimientoIngresos ?? null)} vs ${mesAnterior(mes)}` },
              { etiqueta: 'Utilidad bruta', valor: dinero(actual.utilidadBruta), detalle: `margen ${formatoPorcentaje(indicadoresReporte?.indicadores.margenBruto ?? null)}` },
              { etiqueta: 'Gastos', valor: dinero(actual.gastos), detalle: `${actual.detalle.gastos.length} cuenta(s)` },
              { etiqueta: 'Utilidad neta', valor: dinero(actual.utilidadOperativa), detalle: `margen ${formatoPorcentaje(indicadoresReporte?.indicadores.margenNeto ?? null)} · ${formatoCambio(indicadoresReporte?.indicadores.crecimientoUtilidadNeta ?? null)} vs anterior`, destacado: true },
            ].map((c) => (
              <div
                key={c.etiqueta}
                className={`p-space-sm rounded-xl border ${
                  c.destacado
                    ? 'border-emerald-700 bg-emerald-500/5'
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

          {tendenciaConDatos.length >= 2 && (
            <div className="mt-4">
              <TendenciaEstadoResultados puntos={tendencia} />
            </div>
          )}

          <div className="mt-4 rounded-xl border border-outline-variant overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[60%] xl:w-[40%]">Concepto</TableHead>
                  <TableHead className="w-[40%] xl:w-[20%] text-right">{mes}</TableHead>
                  <TableHead className="hidden xl:table-cell xl:w-[15%] text-right">% ingreso</TableHead>
                  <TableHead className="hidden xl:table-cell xl:w-[25%] text-right">
                    {mesAnterior(mes)}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[
                  ['Ingresos', actual.ingresos, anterior?.ingresos ?? 0, 'revenue'],
                  ['(-) Costos', actual.costos, anterior?.costos ?? 0, 'cost'],
                  ['= Utilidad bruta', actual.utilidadBruta, anterior?.utilidadBruta ?? 0, 'subtotal'],
                  ['(-) Gastos', actual.gastos, anterior?.gastos ?? 0, 'expense'],
                  ['= Utilidad neta', actual.utilidadOperativa, anterior?.utilidadOperativa ?? 0, 'total'],
                ].map(([titulo, valor, previo, tipo]) => {
                  const importe = Number(valor);
                  const sobreIngreso =
                    actual.ingresos > 0 ? `${((importe / actual.ingresos) * 100).toFixed(1)}%` : '—';
                  const esTotal = tipo === 'total' || tipo === 'subtotal';
                  return (
                    <TableRow
                      key={String(titulo)}
                      className={tipo === 'total' ? 'bg-surface-container-high hover:bg-surface-container-high' : ''}
                    >
                      <TableCell className={esTotal ? 'font-semibold text-on-surface' : 'text-on-surface'}>
                        {String(titulo)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums font-semibold text-on-surface">
                        {dinero(importe)}
                      </TableCell>
                      <TableCell className="hidden xl:table-cell text-right tabular-nums text-on-surface-variant">
                        {sobreIngreso}
                      </TableCell>
                      <TableCell className="hidden xl:table-cell text-right tabular-nums text-on-surface-variant">
                        {dinero(Number(previo))}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {(['ingresos', 'costos', 'gastos'] as const).map((grupo) =>
            actual.detalle[grupo].length > 0 ? (
              <section key={grupo} className="mt-4 rounded-xl border border-outline-variant p-space-sm">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Detalle de {grupo}
                </p>
                <Table className="mt-1">
                  <TableBody>
                    {actual.detalle[grupo].map((l) => (
                      <TableRow key={l.accountId}>
                        <TableCell className="w-[20%] hidden md:table-cell font-mono text-on-surface-variant">
                          {l.code}
                        </TableCell>
                        <TableCell className="truncate text-on-surface" title={l.name}>
                          {l.name}
                        </TableCell>
                        <TableCell className="w-[22%] text-right tabular-nums text-on-surface">
                          {dinero(l.importe)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </section>
            ) : null
          )}
        </>
      )}

      <p className="mt-4 font-label-xs text-on-surface-variant">
        Sólo pólizas contabilizadas. El estado de resultados mide flujo del período, no posición:
        para la posición usa el balance general.
      </p>
    </div>
  );
}
