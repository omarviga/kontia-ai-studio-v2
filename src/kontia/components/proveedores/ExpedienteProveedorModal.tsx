/**
 * KONTIA — Expediente documental del proveedor (modal)
 * ---------------------------------------------------------------------------
 * Muestra qué tiene, qué falta y qué está vencido. El estado se calcula con `valid_to`, no se
 * deja al criterio del usuario: un documento vencido no puede verse como vigente.
 *
 * El bucket es privado y los enlaces son URLs firmadas de 1 hora: si se comparte el enlace, deja
 * de funcionar. Es intencional (una CSF tiene datos fiscales del proveedor).
 */
import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/kontia/components/ui/button';
import {
  archivarDocumento,
  DIAS_AVISO,
  TIPOS_DOCUMENTO,
  calcularVencimiento,
  listarDocumentos,
  subirDocumento,
  verificarExpediente,
  type DocumentoProveedor,
  type TipoDocumento,
} from '@/kontia/services/providerDocumentsService';

const COLOR_ESTADO: Record<string, string> = {
  vigente: 'bg-emerald-500/15 text-emerald-800',
  por_vencer: 'bg-amber-500/15 text-amber-800',
  vencido: 'bg-rose-500/15 text-rose-800',
  sin_vigencia: 'bg-surface-container-high text-on-surface-variant',
};

export function ExpedienteProveedorModal(props: {
  providerId: string;
  providerName: string;
  providerRfc: string;
  organizationId: string;
  legalEntityId: string;
  onClose: () => void;
  onCambio?: () => void;
}) {
  const [documentos, setDocumentos] = useState<DocumentoProveedor[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tipo, setTipo] = useState<TipoDocumento>('csf');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [subiendo, setSubiendo] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    try {
      setDocumentos(await listarDocumentos(props.providerId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [props.providerId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const resumen = verificarExpediente(documentos);

  const subir = async () => {
    if (!archivo) {
      setError('Selecciona un archivo.');
      return;
    }
    setSubiendo(true);
    setError(null);
    try {
      await subirDocumento({
        organizationId: props.organizationId,
        legalEntityId: props.legalEntityId,
        providerId: props.providerId,
        documentType: tipo,
        archivo,
        validFrom: validFrom || null,
        validTo: validTo || null,
      });
      setArchivo(null);
      setValidFrom('');
      setValidTo('');
      await cargar();
      props.onCambio?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubiendo(false);
    }
  };

  const quitar = async (doc: DocumentoProveedor) => {
    if (!window.confirm(`¿Archivar «${doc.nombreArchivo}»? El archivo y su hash se conservan como evidencia.`)) {
      return;
    }
    try {
      await archivarDocumento({ id: doc.id });
      await cargar();
      props.onCambio?.();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] bg-black/60 flex items-start justify-center p-4 overflow-y-auto lg:pl-[264px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md mt-10">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-headline-sm font-bold">Expediente · {props.providerName}</h2>
            <p className="font-label-xs text-on-surface-variant">{props.providerRfc}</p>
          </div>
          <Button variant="ghost" size="sm" onClick={props.onClose}>
            cerrar
          </Button>
        </div>

        {error && (
          <div className="mt-3 p-space-sm rounded-lg bg-error-container/25 border-l-2 border-error">
            <p className="font-label-xs text-on-error-container">{error}</p>
          </div>
        )}

        <div
          className={`mt-3 rounded-lg border p-space-sm ${
            resumen.completo
              ? 'border-emerald-700 bg-emerald-500/5'
              : 'border-amber-700 bg-amber-500/5'
          }`}
        >
          <p className="font-label-xs font-semibold">
            {resumen.completo
              ? 'Expediente completo (CSF y 32-D vigentes)'
              : 'Expediente incompleto: hay requisitos sin cumplir'}
          </p>
          {resumen.advertencias.map((a) => (
            <p key={a} className="font-label-xs text-on-surface-variant mt-1">
              {a}
            </p>
          ))}
        </div>

        <section className="mt-4">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Documentos ({documentos.length})
          </p>
          {cargando && <p className="font-label-xs mt-1">Cargando…</p>}
          {!cargando && documentos.length === 0 && (
            <p className="font-label-xs text-on-surface-variant mt-1">
              Sin documentos. Carga al menos la CSF y la opinión 32-D.
            </p>
          )}
          <ul className="mt-1 divide-y divide-outline-variant/50">
            {documentos.map((d) => {
              const venc = calcularVencimiento(d.validTo);
              const nombreTipo =
                TIPOS_DOCUMENTO.find((t) => t.clave === d.documentType)?.nombre ?? d.documentType;
              return (
                <li key={d.id} className="py-1.5 flex flex-wrap items-center gap-2">
                  <span className="font-label-xs flex-1 min-w-[180px]">
                    {nombreTipo}
                    <span className="text-on-surface-variant"> · {d.nombreArchivo}</span>
                  </span>
                  {d.validTo && (
                    <span className="font-label-xs text-on-surface-variant tabular-nums">
                      vence {String(d.validTo).slice(0, 10)}
                    </span>
                  )}
                  <span
                    className={`font-label-xs px-2 py-0.5 rounded-full ${COLOR_ESTADO[venc.estado]}`}
                  >
                    {venc.estado === 'por_vencer' ? `por vencer (${venc.dias}d)` : venc.estado}
                  </span>
                  {d.urlFirmada && (
                    <a
                      href={d.urlFirmada}
                      target="_blank"
                      rel="noreferrer"
                      className="font-label-xs px-2 py-0.5 rounded-lg bg-surface-container-high"
                    >
                      abrir
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => void quitar(d)}
                    className="font-label-xs px-2 py-0.5 rounded-lg text-on-surface-variant"
                  >
                    archivar
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        <section className="mt-4 rounded-lg border border-outline-variant p-space-sm">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Subir documento
          </p>
          <div className="mt-2 grid md:grid-cols-2 gap-2">
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">Tipo</span>
              <select
                value={tipo}
                onChange={(e) => setTipo(e.target.value as TipoDocumento)}
                className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
              >
                {TIPOS_DOCUMENTO.map((t) => (
                  <option key={t.clave} value={t.clave}>
                    {t.nombre}
                    {t.obligatorio ? ' (obligatorio)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">
                Archivo (PDF, PNG, JPG, XML · máx. 10 MB)
              </span>
              <input
                type="file"
                onChange={(e) => setArchivo(e.target.files?.[0] ?? null)}
                className="font-label-xs"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">Vigente desde</span>
              <input
                type="date"
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
                className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">
                Vigente hasta (aviso {DIAS_AVISO} días antes)
              </span>
              <input
                type="date"
                value={validTo}
                onChange={(e) => setValidTo(e.target.value)}
                className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
              />
            </label>
          </div>
          <Button
            variant="primary"
            className="mt-2"
            onClick={() => void subir()}
            disabled={subiendo || !archivo}
          >
            {subiendo ? 'Subiendo…' : 'Subir al expediente'}
          </Button>
        </section>

        <p className="mt-3 font-label-xs text-on-surface-variant">
          El archivo se guarda en un bucket privado. El enlace «abrir» es una URL firmada que
          caduca en 1 hora. Se registra el SHA-256 de cada archivo para detectar sustituciones.
        </p>
      </div>
    </div>,
    document.body,
  );
}
