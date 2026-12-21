// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Resumen de comprobantes (panel)
 * ---------------------------------------------------------------------------
 * Muestra, por período y entidad activa, la facturación bruta y el IVA de los
 * CFDI vigentes: subtotal emitido/recibido (sin IVA), IVA trasladado en cada
 * lado y el conteo. Es una vista de solo lectura sobre el servicio
 * `resumenComprobantesService`; no deriva ingresos ni utilidad.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarResumenComprobantes, RESUMEN_VACIO } from '@/kontia/services/resumenComprobantesService';
import { Badge } from '@/kontia/components/ui/badge';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const finDeMes = (mes: string): string => {
  const [y, m] = mes.split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  return `${mes}-${String(ultimo).padStart(2, '0')}`;
};

export function ResumenComprobantesPanel() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [mes, setMes] = useState(() => new Date().toISOString().slice(0, 7));

  const entidad = useQuery({
    queryKey: ['resumen-comprobantes-entidad', orgId],
    enabled: !!orgId,
    queryFn: async () => {
      const { entities, activa, error } = await cargarEmpresasYActiva(orgId!);
      if (error) throw new Error(error);
      return entities.find((e) => e.id === activa) ?? entities[0] ?? null;
    },
  });

  const resumen = useQuery({
    queryKey: ['resumen-comprobantes', orgId, entidad.data?.id, mes],
    enabled: !!orgId && !!entidad.data,
    queryFn: async () =>
      cargarResumenComprobantes({
        organizationId: orgId!,
        legalEntityId: entidad.data!.id,
        rfc: entidad.data!.rfc,
        desde: `${mes}-01`,
        hasta: finDeMes(mes),
      }),
  });

  if (!orgId) return null;

  const r = resumen.data ?? RESUMEN_VACIO;

  return (
    <section className="report-summary">
      <div className="section-heading">
        <div>
          <h2>Resumen de comprobantes</h2>
          <p>
            {entidad.data ? `${entidad.data.legal_name ?? 'Entidad'} · ${entidad.data.rfc}` : 'Sin entidad activa'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 font-label-xs text-on-surface-variant">
            Periodo
            <input
              type="month"
              value={mes}
              onChange={(e) => setMes(e.target.value)}
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-secondary"
            />
          </label>
          <Badge variant="warning" size="sm">Preliminar</Badge>
        </div>
      </div>

      <dl>
        <div>
          <dt>Subtotal facturado (emitidos, sin IVA)</dt>
          <dd>{dinero(r.emitidos.subtotal)}</dd>
        </div>
        <div>
          <dt>Subtotal facturado (recibidos, sin IVA)</dt>
          <dd>{dinero(r.recibidos.subtotal)}</dd>
        </div>
        <div>
          <dt>IVA trasladado (emitidos)</dt>
          <dd>{dinero(r.emitidos.iva)}</dd>
        </div>
        <div>
          <dt>IVA trasladado (recibidos)</dt>
          <dd>{dinero(r.recibidos.iva)}</dd>
        </div>
        <div>
          <dt>Comprobantes incluidos</dt>
          <dd>{r.emitidos.conteo + r.recibidos.conteo}</dd>
        </div>
      </dl>

      {resumen.isFetching && !resumen.data && (
        <p className="font-label-xs text-on-surface-variant">Consultando comprobantes del periodo…</p>
      )}
      {resumen.error && (
        <p role="alert" className="font-body-sm text-error">{resumen.error.message}</p>
      )}

      <p className="text-sm text-on-surface-variant">
        Incluye solo CFDI de ingreso vigentes del periodo, emitidos y recibidos. No incluye notas de
        crédito, nómina, complementos de pago ni otras monedas. No representa utilidad contable, flujo
        cobrado ni impuestos a pagar.
      </p>
    </section>
  );
}
