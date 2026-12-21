// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Portal público del dueño (`/portal/:token`)
 * ---------------------------------------------------------------------------
 * Sin sesión, sin menú y sin acciones: sólo agregados del tablero para que el dueño vea cómo va su
 * negocio. El token va en la URL y la RPC valida expiración y revocación.
 *
 * No incluye CFDI, pólizas, proveedores, actividad ni configuración. La normalización del payload es
 * una lista blanca en `portalCompartido.ts`.
 */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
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
  construirVistaPortal,
  type PortalPayload,
  type PortalVista,
} from '@/kontia/services/portalCompartido';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const etiquetaMes = (mes: string): string => {
  const [anio, numero] = mes.split('-').map(Number);
  if (!anio || !numero) return mes;
  return `${MESES[numero - 1] ?? mes} ${String(anio).slice(2)}`;
};

const COLORES_PIE = ['#137d75', '#d97706', '#e11d48', '#7f1d1d'];

export default function PortalPublicoPage() {
  const { token = '' } = useParams<{ token: string }>();
  const [payload, setPayload] = useState<PortalPayload | null>(null);
  const [vista, setVista] = useState<PortalVista | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    let vigente = true;
    setCargando(true);
    setError(null);
    (async () => {
      try {
        const datos = await cargarPortalPublico(token);
        if (!vigente) return;
        setPayload(datos);
        setVista(construirVistaPortal(datos));
      } catch (e) {
        if (vigente) setError((e as Error).message);
      } finally {
        if (vigente) setCargando(false);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [token]);

  return (
    <div className="portal-publico min-h-screen bg-surface-container-low">
      <div className="mx-auto max-w-5xl space-y-5 p-4 sm:p-6 lg:p-8">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="font-headline-sm font-bold tracking-tight">
              kontia<span className="text-primary">.</span>
              <span className="sr-only"> — Portal del dueño</span>
            </h1>
            <p className="mt-1 font-label-sm uppercase tracking-wider text-on-surface-variant">
              Portal del dueño
            </p>
            {payload && (
              <p className="mt-1 font-body-sm text-on-surface-variant">
                {payload.empresa.nombre || 'Tu empresa'} · datos al {payload.corte || 'hoy'}
              </p>
            )}
          </div>
          <span className="rounded-full border border-outline-variant bg-surface-container-lowest px-3 py-1 font-label-xs font-semibold text-on-surface-variant">
            Solo lectura · sin facturas ni pólizas
          </span>
          <button
            type="button"
            onClick={() => window.print()}
            className="portal-no-print inline-flex items-center gap-1.5 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
            aria-label="Imprimir o guardar el portal como PDF"
          >
            Imprimir / Guardar PDF
          </button>
        </header>

        <div className="hidden print:mb-3 print:block print:border-b print:border-outline-variant print:pb-3">
          <p className="font-label-sm font-semibold">KONTIA · Portal del dueño</p>
          <p className="font-body-sm text-on-surface-variant">
            {payload?.empresa.nombre || 'Tu empresa'} · datos al {payload?.corte || 'hoy'} · período {payload?.periodo || '—'}
          </p>
        </div>

        {cargando && <p className="p-space-md font-body-sm">Cargando tu tablero…</p>}

        {!cargando && error && (
          <section className="rounded-2xl border border-rose-200 bg-rose-50 p-space-md" role="alert">
            <p className="font-label-md font-semibold text-rose-800">No pudimos abrir este tablero</p>
            <p className="mt-1 font-body-sm text-rose-800">{error}</p>
            <p className="mt-2 font-body-sm text-rose-800">
              Si el enlace expiró o fue revocado, pide uno nuevo a tu contador.
            </p>
          </section>
        )}

        {!cargando && vista && payload && (
          <>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-3 sm:p-4 break-inside-avoid">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Flujo de efectivo</p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">{dinero(vista.tarjetas.flujo.saldoProyectado)}</p>
                <p className="mt-1 font-label-xs text-on-surface-variant">Proyección a 30 días</p>
              </section>
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Ventas del período</p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">{dinero(vista.tarjetas.ventas)}</p>
                <p className="mt-1 font-label-xs text-on-surface-variant">Período {payload.periodo || '—'}</p>
              </section>
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Compras del período</p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">{dinero(vista.tarjetas.compras)}</p>
                <p className="mt-1 font-label-xs text-on-surface-variant">Período {payload.periodo || '—'}</p>
              </section>
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Impuestos estimados</p>
                <p className="mt-1 font-headline-sm font-bold tabular-nums">
                  {vista.tarjetas.impuestos.total === null ? '—' : dinero(vista.tarjetas.impuestos.total)}
                </p>
                <p className="mt-1 font-label-xs text-on-surface-variant">
                  IVA {vista.tarjetas.impuestos.iva === null ? 'sin cálculo' : dinero(vista.tarjetas.impuestos.iva)} · ISR{' '}
                  {vista.tarjetas.impuestos.isr === null ? 'sin cálculo' : dinero(vista.tarjetas.impuestos.isr)}
                </p>
              </section>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                <p className="font-label-sm font-semibold">Ingresos vs. gastos (últimos 6 meses)</p>
                <p className="font-label-xs text-on-surface-variant">Movimientos bancarios reales por mes.</p>
                <div className="mt-3 h-56 w-full sm:h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={vista.serie.map((p) => ({ ...p, mes: etiquetaMes(p.mes) }))}>
                      <CartesianGrid vertical={false} strokeDasharray="4 4" className="stroke-outline-variant" />
                      <XAxis dataKey="mes" tick={{ fontSize: 11 }} />
                      <YAxis tickFormatter={(v: number) => `$${Math.round(v / 1000)}k`} tick={{ fontSize: 11 }} width={48} />
                      <Tooltip formatter={(v) => dinero(Number(v ?? 0))} />
                      <Legend />
                      <Bar dataKey="ingresos" name="Ingresos" fill="#137d75" radius={[4, 4, 0, 0]} />
                      <Bar dataKey="gastos" name="Gastos" fill="#d97706" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </section>

              <section className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-4">
                <p className="font-label-sm font-semibold">Antigüedad de cartera</p>
                <p className="font-label-xs text-on-surface-variant">
                  Cuentas por cobrar sin pago conciliado, por días desde la emisión.
                </p>
                {vista.cartera.total > 0 ? (
                  <div className="mt-3 h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={vista.cartera.pie.filter((p) => p.value > 0)}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={45}
                          outerRadius={85}
                          paddingAngle={2}
                        >
                          {vista.cartera.pie.filter((p) => p.value > 0).map((p, i) => (
                            <Cell key={p.name} fill={COLORES_PIE[i % COLORES_PIE.length]} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(v) => dinero(Number(v ?? 0))} />
                        <Legend />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <p className="mt-6 font-body-sm text-on-surface-variant">Sin cartera pendiente. Todo cobrado.</p>
                )}
                <p className="mt-2 font-body-sm text-on-surface-variant">{vista.cartera.mensaje}</p>
              </section>
            </div>

            <footer className="rounded-2xl border border-outline-variant bg-surface-container-low p-4">
              <p className="font-label-xs text-on-surface-variant">
                Este portal muestra únicamente agregados del negocio. No incluye facturas, pólizas,
                proveedores ni configuración, y no permite modificar nada. La proyección de flujo es una
                heurística: cobra la CxC a la mitad en 30 días y supone toda la CxP en la ventana.
                Generado por KONTIA · datos al {payload.corte || 'hoy'}.
              </p>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
