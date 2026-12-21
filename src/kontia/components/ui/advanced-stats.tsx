'use client';

import { useRef } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Landmark,
  TrendingUp,
} from 'lucide-react';
import { cn } from '@/kontia/lib/utils';
import { ClippedAreaChart, type PuntoFlujo } from '@/kontia/components/ui/advanced-stats-utils/charts';
import { TimelineAnimation } from '@/kontia/components/ui/advanced-stats-utils/timeline-animation';
import { KpiCard, type KpiTone } from '@/kontia/components/ui/kpi';

export interface KpiPulso {
  label: string;
  value: string;
  contexto: string;
  status: 'up' | 'down' | 'neutral';
}

export interface AdvancedStatsProps {
  kpis: KpiPulso[];
  serie: PuntoFlujo[];
  cobranza: { vencidas: number; facturas: number; montoVencido: number; porcentaje: number };
  conciliacion: { pendientes: number; total: number; porcentaje: number };
  /** Período visible para el subtítulo del gráfico. */
  periodo?: string;
}

const KPI_ICONS = [Landmark, ArrowDownToLine, ArrowUpFromLine, TrendingUp];

const kpiTone = (status: KpiPulso['status']): KpiTone =>
  status === 'up' ? 'positive' : status === 'down' ? 'danger' : 'neutral';

/**
 * Bloque visual del Inicio.
 * Los datos NO son mock: vienen del pulso real (`dashboard_pulse`) y de la serie mensual.
 */
export default function AdvancedStats({ kpis, serie, cobranza, conciliacion, periodo }: AdvancedStatsProps) {
  const timelineRef = useRef<HTMLDivElement>(null);
  const carteraCritica = cobranza.porcentaje >= 10;

  return (
    <section ref={timelineRef} className="flex flex-col gap-5">
      {/* KPIs primero: el contador lee cifras antes que tendencias. */}
      {/* Fila de KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((kpi, index) => {
          const Icon = KPI_ICONS[index] ?? TrendingUp;
          return (
            <TimelineAnimation
              animationNum={4 + index}
              timelineRef={timelineRef}
              key={kpi.label}
              className="h-full"
            >
              <KpiCard
                className="h-full"
                label={kpi.label}
                value={kpi.value}
                detail={kpi.contexto}
                tone={kpiTone(kpi.status)}
                icon={Icon}
              />
            </TimelineAnimation>
          );
        })}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Gráfico principal */}
        <TimelineAnimation
          animationNum={1}
          timelineRef={timelineRef}
          className="rounded-[14px] border border-outline-variant bg-surface-container-lowest p-6 shadow-card lg:col-span-2"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-xs font-semibold uppercase tracking-[0.12em] text-on-surface-variant">
                Flujo neto mensual
              </p>
              <p className="mt-1 font-body-sm text-on-surface-variant">
                Entradas − salidas de los seis meses al cierre de {periodo ?? 'el último período con movimientos'}
              </p>
            </div>
            <span className="rounded-md border border-outline-variant bg-surface-container-low px-2 py-0.5 font-label-xs text-on-surface-variant">
              Bancos
            </span>
          </div>
          <div className="mt-4">
            {serie.length >= 2 ? (
              <ClippedAreaChart data={serie} />
            ) : (
              <div className="flex min-h-[220px] flex-col items-center justify-center rounded-lg border border-dashed border-outline-variant bg-surface-container-low px-6 text-center">
                <p className="font-label-sm font-semibold text-on-surface">Aún no hay historial suficiente</p>
                <p className="mt-1 max-w-sm font-body-sm text-on-surface-variant">
                  La gráfica aparece con al menos 2 meses de movimientos bancarios. Importa extractos o
                  sincroniza tu banco para ver la tendencia.
                </p>
              </div>
            )}
          </div>
        </TimelineAnimation>

        {/* Desglose */}
        <div className="flex flex-col gap-5">
          <TimelineAnimation
            animationNum={2}
            timelineRef={timelineRef}
            className="relative overflow-hidden rounded-[14px] bg-primary p-6 text-white shadow-card"
          >
            <div className="relative">
              <p className="font-label-xs font-semibold uppercase tracking-[0.12em] text-white/55">
                Salud de cartera
              </p>
              <h3 className="mt-1.5 font-headline-sm text-white">Cartera vencida</h3>
            </div>
            <div className="relative mt-6">
              <div className="flex items-end justify-between gap-2">
                <span className="font-headline-xl tabular-nums text-white">
                  {cobranza.porcentaje.toFixed(1)}%
                </span>
                <span className="mb-1 font-label-xs text-white/50">Meta: menos de 10%</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  className={cn(
                    'h-full rounded-full transition-[width]',
                    carteraCritica ? 'bg-rose-300' : 'bg-teal-300'
                  )}
                  style={{ width: `${Math.min(100, Math.max(0, cobranza.porcentaje))}%` }}
                />
              </div>
              <p className="mt-3 font-label-xs leading-relaxed text-white/55">
                {cobranza.vencidas} de {cobranza.facturas} facturas PPD vencidas ·{' '}
                {cobranza.montoVencido.toLocaleString('es-MX', {
                  style: 'currency',
                  currency: 'MXN',
                  maximumFractionDigits: 0,
                })}
              </p>
            </div>
          </TimelineAnimation>

          <TimelineAnimation
            animationNum={3}
            timelineRef={timelineRef}
            className="rounded-[14px] border border-outline-variant bg-surface-container-lowest p-6 shadow-card"
          >
            <div className="flex items-center gap-2.5">
              <span className="grid size-7 place-items-center rounded-lg bg-surface-container text-on-surface-variant">
                <Landmark size={14} aria-hidden="true" />
              </span>
              <h3 className="font-label-md font-semibold text-on-surface">Conciliación bancaria</h3>
            </div>
            <div className="mt-4 flex items-end justify-between gap-2">
              <span className="font-headline-lg tabular-nums text-on-surface">
                {conciliacion.porcentaje.toFixed(0)}%
              </span>
              <span className="mb-1 font-label-xs text-on-surface-variant">Meta: 95%</span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-container-high">
              <div
                className="h-full rounded-full bg-secondary"
                style={{ width: `${Math.min(100, Math.max(0, conciliacion.porcentaje))}%` }}
              />
            </div>
            <p className="mt-3 font-label-xs text-on-surface-variant">
              {conciliacion.pendientes} de {conciliacion.total} movimientos bancarios sin conciliar en total.
            </p>
          </TimelineAnimation>
        </div>
      </div>

    </section>
  );
}
