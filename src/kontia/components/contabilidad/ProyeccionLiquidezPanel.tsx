/**
 * KONTIA — Panel analítico de proyección de liquidez operativa (30 / 60 / 90 días)
 * -------------------------------------------------------------------------------
 * Complementa el estado histórico de Flujo de Efectivo con una proyección hacia adelante
 * basada en la cartera real PPD (CxC y CxP) y el saldo de efectivo elegido (contable o bancario).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Button } from '@/kontia/components/ui/button';
import {
  ESCENARIOS_LIQUIDEZ,
  calcularProyeccionLiquidez30_60_90,
  cargarCarteraProyeccionLiquidez,
  type CarteraLiquidezCargada,
  type EscenarioLiquidez,
  type NivelLiquidez,
  type TrazabilidadBucket,
} from '@/kontia/services/contabilidad/proyeccionLiquidezService';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const ESTILO_NIVEL: Record<
  NivelLiquidez,
  { label: string; badge: string; borde: string }
> = {
  holgado: {
    label: 'Holgado',
    badge: 'bg-emerald-500/15 text-emerald-800',
    borde: 'border-emerald-600/35',
  },
  ajustado: {
    label: 'Ajustado',
    badge: 'bg-amber-500/15 text-amber-800',
    borde: 'border-amber-600/35',
  },
  riesgo: {
    label: 'En riesgo',
    badge: 'bg-rose-500/15 text-rose-800',
    borde: 'border-rose-600/35',
  },
};

export interface ProyeccionLiquidezPanelProps {
  organizationId: string | null;
  legalEntityId: string | null;
  rfcPropio: string;
  saldoContable: number;
  saldoBancarioConciliado: number | null;
  corte?: string | undefined;
}

const BUCKETS_VACIOS = { '0_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 };

function escaparCsv(val: string | number): string {
  const txt = String(val);
  if (/[",\n]/.test(txt)) return `"${txt.replace(/"/g, '""')}"`;
  return txt;
}

function TablaTrazabilidad({
  titulo,
  filas,
}: {
  titulo: string;
  filas: TrazabilidadBucket[];
}) {
  const total = filas.reduce((a, f) => a + f.saldoTotal, 0);
  const t30 = filas.reduce((a, f) => a + f.tramo30, 0);
  const t60 = filas.reduce((a, f) => a + f.tramo60, 0);
  const t90 = filas.reduce((a, f) => a + f.tramo90, 0);
  const post90 = filas.reduce((a, f) => a + f.remanentePost90, 0);

  return (
    <div className="overflow-x-auto rounded-lg border border-outline-variant">
      <table className="w-full text-left border-collapse text-xs">
        <thead>
          <tr className="bg-surface-container-high border-b border-outline-variant text-[11px] uppercase tracking-wider text-on-surface-variant">
            <th className="py-1.5 px-2.5">{titulo}</th>
            <th className="py-1.5 px-2.5 text-right">Saldo total</th>
            <th className="py-1.5 px-2.5 text-right">1–30 d</th>
            <th className="py-1.5 px-2.5 text-right">31–60 d</th>
            <th className="py-1.5 px-2.5 text-right">61–90 d</th>
            <th className="py-1.5 px-2.5 text-right">&gt; 90 d</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-outline-variant/60">
          {filas.map((f) => (
            <tr key={f.bucket}>
              <td className="py-1.5 px-2.5 text-on-surface whitespace-nowrap">{f.etiqueta}</td>
              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(f.saldoTotal)}</td>
              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(f.tramo30)}</td>
              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(f.tramo60)}</td>
              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(f.tramo90)}</td>
              <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-on-surface-variant">
                {dinero(f.remanentePost90)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="bg-surface-container-low font-semibold border-t border-outline-variant">
            <td className="py-1.5 px-2.5">Total</td>
            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(total)}</td>
            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(t30)}</td>
            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(t60)}</td>
            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(t90)}</td>
            <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">{dinero(post90)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function ProyeccionLiquidezPanel({
  organizationId,
  legalEntityId,
  rfcPropio,
  saldoContable,
  saldoBancarioConciliado,
  corte,
}: ProyeccionLiquidezPanelProps) {
  const [escenario, setEscenario] = useState<EscenarioLiquidez>('base');
  const [fuenteSaldo, setFuenteSaldo] = useState<'contable' | 'bancario'>('contable');
  const [modoTabla, setModoTabla] = useState<'tramo' | 'acumulado'>('acumulado');
  const [recurrenteInput, setRecurrenteInput] = useState('0');
  const [verTrazabilidad, setVerTrazabilidad] = useState(false);

  const [cartera, setCartera] = useState<CarteraLiquidezCargada | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!organizationId || !legalEntityId || !rfcPropio) {
      setCartera(null);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      const res = await cargarCarteraProyeccionLiquidez({
        organizationId,
        legalEntityId,
        rfcPropio,
        ...(corte ? { corte } : {}),
      });
      setCartera(res);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'No se pudo cargar la cartera PPD para la proyección de liquidez.',
      );
    } finally {
      setCargando(false);
    }
  }, [organizationId, legalEntityId, rfcPropio, corte]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const saldoInicial =
    fuenteSaldo === 'bancario' && saldoBancarioConciliado !== null
      ? saldoBancarioConciliado
      : saldoContable;

  const egresoMensual = useMemo(() => {
    const n = Number.parseFloat(recurrenteInput);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [recurrenteInput]);

  const proyeccion = useMemo(
    () =>
      calcularProyeccionLiquidez30_60_90({
        saldoInicial,
        cxcBuckets: cartera?.cxc.buckets ?? BUCKETS_VACIOS,
        cxpBuckets: cartera?.cxp.buckets ?? BUCKETS_VACIOS,
        egresoOperativoMensual: egresoMensual,
        diasPromedioCobro: cartera?.diasPromedioCobro ?? null,
        escenario,
      }),
    [saldoInicial, cartera, egresoMensual, escenario],
  );

  const datosGrafica = useMemo(
    () => [
      {
        horizonte: 'Inicio',
        entradas: 0,
        salidas: 0,
        saldo: proyeccion.saldoInicial,
      },
      ...proyeccion.horizontes.map((h) => ({
        horizonte: h.etiqueta,
        entradas: h.entradasTramo,
        salidas: Math.round((h.salidasTramo + h.recurrenteTramo) * 100) / 100,
        saldo: h.saldoFinal,
      })),
    ],
    [proyeccion],
  );

  const exportarCsv = () => {
    const encabezados = [
      'Horizonte',
      'Tramo',
      'Saldo inicial',
      'Cobros CxC (tramo)',
      'Pagos CxP (tramo)',
      'Egreso recurrente (tramo)',
      'Flujo neto (tramo)',
      'Entradas acumuladas',
      'Salidas acumuladas',
      'Saldo final',
      'Índice liquidez',
      'Días cobertura',
      'Nivel',
    ];
    const filas = proyeccion.horizontes.map((h) => [
      h.etiqueta,
      h.tramo,
      h.saldoInicialTramo.toFixed(2),
      h.entradasTramo.toFixed(2),
      h.salidasTramo.toFixed(2),
      h.recurrenteTramo.toFixed(2),
      h.flujoNetoTramo.toFixed(2),
      h.entradasAcumuladas.toFixed(2),
      (h.salidasAcumuladas + h.recurrenteAcumulado).toFixed(2),
      h.saldoFinal.toFixed(2),
      h.indiceLiquidez !== null ? h.indiceLiquidez.toFixed(2) : '',
      h.diasCobertura !== null ? String(h.diasCobertura) : '',
      ESTILO_NIVEL[h.nivel].label,
    ]);
    const csv = [
      `Proyección de liquidez operativa (${proyeccion.escenario.etiqueta})`,
      `Saldo inicial,${proyeccion.saldoInicial.toFixed(2)}`,
      `Egreso operativo recurrente mensual,${proyeccion.egresoOperativoMensual.toFixed(2)}`,
      '',
      encabezados.map(escaparCsv).join(','),
      ...filas.map((f) => f.map(escaparCsv).join(',')),
    ].join('\n');

    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `proyeccion-liquidez-30-60-90-${escenario}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const estiloGlobal = ESTILO_NIVEL[proyeccion.nivelGlobal];

  return (
    <section
      aria-label="Proyección analítica de liquidez operativa a 30, 60 y 90 días"
      className="mt-4 rounded-xl border border-outline-variant bg-surface-container-low p-space-md space-y-4"
    >
      {/* Encabezado y controles */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <TrendingUp size={18} className="text-primary mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <h2 className="font-label-md font-semibold text-on-surface">
              Proyección de liquidez operativa · 30, 60 y 90 días
            </h2>
            <p className="font-label-xs text-on-surface-variant mt-0.5">
              Desglose analítico sobre saldo real de efectivo y cartera PPD pendiente (CxC y CxP)
              {cartera ? ` · ${cartera.facturasAnalizadas} CFDI PPD analizados · corte ${cartera.corte}` : ''}
              {cartera?.diasPromedioCobro
                ? ` · cobro histórico promedio: ${cartera.diasPromedioCobro} día(s)`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void cargar()}
            disabled={cargando || !legalEntityId}
            aria-label="Actualizar proyección de liquidez"
          >
            <RefreshCw size={13} className={cargando ? 'animate-spin' : ''} aria-hidden="true" />
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={exportarCsv}>
            <Download size={13} className="mr-1.5" aria-hidden="true" />
            Exportar CSV
          </Button>
        </div>
      </div>

      {/* Controles de escenario, saldo base y gasto recurrente */}
      <div className="grid grid-cols-1 md:grid-cols-[auto_1fr_auto] gap-3 items-end rounded-lg border border-outline-variant bg-surface-container-lowest p-3">
        <div className="space-y-1">
          <span className="font-label-xs text-on-surface-variant block">Escenario</span>
          <div
            role="tablist"
            aria-label="Escenario de proyección de liquidez"
            className="inline-flex rounded-lg border border-outline-variant bg-surface p-0.5"
          >
            {(['conservador', 'base', 'optimista'] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={escenario === id}
                onClick={() => setEscenario(id)}
                className={`px-2.5 py-1 rounded-md font-label-xs font-medium transition-colors ${
                  escenario === id
                    ? 'bg-primary text-on-primary'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {ESCENARIOS_LIQUIDEZ[id].etiqueta}
              </button>
            ))}
          </div>
        </div>

        <label className="flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">
            Egreso operativo recurrente mensual (opcional, MXN)
          </span>
          <input
            type="number"
            min="0"
            step="100"
            value={recurrenteInput}
            onChange={(e) => setRecurrenteInput(e.target.value)}
            aria-label="Egreso operativo recurrente mensual"
            placeholder="Nómina, renta, servicios…"
            className="h-8 rounded-lg border border-outline-variant bg-surface px-2.5 font-label-xs tabular-nums focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">Saldo inicial</span>
          <select
            aria-label="Fuente de saldo inicial"
            value={fuenteSaldo}
            onChange={(e) => setFuenteSaldo(e.target.value as 'contable' | 'bancario')}
            className="h-8 rounded-lg border border-outline-variant bg-surface px-2.5 font-label-xs"
          >
            <option value="contable">Contable ({dinero(saldoContable)})</option>
            {saldoBancarioConciliado !== null && (
              <option value="bancario">
                Bancario conciliado ({dinero(saldoBancarioConciliado)})
              </option>
            )}
          </select>
        </label>
      </div>

      <p className="font-label-xs text-on-surface-variant">
        <strong>{proyeccion.escenario.etiqueta}:</strong> {proyeccion.escenario.descripcion}
      </p>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-label-xs text-rose-800"
        >
          {error}
        </p>
      )}

      {/* Alerta global de liquidez */}
      <div
        className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border ${estiloGlobal.borde} bg-surface-container-lowest px-3 py-2`}
      >
        <div className="flex items-center gap-2">
          {proyeccion.nivelGlobal === 'holgado' ? (
            <CheckCircle2 size={16} className="text-emerald-700 shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle
              size={16}
              className={
                proyeccion.nivelGlobal === 'ajustado' ? 'text-amber-700 shrink-0' : 'text-rose-700 shrink-0'
              }
              aria-hidden="true"
            />
          )}
          <span className={`rounded px-2 py-0.5 font-label-xs font-semibold ${estiloGlobal.badge}`}>
            Liquidez {estiloGlobal.label.toLowerCase()}
          </span>
          <span className="font-label-xs text-on-surface">
            {proyeccion.horizonteCritico !== null
              ? `Brecha proyectada de ${dinero(proyeccion.brechaEfectivo)} a partir de los ${proyeccion.horizonteCritico} días.`
              : `Saldo mínimo proyectado en 90 días: ${dinero(proyeccion.saldoMinimo)}.`}
          </span>
        </div>
        {cartera && cartera.cxc.total === 0 && cartera.cxp.total === 0 && (
          <span className="font-label-xs text-on-surface-variant">
            Sin facturas PPD pendientes: proyectado solo con saldo base y egreso recurrente.
          </span>
        )}
      </div>

      {/* Tarjetas por horizonte */}
      <div className="grid gap-3 md:grid-cols-3">
        {proyeccion.horizontes.map((h) => {
          const st = ESTILO_NIVEL[h.nivel];
          return (
            <article
              key={h.dias}
              className={`rounded-xl border ${st.borde} bg-surface-container-lowest p-4 space-y-2`}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="font-label-xs font-semibold uppercase tracking-wider text-on-surface-variant">
                  Horizonte {h.etiqueta}
                </p>
                <span className={`rounded px-2 py-0.5 text-[11px] font-semibold ${st.badge}`}>
                  {st.label}
                </span>
              </div>
              <p
                className={`font-headline-sm font-bold tabular-nums ${
                  h.saldoFinal < 0 ? 'text-rose-800' : 'text-on-surface'
                }`}
              >
                {dinero(h.saldoFinal)}
              </p>
              <div className="grid grid-cols-2 gap-1 text-[11px] text-on-surface-variant tabular-nums">
                <span>+ Cobros: {dinero(h.entradasAcumuladas)}</span>
                <span className="text-right">
                  − Salidas: {dinero(h.salidasAcumuladas + h.recurrenteAcumulado)}
                </span>
                <span>
                  Liquidez:{' '}
                  {h.indiceLiquidez !== null ? `${h.indiceLiquidez.toFixed(2)}×` : '—'}
                </span>
                <span className="text-right">
                  Cobertura: {h.diasCobertura !== null ? `${h.diasCobertura} d` : '—'}
                </span>
              </div>
            </article>
          );
        })}
      </div>

      {/* Gráfica combinada + Comparativo de escenarios */}
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] items-start">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="font-label-sm font-semibold">Flujos por tramo y saldo proyectado</p>
          <p className="font-label-xs text-on-surface-variant">
            Entradas y salidas de cada bloque de 30 días junto con el saldo final acumulado.
          </p>
          <div className="mt-3 h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={datosGrafica}>
                <CartesianGrid vertical={false} strokeDasharray="4 4" className="stroke-outline-variant" />
                <XAxis dataKey="horizonte" tick={{ fontSize: 11 }} />
                <YAxis
                  tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
                  tick={{ fontSize: 11 }}
                  width={56}
                />
                <Tooltip formatter={(v) => dinero(Number(v ?? 0))} />
                <Legend />
                <ReferenceLine y={0} stroke="#e11d48" strokeDasharray="3 3" />
                <Bar dataKey="entradas" name="Entradas" fill="#137d75" radius={[4, 4, 0, 0]} />
                <Bar dataKey="salidas" name="Salidas" fill="#d97706" radius={[4, 4, 0, 0]} />
                <Line
                  type="monotone"
                  dataKey="saldo"
                  name="Saldo proyectado"
                  stroke="#1d4ed8"
                  strokeWidth={2.5}
                  dot={{ r: 4 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-2">
          <p className="font-label-sm font-semibold">Comparativo de escenarios</p>
          <p className="font-label-xs text-on-surface-variant">
            Saldo final proyectado al cierre de cada horizonte.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-outline-variant text-[11px] uppercase tracking-wider text-on-surface-variant">
                  <th className="py-2 pr-2">Escenario</th>
                  <th className="py-2 px-2 text-right">30 d</th>
                  <th className="py-2 px-2 text-right">60 d</th>
                  <th className="py-2 pl-2 text-right">90 d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/60">
                {(['conservador', 'base', 'optimista'] as const).map((id) => {
                  const row = proyeccion.comparativoEscenarios[id];
                  const activo = escenario === id;
                  return (
                    <tr
                      key={id}
                      className={activo ? 'bg-primary/5 font-semibold' : ''}
                    >
                      <td className="py-2 pr-2">
                        <button
                          type="button"
                          onClick={() => setEscenario(id)}
                          className="hover:underline text-left"
                        >
                          {ESCENARIOS_LIQUIDEZ[id].etiqueta}
                        </button>
                      </td>
                      <td className={`py-2 px-2 text-right font-mono tabular-nums ${row.saldo30 < 0 ? 'text-rose-800' : ''}`}>
                        {dinero(row.saldo30)}
                      </td>
                      <td className={`py-2 px-2 text-right font-mono tabular-nums ${row.saldo60 < 0 ? 'text-rose-800' : ''}`}>
                        {dinero(row.saldo60)}
                      </td>
                      <td className={`py-2 pl-2 text-right font-mono tabular-nums ${row.saldo90 < 0 ? 'text-rose-800' : ''}`}>
                        {dinero(row.saldo90)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Tabla de desglose analítico (Acumulado vs Por tramo) */}
      <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-label-sm font-semibold">Desglose analítico de liquidez</p>
          <div className="inline-flex rounded-lg border border-outline-variant bg-surface p-0.5">
            <button
              type="button"
              onClick={() => setModoTabla('acumulado')}
              className={`px-2.5 py-1 rounded-md font-label-xs font-medium ${
                modoTabla === 'acumulado'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Acumulado
            </button>
            <button
              type="button"
              onClick={() => setModoTabla('tramo')}
              className={`px-2.5 py-1 rounded-md font-label-xs font-medium ${
                modoTabla === 'tramo'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Por tramo
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs" aria-label="Tabla analítica de proyección 30, 60 y 90 días">
            <thead>
              <tr className="border-b border-outline-variant text-[11px] uppercase tracking-wider text-on-surface-variant">
                <th className="py-2 pr-3">Concepto</th>
                {proyeccion.horizontes.map((h) => (
                  <th key={h.dias} className="py-2 px-3 text-right">
                    {modoTabla === 'acumulado' ? h.etiqueta : h.tramo}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/60">
              <tr>
                <td className="py-2 pr-3 text-on-surface-variant">Saldo inicial</td>
                {proyeccion.horizontes.map((h) => (
                  <td key={h.dias} className="py-2 px-3 text-right font-mono tabular-nums">
                    {dinero(modoTabla === 'acumulado' ? proyeccion.saldoInicial : h.saldoInicialTramo)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2 pr-3 text-emerald-800">(+) Cobros proyectados CxC</td>
                {proyeccion.horizontes.map((h) => (
                  <td key={h.dias} className="py-2 px-3 text-right font-mono tabular-nums text-emerald-800">
                    {dinero(modoTabla === 'acumulado' ? h.entradasAcumuladas : h.entradasTramo)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2 pr-3 text-amber-800">(−) Pagos proyectados CxP</td>
                {proyeccion.horizontes.map((h) => (
                  <td key={h.dias} className="py-2 px-3 text-right font-mono tabular-nums text-amber-800">
                    {dinero(modoTabla === 'acumulado' ? h.salidasAcumuladas : h.salidasTramo)}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-2 pr-3 text-on-surface-variant">(−) Egreso operativo recurrente</td>
                {proyeccion.horizontes.map((h) => (
                  <td key={h.dias} className="py-2 px-3 text-right font-mono tabular-nums">
                    {dinero(modoTabla === 'acumulado' ? h.recurrenteAcumulado : h.recurrenteTramo)}
                  </td>
                ))}
              </tr>
              <tr className="bg-surface-container-low/60 font-medium">
                <td className="py-2 pr-3">(=) Flujo neto</td>
                {proyeccion.horizontes.map((h) => {
                  const val = modoTabla === 'acumulado' ? h.flujoNetoAcumulado : h.flujoNetoTramo;
                  return (
                    <td
                      key={h.dias}
                      className={`py-2 px-3 text-right font-mono tabular-nums ${val < 0 ? 'text-rose-800' : 'text-emerald-800'}`}
                    >
                      {dinero(val)}
                    </td>
                  );
                })}
              </tr>
              <tr className="bg-surface-container-low font-semibold">
                <td className="py-2 pr-3">(=) Saldo final proyectado</td>
                {proyeccion.horizontes.map((h) => (
                  <td
                    key={h.dias}
                    className={`py-2 px-3 text-right font-mono tabular-nums ${h.saldoFinal < 0 ? 'text-rose-800' : ''}`}
                  >
                    {dinero(h.saldoFinal)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Trazabilidad por bucket de antigüedad */}
      <div>
        <button
          type="button"
          onClick={() => setVerTrazabilidad((v) => !v)}
          aria-expanded={verTrazabilidad}
          className="inline-flex items-center gap-1 font-label-xs font-semibold text-primary hover:underline"
        >
          {verTrazabilidad ? (
            <>
              Ocultar trazabilidad de cartera por antigüedad <ChevronUp size={13} aria-hidden="true" />
            </>
          ) : (
            <>
              Ver trazabilidad de cartera por antigüedad (CxC y CxP){' '}
              <ChevronDown size={13} aria-hidden="true" />
            </>
          )}
        </button>

        {verTrazabilidad && (
          <div className="mt-3 space-y-3">
            <TablaTrazabilidad titulo="CxC por antigüedad (PPD)" filas={proyeccion.trazabilidadCxc} />
            <TablaTrazabilidad titulo="CxP por antigüedad (PPD)" filas={proyeccion.trazabilidadCxp} />
          </div>
        )}
      </div>
    </section>
  );
}
