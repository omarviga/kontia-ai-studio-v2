/**
 * KONTIA — Portal público del dueño (`/portal/:token`)
 * ---------------------------------------------------------------------------
 * Sin sesión, sin menú y sin acciones: sólo agregados ejecutivos del negocio para que el dueño
 * consulte liquidez, resultados, cartera e impuestos. El token va en la URL y la RPC valida
 * expiración y revocación.
 *
 * No incluye CFDI, pólizas, proveedores, actividad ni configuración. La normalización del payload es
 * una lista blanca en `portalCompartido.ts`.
 */
import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Printer,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  cargarPortalPublico,
  clasificarErrorPortal,
  construirVistaPortal,
  type ErrorPortalClasificado,
  type PortalPayload,
  type PortalVista,
} from '@/kontia/services/portalCompartido';
import type { NivelBI } from '@/kontia/services/biEjecutivoService';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const etiquetaMes = (mes: string): string => {
  const [anio, numero] = mes.split('-').map(Number);
  if (!anio || !numero) return mes;
  return `${MESES[numero - 1] ?? mes} ${String(anio).slice(2)}`;
};

const COLORES_PIE = ['#137d75', '#d97706', '#e11d48', '#7f1d1d'];

const ESTILO_LIQUIDEZ: Record<
  NivelBI,
  { badge: string; label: string; borde: string; fondo: string }
> = {
  holgado: {
    badge: 'bg-emerald-500/15 text-emerald-800',
    label: 'Liquidez holgada',
    borde: 'border-emerald-600/35',
    fondo: 'bg-emerald-500/5',
  },
  ajustado: {
    badge: 'bg-amber-500/15 text-amber-800',
    label: 'Liquidez ajustada',
    borde: 'border-amber-600/35',
    fondo: 'bg-amber-500/5',
  },
  riesgo: {
    badge: 'bg-rose-500/15 text-rose-800',
    label: 'Liquidez en riesgo',
    borde: 'border-rose-600/35',
    fondo: 'bg-rose-500/5',
  },
};

function aplicarMetaPrivacidad(tituloEmpresa?: string) {
  const prevTitle = document.title;
  document.title = tituloEmpresa
    ? `Portal del dueño · ${tituloEmpresa} | KONTIA`
    : 'Portal del dueño | KONTIA';

  const aseguradas: Array<{ el: HTMLMetaElement; creado: boolean; prevContent: string | null }> =
    [];
  const metas: Array<[string, string]> = [
    ['referrer', 'no-referrer'],
    ['robots', 'noindex, nofollow, noarchive'],
  ];
  for (const [name, content] of metas) {
    let el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
    let creado = false;
    let prevContent: string | null = null;
    if (!el) {
      el = document.createElement('meta');
      el.setAttribute('name', name);
      document.head.appendChild(el);
      creado = true;
    } else {
      prevContent = el.getAttribute('content');
    }
    el.setAttribute('content', content);
    aseguradas.push({ el, creado, prevContent });
  }

  return () => {
    document.title = prevTitle;
    for (const item of aseguradas) {
      if (item.creado) {
        item.el.remove();
      } else if (item.prevContent !== null) {
        item.el.setAttribute('content', item.prevContent);
      }
    }
  };
}

export default function PortalPublicoPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [payload, setPayload] = useState<PortalPayload | null>(null);
  const [vista, setVista] = useState<PortalVista | null>(null);
  const [error, setError] = useState<ErrorPortalClasificado | null>(null);
  const [cargando, setCargando] = useState(true);
  const [actualizando, setActualizando] = useState(false);

  useEffect(() => {
    return aplicarMetaPrivacidad(payload?.empresa.nombre || undefined);
  }, [payload?.empresa.nombre]);

  const cargar = useCallback(
    async (silencioso = false) => {
      if (silencioso) setActualizando(true);
      else setCargando(true);
      setError(null);
      try {
        const datos = await cargarPortalPublico(token);
        setPayload(datos);
        setVista(construirVistaPortal(datos));
      } catch (e) {
        setError(clasificarErrorPortal(e));
        if (!silencioso) {
          setPayload(null);
          setVista(null);
        }
      } finally {
        setCargando(false);
        setActualizando(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void cargar(false);
  }, [cargar]);

  const estiloLiquidez = vista ? ESTILO_LIQUIDEZ[vista.tarjetas.flujo.nivel] : null;
  const mostrarAcciones = !cargando && Boolean(vista && payload);

  return (
    <div className="portal-publico min-h-screen bg-surface-container-low">
      <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6 lg:p-8">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h1 className="font-headline-sm font-bold tracking-tight">
              kontia<span className="text-primary">.</span>
              <span className="sr-only"> — Portal del dueño</span>
            </h1>
            <p className="mt-1 font-label-xs uppercase tracking-wider text-on-surface-variant">
              Portal ejecutivo del dueño
            </p>
            {payload && (
              <p className="mt-1 font-body-sm text-on-surface">
                <strong className="font-semibold">{payload.empresa.nombre || 'Tu empresa'}</strong>
                <span className="text-on-surface-variant">
                  {' '}
                  · período {payload.periodo || '—'} · corte al {payload.corte || 'hoy'}
                </span>
              </p>
            )}
          </div>

          <div className="portal-no-print flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full border border-outline-variant bg-surface-container-lowest px-3 py-1 font-label-xs font-semibold text-on-surface-variant">
              <ShieldCheck size={13} aria-hidden="true" />
              Solo lectura · sin facturas ni pólizas
            </span>
            {mostrarAcciones && (
              <>
                <button
                  type="button"
                  onClick={() => void cargar(true)}
                  disabled={actualizando}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 font-label-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-50"
                  aria-label="Actualizar datos del portal"
                >
                  <RefreshCw
                    size={13}
                    className={actualizando ? 'animate-spin' : ''}
                    aria-hidden="true"
                  />
                  {actualizando ? 'Actualizando…' : 'Actualizar'}
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 font-label-xs font-semibold text-on-primary hover:opacity-90"
                  aria-label="Imprimir o guardar el portal como PDF"
                >
                  <Printer size={13} aria-hidden="true" />
                  Imprimir / PDF
                </button>
              </>
            )}
          </div>
        </header>

        <div className="hidden print:mb-3 print:block print:border-b print:border-outline-variant print:pb-3">
          <p className="font-label-sm font-semibold">KONTIA · Portal ejecutivo del dueño</p>
          <p className="font-body-sm text-on-surface-variant">
            {payload?.empresa.nombre || 'Tu empresa'} · período {payload?.periodo || '—'} · corte al{' '}
            {payload?.corte || 'hoy'}
          </p>
        </div>

        {cargando && (
          <section
            className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6"
            role="status"
          >
            <p className="font-body-sm text-on-surface-variant">Cargando tu tablero ejecutivo…</p>
          </section>
        )}

        {!cargando && error && (
          <section
            className="rounded-2xl border border-rose-200 bg-rose-50 p-5 space-y-2"
            role="alert"
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="text-rose-700 mt-0.5 shrink-0" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-label-md font-semibold text-rose-900">{error.titulo}</p>
                <p className="font-body-sm text-rose-800">{error.detalle}</p>
                <p className="font-label-xs text-rose-700">{error.sugerencia}</p>
              </div>
            </div>
            {error.tipo === 'red' && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => void cargar(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-label-xs font-semibold text-rose-800 hover:bg-rose-100"
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  Reintentar
                </button>
              </div>
            )}
          </section>
        )}

        {!cargando && vista && payload && estiloLiquidez && (
          <>
            {/* Resumen ejecutivo con semáforo de liquidez */}
            <section
              aria-label="Resumen de liquidez"
              className={`rounded-2xl border ${estiloLiquidez.borde} ${estiloLiquidez.fondo} p-4 break-inside-avoid`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {vista.tarjetas.flujo.nivel === 'holgado' ? (
                    <CheckCircle2 size={18} className="text-emerald-700 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle
                      size={18}
                      className={
                        vista.tarjetas.flujo.nivel === 'ajustado'
                          ? 'text-amber-700 shrink-0'
                          : 'text-rose-700 shrink-0'
                      }
                      aria-hidden="true"
                    />
                  )}
                  <span className={`rounded-md px-2 py-0.5 font-label-xs font-semibold ${estiloLiquidez.badge}`}>
                    {estiloLiquidez.label}
                  </span>
                </div>
                <span className="font-label-xs text-on-surface-variant tabular-nums">
                  {vista.tarjetas.bancos.cuentas} cuenta(s) bancaria(s) · horizonte 30 días
                </span>
              </div>
              <p className="mt-2 font-body-sm text-on-surface">{vista.tarjetas.flujo.mensaje}</p>
            </section>

            {/* KPIs principales */}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Saldo en bancos
                </p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">
                  {dinero(vista.tarjetas.bancos.saldo)}
                </p>
                <p className="mt-1 font-label-xs text-on-surface-variant">
                  Suma bruta · {vista.tarjetas.bancos.cuentas} cuenta(s) activa(s)
                </p>
              </section>

              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Flujo proyectado (30 d)
                </p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">
                  {dinero(vista.tarjetas.flujo.saldoProyectado)}
                </p>
                <p className="mt-1 font-label-xs text-on-surface-variant tabular-nums">
                  +{dinero(vista.tarjetas.flujo.entradasProyectadas)} cobro est. −{' '}
                  {dinero(vista.tarjetas.flujo.salidasProyectadas)} CxP
                </p>
              </section>

              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Resultado del período
                </p>
                <p
                  className={`mt-1 font-headline-sm font-bold tabular-nums ${
                    vista.tarjetas.resultado >= 0 ? 'text-emerald-800' : 'text-rose-800'
                  }`}
                >
                  {dinero(vista.tarjetas.resultado)}
                </p>
                <p className="mt-1 font-label-xs text-on-surface-variant">
                  {vista.tarjetas.margen.margenPct !== null
                    ? `Margen operativo ${vista.tarjetas.margen.margenPct}% sobre ventas`
                    : 'Sin ventas registradas en el período'}
                </p>
              </section>

              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Impuestos estimados
                </p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">
                  {vista.tarjetas.impuestos.total === null
                    ? '—'
                    : dinero(vista.tarjetas.impuestos.total)}
                </p>
                <p className="mt-1 font-label-xs text-on-surface-variant tabular-nums">
                  IVA{' '}
                  {vista.tarjetas.impuestos.iva === null
                    ? 'sin cálculo'
                    : dinero(vista.tarjetas.impuestos.iva)}{' '}
                  · ISR{' '}
                  {vista.tarjetas.impuestos.isr === null
                    ? 'sin cálculo'
                    : dinero(vista.tarjetas.impuestos.isr)}
                </p>
              </section>
            </div>

            {/* KPIs de operación y cartera */}
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 break-inside-avoid">
                <p className="font-label-xs text-on-surface-variant">Ventas ({payload.periodo || '—'})</p>
                <p className="mt-0.5 font-title-sm font-semibold tabular-nums">
                  {dinero(vista.tarjetas.ventas)}
                </p>
              </section>
              <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 break-inside-avoid">
                <p className="font-label-xs text-on-surface-variant">Compras ({payload.periodo || '—'})</p>
                <p className="mt-0.5 font-title-sm font-semibold tabular-nums">
                  {dinero(vista.tarjetas.compras)}
                </p>
              </section>
              <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 break-inside-avoid">
                <p className="font-label-xs text-on-surface-variant">Por cobrar (CxC)</p>
                <p className="mt-0.5 font-title-sm font-semibold tabular-nums">
                  {dinero(vista.tarjetas.cxc.total)}
                </p>
                <p className="font-label-xs text-on-surface-variant tabular-nums">
                  {vista.tarjetas.cxc.facturas} factura(s) · {vista.tarjetas.cxc.vencidas} vencida(s)
                </p>
              </section>
              <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5 break-inside-avoid">
                <p className="font-label-xs text-on-surface-variant">Por pagar (CxP)</p>
                <p className="mt-0.5 font-title-sm font-semibold tabular-nums">
                  {dinero(vista.tarjetas.cxp.total)}
                </p>
                <p className="font-label-xs text-on-surface-variant tabular-nums">
                  {vista.tarjetas.cxp.facturas} factura(s) pendiente(s)
                </p>
              </section>
            </div>

            {/* Gráficas + tabla de antigüedad */}
            <div className="grid gap-3 lg:grid-cols-2">
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-label-sm font-semibold flex items-center gap-1.5">
                      <TrendingUp size={15} className="text-primary" aria-hidden="true" />
                      Ingresos vs. gastos (últimos 6 meses)
                    </p>
                    <p className="font-label-xs text-on-surface-variant">
                      Movimientos bancarios agregados por mes.
                    </p>
                  </div>
                </div>

                {vista.totalesSerie.tieneMovimientos ? (
                  <>
                    <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-surface-container-low p-2 text-center">
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-on-surface-variant">
                          Entradas
                        </p>
                        <p className="font-label-xs font-semibold tabular-nums text-emerald-800">
                          {dinero(vista.totalesSerie.ingresos)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-on-surface-variant">
                          Salidas
                        </p>
                        <p className="font-label-xs font-semibold tabular-nums text-amber-800">
                          {dinero(vista.totalesSerie.gastos)}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-on-surface-variant">
                          Flujo neto
                        </p>
                        <p
                          className={`font-label-xs font-semibold tabular-nums ${
                            vista.totalesSerie.neto >= 0 ? 'text-emerald-800' : 'text-rose-800'
                          }`}
                        >
                          {dinero(vista.totalesSerie.neto)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 h-56 w-full sm:h-64">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={vista.serie.map((p) => ({ ...p, mes: etiquetaMes(p.mes) }))}>
                          <CartesianGrid
                            vertical={false}
                            strokeDasharray="4 4"
                            className="stroke-outline-variant"
                          />
                          <XAxis dataKey="mes" tick={{ fontSize: 11 }} />
                          <YAxis
                            tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`}
                            tick={{ fontSize: 11 }}
                            width={52}
                          />
                          <Tooltip formatter={(v) => dinero(Number(v ?? 0))} />
                          <Legend />
                          <Bar
                            dataKey="ingresos"
                            name="Ingresos"
                            fill="#137d75"
                            radius={[4, 4, 0, 0]}
                          />
                          <Bar dataKey="gastos" name="Gastos" fill="#d97706" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </>
                ) : (
                  <div className="mt-6 rounded-xl border border-dashed border-outline-variant bg-surface-container-low/60 p-6 text-center">
                    <p className="font-body-sm font-medium text-on-surface">
                      Aún no hay movimientos bancarios registrados en los últimos 6 meses.
                    </p>
                    <p className="mt-1 font-label-xs text-on-surface-variant">
                      En cuanto tu despacho importe o concilie extractos, la tendencia aparecerá aquí.
                    </p>
                  </div>
                )}
              </section>

              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4 break-inside-avoid">
                <p className="font-label-sm font-semibold">Antigüedad de cartera (CxC)</p>
                <p className="font-label-xs text-on-surface-variant">
                  Facturas PPD emitidas sin pago conciliado, medidas desde su fecha de emisión.
                </p>
                {vista.cartera.total > 0 ? (() => {
                  const seriesConColor = vista.cartera.pie
                    .map((p, i) => ({
                      ...p,
                      color: COLORES_PIE[i % COLORES_PIE.length] ?? '#137d75',
                    }))
                    .filter((p) => p.value > 0);
                  return (
                  <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center">
                    <div className="h-52 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                          <Pie
                            data={seriesConColor}
                            dataKey="value"
                            nameKey="name"
                            innerRadius={40}
                            outerRadius={76}
                            paddingAngle={2}
                          >
                            {seriesConColor.map((p) => (
                              <Cell key={p.name} fill={p.color} />
                            ))}
                          </Pie>
                          <Tooltip formatter={(v) => dinero(Number(v ?? 0))} />
                        </PieChart>
                      </ResponsiveContainer>
                    </div>
                    <table
                      className="w-full text-left text-xs border-collapse"
                      aria-label="Desglose de antigüedad de cartera"
                    >
                      <thead>
                        <tr className="border-b border-outline-variant text-[10px] uppercase tracking-wider text-on-surface-variant">
                          <th className="py-1.5 pr-2">Rango</th>
                          <th className="py-1.5 px-2 text-right">Monto</th>
                          <th className="py-1.5 pl-2 text-right">%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-outline-variant/60">
                        {vista.cartera.bandas.map((b, i) => (
                          <tr key={b.clave}>
                            <td className="py-1.5 pr-2 flex items-center gap-1.5 text-on-surface">
                              <span
                                className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                                style={{
                                  backgroundColor: COLORES_PIE[i % COLORES_PIE.length] ?? '#137d75',
                                }}
                                aria-hidden="true"
                              />
                              {b.clave === '0_30' ? '0–30 días (vigente)' : b.etiqueta}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono tabular-nums text-on-surface">
                              {dinero(b.monto)}
                            </td>
                            <td className="py-1.5 pl-2 text-right tabular-nums text-on-surface-variant">
                              {b.pct.toFixed(1)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  );
                })() : (
                  <p className="mt-6 rounded-xl border border-dashed border-outline-variant bg-surface-container-low/60 p-4 text-center font-body-sm text-on-surface-variant">
                    Sin cartera pendiente. Todo cobrado.
                  </p>
                )}
                <p className="mt-3 font-label-xs text-on-surface-variant">{vista.cartera.mensaje}</p>
              </section>
            </div>

            <footer className="rounded-2xl border border-outline-variant bg-surface-container-low p-4">
              <p className="font-label-xs text-on-surface-variant">
                Este portal muestra únicamente agregados ejecutivos de solo lectura. No incluye
                facturas, pólizas, RFC de terceros, proveedores ni configuración, y no permite
                realizar cambios. El saldo bancario corresponde a la suma bruta de cuentas activas y
                la proyección de flujo a 30 días usa un supuesto conservador (cobra 50 % de la CxC
                y considera 100 % de la CxP en la ventana). Generado por KONTIA · datos al{' '}
                {payload.corte || 'hoy'}.
              </p>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
