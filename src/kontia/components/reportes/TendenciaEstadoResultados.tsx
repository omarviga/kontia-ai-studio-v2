/**
 * KONTIA — Gráfica de tendencia del Estado de Resultados (F2)
 * ---------------------------------------------------------------------------
 * Serie de ingresos/costos/gastos de los últimos meses (recharts). Se monta sólo
 * cuando hay al menos dos meses con datos (el llamador lo decide).
 */
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { money } from '@/kontia/lib/format';
import type { PuntoTendencia } from '@/kontia/services/contabilidad/tendenciaEstadoResultados';

const COLOR_INGRESOS = '#137d75';
const COLOR_COSTOS = '#0b5f8a';
const COLOR_GASTOS = '#8a5400';

/** '2024-04' → 'abr'. */
const mesCorto = (mes: string): string => {
  const d = new Date(`${mes}-01T00:00:00Z`);
  return d.toLocaleDateString('es-MX', { month: 'short', timeZone: 'UTC' });
};

const ejeY = (v: number): string =>
  Math.abs(v) >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : `$${(v / 1_000).toFixed(0)}k`;

export function TendenciaEstadoResultados({ puntos }: { puntos: PuntoTendencia[] }) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
        Tendencia {puntos.length} meses · ingresos, costos y gastos
      </p>
      <div className="mt-2 h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={puntos} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-outline-variant, #dde6ef)" />
            <XAxis
              dataKey="mes"
              tickFormatter={mesCorto}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11 }}
              className="fill-on-surface-variant"
            />
            <YAxis
              tickFormatter={ejeY}
              width={52}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11 }}
              className="fill-on-surface-variant"
            />
            <Tooltip
              formatter={(v) => [money(Number(v)), undefined]}
              labelFormatter={(l) => String(l)}
              contentStyle={{
                borderRadius: 12,
                border: '1px solid var(--color-outline-variant, #dde6ef)',
                fontSize: 12,
              }}
            />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Line type="monotone" dataKey="ingresos" name="Ingresos" stroke={COLOR_INGRESOS} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
            <Line type="monotone" dataKey="costos" name="Costos" stroke={COLOR_COSTOS} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
            <Line type="monotone" dataKey="gastos" name="Gastos" stroke={COLOR_GASTOS} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
