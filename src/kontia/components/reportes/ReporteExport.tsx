/**
 * KONTIA — Control común de exportación de reportes (Hito 5 + V2 F0/F1)
 * Un solo componente para todos: CSV y XLSX separados, con el conjunto COMPLETO de filas.
 * Para el Estado de Resultados acepta además un paquete de indicadores (F1) que añade una
 * hoja "Indicadores" con fórmulas al XLSX.
 */
import { descargarCsv, descargarXlsx, descargarXlsxBalanceGeneral, descargarXlsxConAuditoria, descargarXlsxReporteFinanciero } from '@/kontia/services/reportes/exportarReporte';
import type { IndicadoresReporte } from '@/kontia/services/contabilidad/indicadoresEstadoResultados';
import type { AuditoriaReporte } from '@/kontia/services/contabilidad/auditoriaReporte';
import type { RazonFinanciera } from '@/kontia/services/contabilidad/calcularRazonesFinancieras';

export function ReporteExport({
  filas,
  nombre,
  hoja = 'Reporte',
  disabled = false,
  pdf,
  indicadores,
  razones,
  auditoria,
}: {
  filas: Array<Array<string | number>>;
  nombre: string;
  hoja?: string;
  disabled?: boolean;
  pdf?: () => Promise<Blob>;
  indicadores?: IndicadoresReporte;
  razones?: RazonFinanciera[];
  auditoria?: AuditoriaReporte;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled}
        onClick={() => descargarCsv(filas, `${nombre}.csv`)}
        className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
      >
        Exportar CSV
      </button>
      {pdf && (
        <button type="button" disabled={disabled} className="font-label-xs rounded-lg bg-primary px-3 py-1.5 text-on-primary disabled:opacity-40"
          onClick={async () => {
            const blob = await pdf();
            const url = URL.createObjectURL(blob);
            const enlace = document.createElement('a');
            enlace.href = url;
            enlace.download = `${nombre}.pdf`;
            enlace.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          }}>
          Descargar PDF
        </button>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (indicadores) {
            void descargarXlsxReporteFinanciero(filas, `${nombre}.xlsx`, hoja, indicadores.actual, indicadores.anterior, indicadores.indicadores, auditoria);
          } else if (razones) {
            void descargarXlsxBalanceGeneral(filas, `${nombre}.xlsx`, hoja, razones, auditoria);
          } else if (auditoria) {
            void descargarXlsxConAuditoria(filas, `${nombre}.xlsx`, hoja, auditoria);
          } else {
            void descargarXlsx(filas, `${nombre}.xlsx`, hoja);
          }
        }}
        className="font-label-xs px-3 py-1.5 rounded-lg bg-surface-container-high border border-outline-variant disabled:opacity-40"
      >
        Exportar XLSX
      </button>
    </div>
  );
}
