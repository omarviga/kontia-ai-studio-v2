/**
 * KONTIA — ReporteViewer (Hito 5)
 * ---------------------------------------------------------------------------
 * Todo reporte debe pasar por aquí:
 *  · valida que el rol activo tenga permiso según el registry;
 *  · muestra el banner de motor no certificado;
 *  · envuelve la pantalla sin duplicar su lógica de datos.
 *
 * Los reportes nuevos deben además declarar límite de 10,000 filas, exportación y
 * columnas CFDI. Los existentes se migran a este patrón de forma explícita.
 */
import type { ReactNode } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { Badge } from '@/kontia/components/ui/badge';
import { REPORTES, type RolReporte } from '@/kontia/services/reportes/reportRegistry';

export function ReporteViewer({ reportId, children }: { reportId: string; children: ReactNode }) {
  const { activeRole } = useAuth();
  const reporte = REPORTES.find((r) => r.id === reportId);
  const autorizado = Boolean(
    reporte && activeRole && reporte.roles.includes(activeRole as RolReporte)
  );

  if (!reporte) {
    return (
      <div className="p-space-md">
        <p className="font-body-sm text-rose-800">Reporte no declarado en el registry: {reportId}.</p>
      </div>
    );
  }
  if (!autorizado) {
    return (
      <div className="p-space-md">
        <p className="font-body-sm text-rose-800">
          Tu rol no tiene permiso para este reporte. Roles autorizados: {reporte.roles.join(', ')}.
        </p>
      </div>
    );
  }

  if (['cfdi-emitidos','cfdi-recibidos'].includes(reportId)) return <div data-reporte={reporte.id}>{children}<details className="mx-6 mb-5 text-xs text-on-surface-variant"><summary>Alcance fiscal de la consulta</summary><p>Información de CFDI importados, no certificada fiscalmente. No acredita presentación ante el SAT ni sustituye la revisión del contador.</p></details></div>;

  return (
    <div data-reporte={reporte.id}>
      <div className="mx-4 mt-4 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="warning" size="sm">no certificado fiscalmente</Badge>
          <p className="font-label-xs text-amber-900">
            {reporte.titulo}: el motor 601 está técnicamente cerrado, no certificado. Este reporte no
            sustituye la revisión del contador ni presenta nada ante el SAT.
          </p>
        </div>
      </div>
      {children}
    </div>
  );
}
