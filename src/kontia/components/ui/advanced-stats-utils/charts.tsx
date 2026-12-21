// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
'use client';

import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface PuntoFlujo {
  mes: string;
  entradas: number;
  salidas: number;
  neto: number;
}

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const etiquetaMes = (mes: string): string => {
  const [anio, numero] = mes.split('-').map(Number);
  if (!anio || !numero) return mes;
  return `${MESES[numero - 1] ?? mes} ${String(anio).slice(2)}`;
};

const compacto = (valor: number): string => {
  const abs = Math.abs(valor);
  if (abs >= 1_000_000) return `$${(valor / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${(valor / 1_000).toFixed(0)}k`;
  return `$${valor.toFixed(0)}`;
};

const dinero = (valor: number): string =>
  valor.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

function TooltipFlujo({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: Array<{ payload: PuntoFlujo }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  const punto = payload[0].payload;
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest px-3 py-2 shadow-popover">
      <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
        {etiquetaMes(label ?? punto.mes)}
      </p>
      <p className="mt-1 font-body-sm text-on-surface">
        Entradas <span className="tabular-nums">{dinero(punto.entradas)}</span>
      </p>
      <p className="font-body-sm text-on-surface">
        Salidas <span className="tabular-nums">{dinero(punto.salidas)}</span>
      </p>
      <p className={`font-label-sm font-semibold tabular-nums ${punto.neto < 0 ? 'text-error' : 'text-success'}`}>
        Neto {dinero(punto.neto)}
      </p>
    </div>
  );
}

/** Gráfico de área con el flujo neto mensual (entradas − salidas). */
export function ClippedAreaChart({ data }: { data: PuntoFlujo[] }) {
  if (data.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-outline-variant">
        <p className="font-body-sm text-on-surface-variant">
          Sin movimientos bancarios para graficar. Conecta un banco o importa un estado de cuenta.
        </p>
      </div>
    );
  }
  return (
    <div className="h-64 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="flujoNeto" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#137d75" stopOpacity={0.18} />
              <stop offset="100%" stopColor="#137d75" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} strokeDasharray="4 4" className="stroke-outline-variant" />
          <XAxis
            dataKey="mes"
            tickFormatter={etiquetaMes}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11 }}
            className="fill-on-surface-variant"
          />
          <YAxis
            tickFormatter={compacto}
            tickLine={false}
            axisLine={false}
            width={52}
            tick={{ fontSize: 11 }}
            className="fill-on-surface-variant"
          />
          <Tooltip content={<TooltipFlujo />} cursor={{ stroke: 'var(--color-outline-variant, #cbd5e1)' }} />
          <Area
            type="monotone"
            dataKey="neto"
            name="Flujo neto"
            stroke="#137d75"
            strokeWidth={2}
            fill="url(#flujoNeto)"
            activeDot={{ r: 5 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
