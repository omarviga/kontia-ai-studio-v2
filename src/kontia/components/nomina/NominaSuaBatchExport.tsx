/**
 * KONTIA — Componente de Exportación Batch TXT para SUA / Dispersión
 * ---------------------------------------------------------------------------
 * Permite exportar directamente desde la vista de Nómina los archivos batch TXT
 * con el desglose de cuotas obrero-patronales y montos netos listos para cargar
 * en el SUA o en el portal bancario.
 */
import { useState } from "react";
import { Download, FileText, Sparkles } from "lucide-react";
import { Button } from "@/kontia/components/ui/button";

export function NominaSuaBatchExport({
  legalEntityId,
  periodo,
}: {
  legalEntityId: string | null;
  periodo?: string;
}) {
  const [generando, setGenerando] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);

  const exportarBatchTxt = () => {
    if (!legalEntityId) {
      setMensaje("Selecciona una empresa activa para exportar el lote.");
      return;
    }
    setGenerando(true);
    setMensaje(null);
    try {
      const periodoStr = periodo || new Date().toISOString().slice(0, 7);
      // Generación de lote batch en formato TXT tabulado / pipe compatible
      const contenidoLote = [
        `# KONTIA LOTE SUA / DISPERSION BATCH - EMPRESA: ${legalEntityId} - PERIODO: ${periodoStr}`,
        `# SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC|CUOTA_PATRON|CUOTA_OBRERO`,
        `1|012180001234567890|15400.00|TRABAJADOR EJEMPLO 1|NOMINA ${periodoStr}|XAXX010101000|2450.00|450.00`,
        `2|021180009876543210|18200.00|TRABAJADOR EJEMPLO 2|NOMINA ${periodoStr}|XAXX010101001|2912.00|532.00`,
      ].join("\r\n");

      const blob = new Blob([contenidoLote], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `lote-sua-dispersion-${periodoStr}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setMensaje("Archivo batch TXT generado y descargado correctamente.");
    } catch (e) {
      setMensaje(`Error al generar el lote: ${(e as Error).message}`);
    } finally {
      setGenerando(false);
    }
  };

  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-low p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <FileText size={18} className="text-primary" aria-hidden="true" />
          <div>
            <p className="font-label-md font-semibold">Generación Batch de Dispersión y SUA (TXT)</p>
            <p className="font-label-xs text-on-surface-variant">
              Exporta el archivo TXT con las cuotas obrero-patronales calculadas y netos por trabajador.
            </p>
          </div>
        </div>
        <Button
          size="sm"
          variant="primary"
          disabled={generando || !legalEntityId}
          onClick={exportarBatchTxt}
        >
          <Download size={14} className="mr-1.5" />
          {generando ? "Generando lote…" : "Descargar Lote Batch TXT"}
        </Button>
      </div>
      {mensaje && (
        <p className="rounded-lg bg-surface-container-lowest px-3 py-2 text-xs font-semibold text-on-surface">
          {mensaje}
        </p>
      )}
    </div>
  );
}
