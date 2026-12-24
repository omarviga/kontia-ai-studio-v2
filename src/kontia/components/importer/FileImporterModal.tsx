// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Modal de importación de extractos bancarios y CFDI 3.3 y 4.0 (Fase 2)
 * ---------------------------------------------------------------------------
 * Escribe directamente en Supabase:
 *   - CSV/TXT de extracto  -> bank_imports + bank_transactions
 *   - PDF escaneado        -> imágenes (pdf.js) + OCR (tesseract.js) -> mismo flujo
 *   - XML de CFDI 3.3 y 4.0      -> cfdi_documents
 *
 * Muestra un resumen por archivo y el detalle de los errores de parseo, para que
 * un archivo mal interpretado sea visible en vez de silencioso.
 */
import { useCallback, useRef, useState } from 'react';
import { cargarEntidadActiva } from '@/kontia/lib/activeEntity';
import { CloudUpload, Plus, Trash2, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { notificarActualizacionBancos } from '@/kontia/hooks/useBankRealtimeSync';
import { detectBank, parseCSV, SUPPORTED_BANKS, type BankName } from '@/kontia/services/importer/parsers';
import { parseCFDI } from '@/kontia/services/importer/parsers/cfdi';
import { parsearTextoOcr } from '@/kontia/services/importer/ocrParser';
import { procesarPdfOcr } from '@/kontia/services/importer/ocr';
import { extraerMovimientosPdf, extraerTextoPdf } from '@/kontia/services/importer/pdfText';
import { convertirConAnyDoc } from '@/kontia/services/importer/anydocClient';
import { importBankTransactions, importCfdi } from '@/kontia/services/importService';
import type { CanonicalTransaction, ParseError, ParseResult } from '@/kontia/types/importer';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  legalEntityId: string;
  bankAccountId: string;
  onImported?: (detail: {
    bankAccountId: string;
    months: string[];
    inserted: number;
    duplicated: number;
  }) => void;
}

interface FileOutcome {
  fileName: string;
  kind: 'bank' | 'cfdi' | 'error';
  inserted: number;
  duplicated: number;
  failed: number;
  message: string;
  parseErrors: ParseError[];
}

interface PdfDraftRow {
  id: string;
  transaction_date: string;
  description: string;
  transaction_type: 'credit' | 'debit';
  amount: string;
  original?: CanonicalTransaction;
}

interface PdfPreviewState {
  fileName: string;
  fileSize: number;
  contenido: string;
  etiqueta: string;
  parseResult: ParseResult;
  rows: PdfDraftRow[];
}

type Status = 'idle' | 'working' | 'preview' | 'done';

function crearFilasDesdeParseResult(parseResult: ParseResult): PdfDraftRow[] {
  return parseResult.transactions.map((tx, idx) => ({
    id: `pdf-row-${idx}-${tx.transaction_date}-${tx.amount}`,
    transaction_date: tx.transaction_date,
    description: tx.description,
    transaction_type: tx.transaction_type,
    amount: String(tx.amount),
    original: tx,
  }));
}

function normalizarDescripcion(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function FileImporterModal({
  isOpen,
  onClose,
  legalEntityId,
  bankAccountId,
  onImported,
}: Props) {
  const { user, activeOrganization, configError } = useAuth();
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const [progress, setProgress] = useState(0);
  const [outcomes, setOutcomes] = useState<FileOutcome[]>([]);
  const [pdfQueue, setPdfQueue] = useState<PdfPreviewState[]>([]);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [confirmandoPdf, setConfirmandoPdf] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [forzarOcrImagen, setForzarOcrImagen] = useState(false);
  const [pdfsReintentoOcr, setPdfsReintentoOcr] = useState<Record<string, File>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);
  const [confirmarCierre, setConfirmarCierre] = useState(false);

  const reset = () => {
    setStatus('idle');
    setMessage('');
    setProgress(0);
    setOutcomes([]);
    setPdfQueue([]);
    setPreviewError(null);
    setConfirmandoPdf(false);
    setPdfsReintentoOcr({});
  };

  const handleClose = () => {
    // Durante el trabajo no se cierra en silencio: se pide confirmación y el
    // resultado parcial se conserva visible hasta que el usuario decide.
    if (status === 'working' && !confirmarCierre) { setConfirmarCierre(true); return; }
    setConfirmarCierre(false);
    reset();
    onClose();
  };

  const cancelarTrabajo = () => {
    cancelRef.current = true;
    setMessage('Cancelando… se conservará el resultado de los archivos ya procesados.');
  };

  const handleFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0) return;

      if (!user || !activeOrganization) {
        setStatus('done');
        setOutcomes([
          {
            fileName: '—',
            kind: 'error',
            inserted: 0,
            duplicated: 0,
            failed: 0,
            message:
              'No hay organización activa. Verifica que tu usuario tenga una membresía activa (y que la migración de RLS esté aplicada).',
            parseErrors: [],
          },
        ]);
        return;
      }

      const ctx = {
        organizationId: activeOrganization.id,
        legalEntityId,
        bankAccountId,
        userId: user.id,
      };

      setStatus('working');
      cancelRef.current = false;
      setOutcomes([]);
      setPdfsReintentoOcr({});
      const results: FileOutcome[] = [];

      const pendientesPdf: PdfPreviewState[] = [];
      const fallidosPdf: Record<string, File> = {};

      for (let i = 0; i < list.length; i++) {
        if (cancelRef.current) {
          results.push({ fileName: list[i].name, kind: 'error', inserted: 0, duplicated: 0, failed: 0, message: 'Cancelado por el usuario antes de procesarse.', parseErrors: [] });
          continue;
        }
        const file = list[i];
        const lower = file.name.toLowerCase();
        setMessage(`Procesando ${file.name}...`);

        try {
          // PDF: capa de texto incrustada primero, o conversión directa a imagen + OCR si el usuario lo activó.
          // Se detiene en vista previa editable antes de guardar en base de datos.
          if (lower.endsWith('.pdf')) {
            const extraido = await extraerMovimientosPdf(file, {
              extraerTexto: extraerTextoPdf,
              ejecutarOcr: procesarPdfOcr,
              convertirAnyDoc: import.meta.env.DEV ? convertirConAnyDoc : undefined,
              parsear: parsearTextoOcr,
              onMensaje: setMessage,
              onProgreso: setProgress,
              forzarOcr: forzarOcrImagen,
            });
            const { parseResult, contenido, etiqueta } = extraido;
            pendientesPdf.push({
              fileName: file.name,
              fileSize: file.size,
              contenido,
              etiqueta,
              parseResult,
              rows: crearFilasDesdeParseResult(parseResult),
            });
            setProgress(Math.round(((i + 1) / list.length) * 100));
            continue;
          }

          const content = await file.text();

          if (lower.endsWith('.xml')) {
            const cfdi = await parseCFDI(content);
            await importCfdi(cfdi, ctx, `cfdi/${cfdi.uuid}.xml`);
            results.push({
              fileName: file.name,
              kind: 'cfdi',
              inserted: 1,
              duplicated: 0,
              failed: 0,
              message: `CFDI ${cfdi.uuid} (${cfdi.cfdi_type}) por ${cfdi.total_amount.toFixed(2)} ${cfdi.currency}`,
              parseErrors: [],
            });
          } else if (/\.(csv|txt)$/.test(lower)) {
            const bank: BankName | null = detectBank(content);

            if (!bank) {
              throw new Error(
                'No se pudo identificar el banco. Se busca el membrete del emisor o el encabezado estándar.'
              );
            }
            if (!SUPPORTED_BANKS.includes(bank)) {
              throw new Error(
                `El archivo parece ser de ${bank}, pero su parser aún no está implementado. Disponibles: ${SUPPORTED_BANKS.join(', ')}.`
              );
            }

            const parseResult = parseCSV(content, bank);
            const summary = await importBankTransactions(
              parseResult,
              ctx,
              file.name,
              file.size,
              content
            );

            if (summary.inserted > 0 || summary.reusedImport || summary.duplicated > 0) {
              const months = summary.importedMonths ?? [];
              notificarActualizacionBancos({
                organizationId: activeOrganization.id,
                legalEntityId,
                bankAccountId,
                motivo: 'extracto_csv_importado',
                months,
              });
              onImported?.({
                bankAccountId,
                months,
                inserted: summary.inserted,
                duplicated: summary.duplicated,
              });
            }

            results.push({
              fileName: file.name,
              kind: 'bank',
              inserted: summary.inserted,
              duplicated: summary.duplicated,
              failed: summary.failed,
              message: summary.reusedImport
                ? 'Este archivo ya se había importado (mismo hash): no se duplicó nada.'
                : `${bank}: ${summary.inserted} nuevos, ${summary.duplicated} duplicados omitidos`,
              parseErrors: parseResult.errors,
            });
          } else {
            throw new Error('Extensión no soportada. Usa .csv, .txt, .xml o .pdf (OCR).');
          }
        } catch (err) {
          if (lower.endsWith('.pdf') && !forzarOcrImagen) {
            fallidosPdf[file.name] = file;
          }
          results.push({
            fileName: file.name,
            kind: 'error',
            inserted: 0,
            duplicated: 0,
            failed: 0,
            message: err instanceof Error ? err.message : String(err),
            parseErrors: [],
          });
        }

        setProgress(Math.round(((i + 1) / list.length) * 100));
        setOutcomes([...results]);
      }
      setPdfsReintentoOcr(fallidosPdf);

      if (pendientesPdf.length > 0) {
        setPdfQueue(pendientesPdf);
        setPreviewError(null);
        setStatus('preview');
        setMessage(
          pendientesPdf.length === 1
            ? `Revisa y edita los movimientos extraídos de ${pendientesPdf[0].fileName} antes de confirmar.`
            : `Revisa y confirma ${pendientesPdf.length} PDF(s) extraídos antes de importar.`,
        );
      } else {
        setStatus('done');
      }
      let mensajeFinal =
        `Procesados ${list.length} archivo(s): ${results.filter((r) => r.kind !== 'error').length + pendientesPdf.length} correctos, ` +
        `${results.filter((r) => r.kind === 'error').length} con error.`;

      // Hito 2: validación offline de sellos después de importar CFDI (API local).
      if (results.some((r) => r.kind === 'cfdi')) {
        try {
          const sb = getSupabase();
          const [{ data: sesion }, { data: entidad }] = await Promise.all([
            sb.auth.getSession(),
            cargarEntidadActiva(sb, activeOrganization.id, 'id'),
          ]);
          const token = sesion.session?.access_token;
          const entityId = entidad?.[0]?.id;
          if (token && entityId) {
            const resp = await fetch('/api/sat/validar-sellos', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({
                organizationId: activeOrganization.id,
                legalEntityId: entityId,
                limite: 500,
              }),
            });
            if (resp.ok) {
              const v = (await resp.json()) as {
                revisados: number;
                validos: number;
                no_verificables: number;
                invalidos: number;
              };
              mensajeFinal += ` Sellos: ${v.revisados} revisados, ${v.validos} válidos, ${v.no_verificables} no verificables, ${v.invalidos} inválidos.`;
            } else {
              mensajeFinal += ' Validación de sellos: servicio no disponible en este entorno.';
            }
          }
        } catch {
          mensajeFinal += ' Validación de sellos: no se pudo ejecutar (revisa certificados SAT).';
        }
      }
      if (pendientesPdf.length === 0) {
        setMessage(mensajeFinal);
      }
    },
    [user, activeOrganization, legalEntityId, bankAccountId, forzarOcrImagen]
  );

  const reintentarPdfComoImagen = useCallback(
    async (file: File) => {
      setStatus('working');
      setProgress(5);
      setMessage(`${file.name}: convirtiendo PDF a imagen para OCR…`);
      try {
        const extraido = await extraerMovimientosPdf(file, {
          extraerTexto: extraerTextoPdf,
          ejecutarOcr: procesarPdfOcr,
          parsear: parsearTextoOcr,
          onMensaje: setMessage,
          onProgreso: setProgress,
          forzarOcr: true,
        });
        setOutcomes((prev) => prev.filter((o) => o.fileName !== file.name));
        setPdfsReintentoOcr((prev) => {
          const copia = { ...prev };
          delete copia[file.name];
          return copia;
        });
        setPdfQueue((prev) => [
          ...prev,
          {
            fileName: file.name,
            fileSize: file.size,
            contenido: extraido.contenido,
            etiqueta: extraido.etiqueta,
            parseResult: extraido.parseResult,
            rows: crearFilasDesdeParseResult(extraido.parseResult),
          },
        ]);
        setPreviewError(null);
        setStatus('preview');
        setMessage(`Revisa y confirma los movimientos extraídos de ${file.name}.`);
      } catch (err) {
        setOutcomes((prev) =>
          prev.map((o) =>
            o.fileName === file.name
              ? { ...o, message: err instanceof Error ? err.message : String(err) }
              : o,
          ),
        );
        setStatus('done');
        setMessage(`No se pudieron extraer movimientos de ${file.name} mediante imagen OCR.`);
      }
    },
    [],
  );

  const previewActual = pdfQueue[0] ?? null;

  const actualizarFilaPdf = (rowId: string, patch: Partial<PdfDraftRow>) => {
    setPreviewError(null);
    setPdfQueue((prev) =>
      prev.map((item, idx) =>
        idx === 0
          ? {
              ...item,
              rows: item.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)),
            }
          : item,
      ),
    );
  };

  const eliminarFilaPdf = (rowId: string) => {
    setPreviewError(null);
    setPdfQueue((prev) =>
      prev.map((item, idx) =>
        idx === 0 ? { ...item, rows: item.rows.filter((r) => r.id !== rowId) } : item,
      ),
    );
  };

  const agregarFilaPdf = () => {
    const fechaBase = previewActual?.rows[previewActual.rows.length - 1]?.transaction_date ?? new Date().toISOString().slice(0, 10);
    const nueva: PdfDraftRow = {
      id: `pdf-new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      transaction_date: fechaBase,
      description: '',
      transaction_type: 'debit',
      amount: '',
    };
    setPdfQueue((prev) =>
      prev.map((item, idx) => (idx === 0 ? { ...item, rows: [...item.rows, nueva] } : item)),
    );
  };

  const avanzarColaPdf = (nuevoResultado: FileOutcome) => {
    setOutcomes((prev) => [...prev, nuevoResultado]);
    setPdfQueue((prev) => {
      const siguiente = prev.slice(1);
      if (siguiente.length === 0) {
        setStatus('done');
        setMessage('Revisión de PDF completada.');
      } else {
        setMessage(`Revisa el siguiente PDF: ${siguiente[0].fileName}`);
      }
      return siguiente;
    });
    setPreviewError(null);
  };

  const descartarPdfActual = () => {
    if (!previewActual) return;
    avanzarColaPdf({
      fileName: previewActual.fileName,
      kind: 'error',
      inserted: 0,
      duplicated: 0,
      failed: 0,
      message: 'Importación descartada en la vista previa.',
      parseErrors: [],
    });
  };

  const confirmarPdfActual = async () => {
    if (!previewActual || !user || !activeOrganization) return;
    if (previewActual.rows.length === 0) {
      setPreviewError('Agrega al menos un movimiento o descarta este archivo.');
      return;
    }

    const transacciones: CanonicalTransaction[] = [];
    for (let i = 0; i < previewActual.rows.length; i++) {
      const row = previewActual.rows[i];
      const fecha = row.transaction_date.trim();
      const desc = row.description.trim();
      const monto = Number(row.amount);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
        setPreviewError(`Fila ${i + 1}: la fecha debe tener formato AAAA-MM-DD.`);
        return;
      }
      if (!desc) {
        setPreviewError(`Fila ${i + 1}: la descripción no puede estar vacía.`);
        return;
      }
      if (!Number.isFinite(monto) || monto <= 0) {
        setPreviewError(`Fila ${i + 1}: el monto debe ser un número mayor a cero.`);
        return;
      }
      transacciones.push({
        ...(row.original ?? { raw_data: { origen: 'edicion_previa_pdf' } }),
        transaction_date: fecha,
        description: desc,
        normalized_description: normalizarDescripcion(desc),
        transaction_type: row.transaction_type,
        amount: Math.round(monto * 100) / 100,
      });
    }

    const actualizado: ParseResult = {
      ...previewActual.parseResult,
      transactions: transacciones,
      metadata: {
        ...previewActual.parseResult.metadata,
        rows_parsed: transacciones.length,
      },
    };

    setConfirmandoPdf(true);
    setPreviewError(null);
    try {
      const ctx = {
        organizationId: activeOrganization.id,
        legalEntityId,
        bankAccountId,
        userId: user.id,
      };
      const summary = await importBankTransactions(
        actualizado,
        ctx,
        previewActual.fileName,
        previewActual.fileSize,
        previewActual.contenido,
      );
      if (summary.inserted > 0 || summary.reusedImport || summary.duplicated > 0) {
        const months = summary.importedMonths ?? [];
        notificarActualizacionBancos({
          organizationId: activeOrganization.id,
          legalEntityId,
          bankAccountId,
          motivo: 'extracto_pdf_confirmado',
          months,
        });
        onImported?.({
          bankAccountId,
          months,
          inserted: summary.inserted,
          duplicated: summary.duplicated,
        });
      }
      const advertencias = actualizado.metadata.advertencias ?? [];
      avanzarColaPdf({
        fileName: previewActual.fileName,
        kind: 'bank',
        inserted: summary.inserted,
        duplicated: summary.duplicated,
        failed: summary.failed,
        message:
          (summary.reusedImport
            ? 'Este PDF ya se había importado (mismo texto): no se duplicó nada.'
            : `${previewActual.etiqueta}, ${actualizado.metadata.bank_name}: ${summary.inserted} nuevos, ${summary.duplicated} duplicados omitidos`) +
          (advertencias.length > 0 ? ` · ${advertencias.join(' ')}` : ''),
        parseErrors: actualizado.errors,
      });
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirmandoPdf(false);
    }
  };

  if (!isOpen) return null;

  const totalInserted = outcomes.reduce((acc, o) => acc + o.inserted, 0);
  const totalDuplicated = outcomes.reduce((acc, o) => acc + o.duplicated, 0);
  const totalErrors = outcomes.reduce((acc, o) => acc + o.failed + (o.kind === 'error' ? 1 : 0), 0);

  return createPortal(
    <div
      className="fixed inset-0 z-[120] bg-slate-900/40 backdrop-blur-sm flex items-center justify-center p-4 lg:pl-[264px]"
      onClick={handleClose}
    >
      <div
        className={`bg-surface-container-lowest rounded-2xl p-space-lg w-full shadow-2xl max-h-[90vh] overflow-y-auto ${
          status === 'preview' ? 'max-w-5xl' : 'max-w-2xl'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-space-sm">
          <div>
            <h2 className="font-headline-md font-semibold">Importar extractos y CFDI</h2>
            <p className="font-body-sm text-on-surface-variant">
              Formatos: CSV/TXT, PDF digital o escaneado (OCR) y XML de CFDI 3.3 y 4.0.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="w-8 h-8 rounded-lg hover:bg-surface-container flex items-center justify-center"
            aria-label="Cerrar"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {configError && (
          <div className="mb-space-md p-space-sm rounded-lg bg-error-container/30 border-l-2 border-error">
            <p className="font-body-sm text-on-error-container">{configError}</p>
          </div>
        )}

        <label
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
          }}
          className={`block p-space-xl border-2 border-dashed rounded-xl cursor-pointer text-center transition-all ${
            dragging
              ? 'border-secondary bg-secondary-container/30'
              : 'border-outline-variant hover:border-secondary hover:bg-surface-container-low'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".csv,.txt,.xml,.pdf"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <CloudUpload size={48} className="mx-auto text-on-surface-variant" aria-hidden="true" />
          <p className="font-label-md mt-space-sm">
            Haz clic para seleccionar o arrastra archivos aquí
          </p>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Extractos: {SUPPORTED_BANKS.join(', ')} · CFDI 3.3 y 4.0: XML timbrado
          </p>
        </label>

        <label className="mt-space-sm flex items-start gap-2.5 rounded-xl border border-outline-variant/70 bg-surface-container-low px-3 py-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={forzarOcrImagen}
            disabled={status === 'working'}
            onChange={(e) => setForzarOcrImagen(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-outline-variant accent-secondary"
          />
          <span className="text-xs leading-snug text-on-surface">
            <span className="font-medium">Convertir PDF a imagen antes de extraer (OCR directo)</span>
            <span className="block text-on-surface-variant">
              Recomendado si el estado de cuenta tiene columnas complejas o si la lectura de texto digital falló.
            </span>
          </span>
        </label>

        {status !== 'idle' && (
          <div className="mt-space-md space-y-space-xs">
            <div className="w-full bg-surface-container-high h-2 rounded-full overflow-hidden">
              <div
                className="bg-secondary h-full transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="font-body-sm text-on-surface-variant">{message}</p>
          </div>
        )}

        {status === 'preview' && previewActual && (
          <section className="mt-space-md rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-on-surface">
                  Vista previa editable · {previewActual.fileName}
                </h3>
                <p className="text-xs text-on-surface-variant">
                  {previewActual.etiqueta} · {previewActual.parseResult.metadata.bank_name} ·{' '}
                  {previewActual.rows.length} movimiento(s) por confirmar
                  {pdfQueue.length > 1 ? ` · Quedan ${pdfQueue.length - 1} archivo(s)` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={agregarFilaPdf}
                disabled={confirmandoPdf}
                className="inline-flex items-center gap-1 rounded-lg border border-outline-variant px-2.5 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-low"
              >
                <Plus size={14} aria-hidden="true" />
                Agregar fila
              </button>
            </div>

            {(() => {
              const totalCargos = previewActual.rows
                .filter((r) => r.transaction_type === 'debit')
                .reduce((acc, r) => acc + (Number.isFinite(Number(r.amount)) ? Number(r.amount) : 0), 0);
              const totalAbonos = previewActual.rows
                .filter((r) => r.transaction_type === 'credit')
                .reduce((acc, r) => acc + (Number.isFinite(Number(r.amount)) ? Number(r.amount) : 0), 0);
              return (
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="rounded-lg bg-surface-container-low p-2">
                    <span className="text-on-surface-variant">Filas</span>
                    <p className="font-semibold text-on-surface">{previewActual.rows.length}</p>
                  </div>
                  <div className="rounded-lg bg-surface-container-low p-2">
                    <span className="text-on-surface-variant">Cargos</span>
                    <p className="font-semibold text-rose-700 tabular-nums">
                      {totalCargos.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}
                    </p>
                  </div>
                  <div className="rounded-lg bg-surface-container-low p-2">
                    <span className="text-on-surface-variant">Abonos</span>
                    <p className="font-semibold text-emerald-700 tabular-nums">
                      {totalAbonos.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}
                    </p>
                  </div>
                </div>
              );
            })()}

            {(previewActual.parseResult.metadata.advertencias?.length ?? 0) > 0 && (
              <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {previewActual.parseResult.metadata.advertencias?.join(' · ')}
              </p>
            )}

            {previewError && (
              <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {previewError}
              </p>
            )}

            <div className="max-h-72 overflow-auto rounded-lg border border-outline-variant">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-surface-container-low text-on-surface-variant">
                  <tr>
                    <th className="p-2">Fecha</th>
                    <th className="p-2">Descripción</th>
                    <th className="p-2">Tipo</th>
                    <th className="p-2 text-right">Monto</th>
                    <th className="w-10 p-2 text-center">Quitar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/60">
                  {previewActual.rows.map((row) => (
                    <tr key={row.id} className="align-top">
                      <td className="p-1.5">
                        <input
                          type="date"
                          aria-label="Fecha del movimiento"
                          value={row.transaction_date}
                          disabled={confirmandoPdf}
                          onChange={(e) => actualizarFilaPdf(row.id, { transaction_date: e.target.value })}
                          className="rounded border border-outline-variant bg-surface px-2 py-1 text-xs"
                        />
                      </td>
                      <td className="min-w-[300px] p-1.5">
                        <textarea
                          rows={2}
                          aria-label="Descripción del movimiento"
                          title={row.description}
                          value={row.description}
                          disabled={confirmandoPdf}
                          onChange={(e) => actualizarFilaPdf(row.id, { description: e.target.value })}
                          className="w-full resize-y rounded border border-outline-variant bg-surface px-2 py-1 text-xs leading-snug"
                        />
                      </td>
                      <td className="p-1.5">
                        <select
                          aria-label="Tipo de movimiento"
                          value={row.transaction_type}
                          disabled={confirmandoPdf}
                          onChange={(e) =>
                            actualizarFilaPdf(row.id, {
                              transaction_type: e.target.value === 'credit' ? 'credit' : 'debit',
                            })
                          }
                          className="rounded border border-outline-variant bg-surface px-2 py-1 text-xs"
                        >
                          <option value="debit">Cargo</option>
                          <option value="credit">Abono</option>
                        </select>
                      </td>
                      <td className="p-1.5">
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          aria-label="Monto del movimiento"
                          value={row.amount}
                          disabled={confirmandoPdf}
                          onChange={(e) => actualizarFilaPdf(row.id, { amount: e.target.value })}
                          className="w-28 rounded border border-outline-variant bg-surface px-2 py-1 text-right text-xs tabular-nums"
                        />
                      </td>
                      <td className="p-1.5 text-center">
                        <button
                          type="button"
                          onClick={() => eliminarFilaPdf(row.id)}
                          disabled={confirmandoPdf}
                          aria-label="Eliminar movimiento"
                          className="rounded p-1 text-on-surface-variant hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                  {previewActual.rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-on-surface-variant">
                        No quedan movimientos en la vista previa.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={descartarPdfActual}
                disabled={confirmandoPdf}
                className="rounded-lg border border-outline-variant px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-low"
              >
                Descartar PDF
              </button>
              <button
                type="button"
                onClick={() => void confirmarPdfActual()}
                disabled={confirmandoPdf || previewActual.rows.length === 0}
                className="rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary disabled:opacity-50"
              >
                {confirmandoPdf
                  ? 'Importando…'
                  : `Confirmar importación (${previewActual.rows.length})`}
              </button>
            </div>
          </section>
        )}

        {outcomes.length > 0 && (
          <div className="mt-space-md space-y-space-sm">
            <div className="grid grid-cols-3 gap-space-sm">
              <div className="p-space-sm rounded-lg bg-surface-container-low text-center">
                <p className="font-headline-sm">{totalInserted}</p>
                <p className="font-label-xs text-on-surface-variant">Insertados</p>
              </div>
              <div className="p-space-sm rounded-lg bg-surface-container-low text-center">
                <p className="font-headline-sm">{totalDuplicated}</p>
                <p className="font-label-xs text-on-surface-variant">Duplicados</p>
              </div>
              <div className="p-space-sm rounded-lg bg-surface-container-low text-center">
                <p className="font-headline-sm">{totalErrors}</p>
                <p className="font-label-xs text-on-surface-variant">Errores</p>
              </div>
            </div>

            {outcomes.map((o, i) => (
              <div
                key={`${o.fileName}-${i}`}
                className={`p-space-sm rounded-lg border-l-2 ${
                  o.kind === 'error'
                    ? 'bg-error-container/20 border-error'
                    : 'bg-surface-container-low border-tertiary-fixed-dim'
                }`}
              >
                <p className="font-label-md break-all">{o.fileName}</p>
                <p className="font-body-sm text-on-surface-variant">{o.message}</p>
                {o.kind === 'error' && pdfsReintentoOcr[o.fileName] && status !== 'working' && (
                  <button
                    type="button"
                    onClick={() => void reintentarPdfComoImagen(pdfsReintentoOcr[o.fileName]!)}
                    className="mt-2 inline-flex items-center rounded-lg border border-secondary/40 bg-secondary-container/40 px-3 py-1.5 text-xs font-medium text-on-secondary-container hover:bg-secondary-container/70"
                  >
                    Reintentar convirtiendo PDF a imagen (OCR)
                  </button>
                )}

                {o.parseErrors.length > 0 && (
                  <details className="mt-space-xs">
                    <summary className="font-label-xs text-on-surface-variant cursor-pointer">
                      {o.parseErrors.length} fila(s) no importadas — ver detalle
                    </summary>
                    <ul className="mt-space-xs space-y-0.5 max-h-40 overflow-y-auto">
                      {o.parseErrors.map((e, j) => (
                        <li key={j} className="font-data-mono-sm text-on-surface-variant">
                          fila {e.row} · {e.field}: {e.message}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
          </div>
        )}

        {confirmarCierre && status === 'working' && (
          <p role="alert" className="mt-space-md rounded-lg border border-amber-300 bg-amber-50 p-space-sm font-body-sm text-amber-900">
            La importación sigue en curso. Si cierras ahora, el trabajo en segundo plano se pierde. Pulsa «Cerrar» otra vez para confirmar, o cancela el trabajo y conserva el resultado parcial.
          </p>
        )}
        <div className="flex justify-end gap-space-sm mt-space-lg">
          {status === 'working' && (
            <button
              type="button"
              onClick={cancelarTrabajo}
              className="px-4 py-2 rounded-lg border border-outline-variant font-label-md"
            >
              Cancelar trabajo
            </button>
          )}
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 rounded-lg bg-surface-container-low font-label-md hover:bg-surface-container"
          >
            {status === 'done' ? 'Cerrar' : confirmarCierre ? 'Confirmar cierre' : 'Cancelar'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
