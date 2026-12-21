// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Expediente de una obligación fiscal
 * ---------------------------------------------------------------------------
 * Un estado sin archivo no es evidencia. Este modal reúne:
 *  · el resumen de la obligación y su cálculo persistido;
 *  · los archivos del expediente (cálculo, acuse, comprobante, declaración, otro);
 *  · la descarga del papel de trabajo XLSX.
 *
 * El bucket es privado: los archivos se abren con URL firmada de 1 hora. Si la migración 0107
 * no está aplicada, el modal explica la situación y mantiene disponible el papel de trabajo.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import {
  dineroObligacion,
  ETIQUETAS_ESTADO,
  type ObligacionRow,
} from '@/kontia/services/obligacionesService';
import {
  eliminarEvidenciaObligacion,
  esMigracionEvidenciaPendiente,
  ETIQUETAS_EVIDENCIA,
  listarEvidenciasObligacion,
  subirEvidenciaObligacion,
  TAMANO_MAXIMO_EVIDENCIA,
  TIPOS_EVIDENCIA_OBLIGACION,
  urlFirmadaEvidencia,
  type ObligacionEvidencia,
  type TipoEvidenciaObligacion,
} from '@/kontia/services/obligacionEvidenciaService';
import { descargarPapelTrabajo } from '@/kontia/services/papelTrabajoObligacion';
import {
  crearPagoIsn,
  crearProvisionIsn,
  estadoParaIsn,
  persistirCalculoIsn,
} from '@/kontia/services/isnService';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

const VARIANTE_EVIDENCIA: Record<
  TipoEvidenciaObligacion,
  'success' | 'warning' | 'danger' | 'info' | 'neutral'
> = {
  calculo: 'info',
  acuse: 'success',
  comprobante_pago: 'warning',
  declaracion: 'info',
  otro: 'neutral',
};

const bytes = (n: number): string =>
  n >= 1024 * 1024 ? `${(n / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

export function ExpedienteObligacionModal({
  obligacion,
  evidenciasIniciales,
  migracionPendiente,
  onClose,
  onCambio,
}: {
  obligacion: ObligacionRow;
  evidenciasIniciales: ObligacionEvidencia[];
  migracionPendiente: boolean;
  onClose: () => void;
  onCambio: () => void;
}) {
  const [evidencias, setEvidencias] = useState<ObligacionEvidencia[]>(evidenciasIniciales);
  const [cargando, setCargando] = useState(!migracionPendiente);
  const [instalacionPendiente, setInstalacionPendiente] = useState(migracionPendiente);
  const [tipo, setTipo] = useState<TipoEvidenciaObligacion>('acuse');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [nota, setNota] = useState('');
  const [subiendo, setSubiendo] = useState(false);
  const [abriendo, setAbriendo] = useState<string | null>(null);
  const [eliminando, setEliminando] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  // ISN estatal: cálculo (base × tasa), provisión y pago contra el pasivo.
  const esIsn = obligacion.obligationKey === 'isn_estatal';
  const [inputsIsn, setInputsIsn] = useState<Record<string, unknown>>(
    () => (obligacion.calculationInputs ?? {}) as Record<string, unknown>
  );
  const [baseIsn, setBaseIsn] = useState(() =>
    typeof obligacion.calculationInputs?.base_remuneraciones === 'number'
      ? String(obligacion.calculationInputs.base_remuneraciones)
      : ''
  );
  const [estadoIsn, setEstadoIsn] = useState(() =>
    typeof obligacion.calculationInputs?.estado === 'string'
      ? obligacion.calculationInputs.estado
      : ''
  );
  const [fechaPagoIsn, setFechaPagoIsn] = useState(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [accionIsn, setAccionIsn] = useState<'calcular' | 'provision' | 'pago' | null>(null);
  const dialogo = useRef<HTMLElement>(null);
  const inputArchivo = useRef<HTMLInputElement>(null);

  const cargar = useCallback(async (): Promise<ObligacionEvidencia[]> => {
    if (migracionPendiente) return [];
    setCargando(true);
    try {
      const lista = await listarEvidenciasObligacion(obligacion.id);
      setEvidencias(lista);
      setInstalacionPendiente(false);
      return lista;
    } catch (e) {
      if (esMigracionEvidenciaPendiente(e)) {
        setInstalacionPendiente(true);
      } else {
        setError((e as Error).message);
      }
      return [];
    } finally {
      setCargando(false);
    }
  }, [obligacion.id, migracionPendiente]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const previo = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogo.current?.focus();
    const alTeclear = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', alTeclear);
    return () => {
      document.body.style.overflow = previo;
      document.removeEventListener('keydown', alTeclear);
    };
  }, [onClose]);

  // ISN estatal: sin cálculo previo se toma el estado del domicilio fiscal del
  // cliente (`client_profiles.state`); si no está, se deja en '' (sin inventar
  // un default como «Guanajuato» para una entidad ajena).
  useEffect(() => {
    if (typeof obligacion.calculationInputs?.estado === 'string') return;
    if (estadoIsn) return;
    let vivo = true;
    void (async () => {
      const estado = await estadoParaIsn({
        organizationId: obligacion.organizationId,
        legalEntityId: obligacion.legalEntityId,
      });
      if (!vivo) return;
      setEstadoIsn(estado ?? '');
    })();
    return () => {
      vivo = false;
    };
  }, [obligacion.id, obligacion.calculationInputs, obligacion.organizationId, obligacion.legalEntityId, estadoIsn]);

  const subir = async () => {
    if (!archivo || subiendo) return;
    setError(null);
    setAviso(null);
    setSubiendo(true);
    try {
      const previas = evidencias;
      const guardada = await subirEvidenciaObligacion({
        obligationId: obligacion.id,
        kind: tipo,
        archivo,
        note: nota,
      });
      await cargar();
      setArchivo(null);
      setNota('');
      if (inputArchivo.current) inputArchivo.current.value = '';
      const yaEstaba = previas.some((e) => e.id === guardada.id);
      setAviso(
        yaEstaba
          ? `El archivo ya estaba registrado como «${ETIQUETAS_EVIDENCIA[guardada.kind]}».`
          : 'Archivo agregado al expediente.'
      );
      onCambio();
    } catch (e) {
      if (esMigracionEvidenciaPendiente(e)) {
        setInstalacionPendiente(true);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setSubiendo(false);
    }
  };

  const abrir = async (evidencia: ObligacionEvidencia) => {
    setError(null);
    // Abrir la pestaña dentro del gesto del usuario evita que el navegador la bloquee
    // después de esperar la URL firmada.
    const ventana = window.open('', '_blank');
    if (!ventana) {
      setError('El navegador bloqueó la ventana. Permite ventanas emergentes para abrir el archivo.');
      return;
    }
    ventana.opener = null;
    setAbriendo(evidencia.id);
    try {
      const url = await urlFirmadaEvidencia(evidencia);
      ventana.location.href = url;
    } catch (e) {
      ventana.close();
      if (esMigracionEvidenciaPendiente(e)) {
        setInstalacionPendiente(true);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setAbriendo(null);
    }
  };

  const eliminar = async (evidencia: ObligacionEvidencia) => {
    if (!window.confirm(`¿Eliminar «${evidencia.fileName}» del expediente? Esta acción no se puede deshacer.`)) {
      return;
    }
    setError(null);
    setAviso(null);
    setEliminando(evidencia.id);
    try {
      await eliminarEvidenciaObligacion(evidencia);
      await cargar();
      setAviso('Archivo eliminado del expediente.');
      onCambio();
    } catch (e) {
      if (esMigracionEvidenciaPendiente(e)) {
        setInstalacionPendiente(true);
      } else {
        setError((e as Error).message);
      }
    } finally {
      setEliminando(null);
    }
  };

  const ejecutarIsn = async (accion: 'calcular' | 'provision' | 'pago') => {
    if (accionIsn) return;
    setError(null);
    setAviso(null);
    setAccionIsn(accion);
    try {
      const ctx = {
        organizationId: obligacion.organizationId,
        legalEntityId: obligacion.legalEntityId,
        obligationId: obligacion.id,
      };
      if (accion === 'calcular') {
        const base = Number(baseIsn);
        if (!Number.isFinite(base) || base < 0) {
          throw new Error('Captura la base de remuneraciones gravadas del mes (mayor o igual a cero).');
        }
        const r = await persistirCalculoIsn({ ...ctx, baseRemuneraciones: base, estado: estadoIsn });
        setInputsIsn(r.payload);
        setAviso(
          `ISN calculado: ${dineroObligacion(r.calculo.isn)} (${r.calculo.estado}, tasa ${r.calculo.tasaPorcentaje} %). Vence ${r.calculo.dueDate}.`
        );
      } else if (accion === 'provision') {
        const r = await crearProvisionIsn(ctx);
        setAviso(
          `Provisión ISN creada como propuesta borrador por ${dineroObligacion(r.importe)} (Debe Gasto ISN / Haber ISN por pagar). Aprúebala en Contabilidad.`
        );
      } else {
        const r = await crearPagoIsn({ ...ctx, fechaPago: fechaPagoIsn });
        setAviso(
          `Pago ISN registrado como propuesta borrador por ${dineroObligacion(r.importe)} (Debe ISN por pagar / Haber Bancos). Adjunta abajo el acuse y el comprobante de pago.`
        );
      }
      onCambio();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAccionIsn(null);
    }
  };

  const periodo = `${obligacion.periodYear}-${String(obligacion.periodMonth).padStart(2, '0')}`;

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-start justify-center overflow-y-auto bg-primary/40 p-3 backdrop-blur-sm sm:p-6 lg:pl-[264px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogo}
        role="dialog"
        aria-modal="true"
        aria-labelledby="expediente-obligacion-titulo"
        tabIndex={-1}
        className="my-2 w-full max-w-4xl rounded-xl border border-outline-variant bg-surface-container-lowest shadow-xl focus:outline-none"
      >
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-outline-variant p-space-md">
          <div className="min-w-0">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Expediente · {periodo}
            </p>
            <h2
              id="expediente-obligacion-titulo"
              className="mt-1 font-headline-sm font-bold text-on-surface"
            >
              {obligacion.obligationName}
            </h2>
            <p className="mt-1 font-body-sm text-on-surface-variant">
              Vence {obligacion.dueDate} · {obligacion.fundamento ?? 'Sin fundamento registrado'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="neutral" size="sm">
              {ETIQUETAS_ESTADO[obligacion.status]}
            </Badge>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Cerrar
            </Button>
          </div>
        </header>

        <div className="space-y-4 p-space-md">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Calculado</p>
              <p className="mt-1 font-body-sm font-semibold tabular-nums">
                {dineroObligacion(obligacion.calculatedAmount)}
              </p>
            </div>
            <div className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Presentado</p>
              <p className="mt-1 font-body-sm font-semibold tabular-nums">
                {dineroObligacion(obligacion.presentedAmount)}
              </p>
            </div>
            <div className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Pagado</p>
              <p className="mt-1 font-body-sm font-semibold tabular-nums">
                {dineroObligacion(obligacion.paidAmount)}
              </p>
            </div>
            <div className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Cálculo</p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                {obligacion.calculationHash
                  ? `Hash ${obligacion.calculationHash.slice(0, 18)}…`
                  : 'Sin cálculo registrado'}
              </p>
              {obligacion.calculationStale && (
                <Badge variant="warning" size="sm" className="mt-1">
                  Recalcular
                </Badge>
              )}
            </div>
          </div>

          {esIsn && (
            <section className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-sm font-semibold uppercase tracking-wider">
                ISN estatal — cálculo, provisión y pago
              </p>
              <p className="mt-1 font-body-sm text-on-surface-variant">
                ISN = base de remuneraciones gravadas del mes × tasa estatal. Guanajuato: 3 %,
                vence el día 22 del mes siguiente (Ley de Hacienda de Guanajuato, art. 10).
                Otros estados requieren confirmación del contador (TODO del catálogo).
              </p>
              {inputsIsn.tipo === 'isn' && (
                <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  <div className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Estado</p>
                    <p className="mt-1 font-body-sm font-semibold">{String(inputsIsn.estado ?? '—')}</p>
                  </div>
                  <div className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Base gravada</p>
                    <p className="mt-1 font-body-sm font-semibold tabular-nums">
                      {dineroObligacion(
                        typeof inputsIsn.base_remuneraciones === 'number' ? inputsIsn.base_remuneraciones : null
                      )}
                    </p>
                  </div>
                  <div className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Tasa</p>
                    <p className="mt-1 font-body-sm font-semibold tabular-nums">
                      {typeof inputsIsn.tasa_porcentaje === 'number' ? `${inputsIsn.tasa_porcentaje} %` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">ISN</p>
                    <p className="mt-1 font-body-sm font-semibold tabular-nums">
                      {dineroObligacion(typeof inputsIsn.importe === 'number' ? inputsIsn.importe : null)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">Vence</p>
                    <p className="mt-1 font-body-sm font-semibold tabular-nums">
                      {typeof inputsIsn.due_date === 'string' ? inputsIsn.due_date : obligacion.dueDate}
                    </p>
                  </div>
                </div>
              )}
              <div className="mt-3 grid gap-2 md:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="font-label-xs text-on-surface-variant">Estado</span>
                  <input
                    value={estadoIsn}
                    onChange={(e) => setEstadoIsn(e.target.value)}
                    className={INPUT}
                    placeholder="Estado"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label-xs text-on-surface-variant">Base de remuneraciones gravadas</span>
                  <input
                    value={baseIsn}
                    onChange={(e) => setBaseIsn(e.target.value)}
                    inputMode="decimal"
                    className={INPUT}
                    placeholder="0.00"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-label-xs text-on-surface-variant">Fecha de pago</span>
                  <input
                    type="date"
                    value={fechaPagoIsn}
                    onChange={(e) => setFechaPagoIsn(e.target.value)}
                    className={INPUT}
                  />
                </label>
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void ejecutarIsn('calcular')} disabled={accionIsn !== null}>
                  {accionIsn === 'calcular' ? 'Calculando…' : 'Calcular ISN'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void ejecutarIsn('provision')}
                  disabled={accionIsn !== null}
                >
                  {accionIsn === 'provision' ? 'Creando…' : 'Crear provisión'}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void ejecutarIsn('pago')}
                  disabled={accionIsn !== null}
                >
                  {accionIsn === 'pago' ? 'Registrando…' : 'Registrar pago'}
                </Button>
              </div>
              <p className="mt-2 font-label-xs text-on-surface-variant">
                Provisión y pago nacen como propuestas borrador (Debe Gasto ISN / Haber ISN por
                pagar; al pagar: Debe ISN por pagar / Haber Bancos). El acuse y el comprobante se
                adjuntan en «Agregar archivo» de este expediente.
              </p>
            </section>
          )}

          {instalacionPendiente && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-space-sm">
              <p className="font-label-sm font-semibold text-amber-800">
                El expediente de archivos aún no está habilitado
              </p>
              <p className="mt-1 font-body-sm text-amber-800">
                Falta aplicar la migración <code>0107</code> (tabla <code>tax_obligation_evidence</code> y
                bucket privado <code>tax-evidence</code>). Un administrador puede ejecutarla con{' '}
                <code>npm run db:push</code> usando <code>SUPABASE_ACCESS_TOKEN</code>. Mientras tanto,
                el papel de trabajo y el estado de la obligación siguen disponibles.
              </p>
            </div>
          )}

          {(error || aviso) && (
            <p
              className={`font-body-sm ${error ? 'text-rose-800' : 'text-emerald-800'}`}
              role={error ? 'alert' : 'status'}
            >
              {error ?? aviso}
            </p>
          )}

          <section className="rounded-lg border border-outline-variant p-space-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-label-sm font-semibold uppercase tracking-wider">
                Archivos del expediente
              </p>
              <p className="font-label-xs text-on-surface-variant">
                {cargando ? 'Cargando…' : `${evidencias.length} archivo(s)`}
              </p>
            </div>

            {evidencias.length === 0 && !cargando ? (
              <p className="mt-2 font-body-sm text-on-surface-variant">
                {instalacionPendiente
                  ? 'El expediente de archivos estará disponible al aplicar la migración 0107.'
                  : 'Todavía no hay archivos. Sube el acuse, el comprobante de pago o el cálculo firmado.'}
              </p>
            ) : (
              <ul className="mt-2 space-y-2">
                {evidencias.map((e) => (
                  <li
                    key={e.id}
                    className="rounded-lg border border-outline-variant bg-surface-container-low p-space-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant={VARIANTE_EVIDENCIA[e.kind]} size="sm">
                            {ETIQUETAS_EVIDENCIA[e.kind]}
                          </Badge>
                          <p className="truncate font-body-sm font-semibold" title={e.fileName}>
                            {e.fileName}
                          </p>
                        </div>
                        <p className="mt-1 font-label-xs text-on-surface-variant">
                          {bytes(e.sizeBytes)} · {new Date(e.createdAt).toLocaleString('es-MX')} · SHA-256{' '}
                          {e.fileHash.slice(0, 16)}…
                        </p>
                        {e.note && (
                          <p className="mt-1 font-body-sm text-on-surface-variant">{e.note}</p>
                        )}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => void abrir(e)}
                          disabled={abriendo === e.id || instalacionPendiente}
                        >
                          {abriendo === e.id ? 'Abriendo…' : 'Abrir'}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => void eliminar(e)}
                          disabled={eliminando === e.id || instalacionPendiente}
                        >
                          {eliminando === e.id ? 'Eliminando…' : 'Eliminar'}
                        </Button>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-sm font-semibold uppercase tracking-wider">Agregar archivo</p>
            <p className="mt-1 font-label-xs text-on-surface-variant">
              PDF, XML, PNG, JPG o WEBP · máximo {Math.round(TAMANO_MAXIMO_EVIDENCIA / (1024 * 1024))} MB ·
              SHA-256 al guardar.
            </p>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="font-label-xs text-on-surface-variant">Tipo de evidencia</span>
                <select
                  value={tipo}
                  onChange={(e) => setTipo(e.target.value as TipoEvidenciaObligacion)}
                  className={INPUT}
                  disabled={instalacionPendiente || subiendo}
                >
                  {TIPOS_EVIDENCIA_OBLIGACION.map((t) => (
                    <option key={t} value={t}>
                      {ETIQUETAS_EVIDENCIA[t]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-label-xs text-on-surface-variant">Archivo</span>
                <input
                  ref={inputArchivo}
                  type="file"
                  accept=".pdf,.xml,.png,.jpg,.jpeg,.webp,application/pdf,application/xml,text/xml,image/png,image/jpeg,image/webp"
                  onChange={(e) => setArchivo(e.target.files?.[0] ?? null)}
                  className={`${INPUT} file:mr-2 file:rounded-md file:border-0 file:bg-surface-container-high file:px-2 file:py-1 file:font-label-xs file:text-on-surface`}
                  disabled={instalacionPendiente || subiendo}
                />
              </label>
            </div>
            <label className="mt-2 flex flex-col gap-1">
              <span className="font-label-xs text-on-surface-variant">Nota (opcional)</span>
              <textarea
                value={nota}
                onChange={(e) => setNota(e.target.value)}
                maxLength={500}
                rows={2}
                placeholder="Ej. Acuse de la declaración mensual, folio o aclaración."
                className={INPUT}
                disabled={instalacionPendiente || subiendo}
              />
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={() => void subir()}
                disabled={!archivo || subiendo || instalacionPendiente}
              >
                {subiendo ? 'Subiendo…' : 'Subir al expediente'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => descargarPapelTrabajo(obligacion, evidencias)}
              >
                Descargar papel de trabajo (XLSX)
              </Button>
              {archivo && (
                <span className="font-label-xs text-on-surface-variant">
                  {archivo.name} · {bytes(archivo.size)}
                </span>
              )}
            </div>
          </section>

          <p className="font-label-xs text-on-surface-variant">
            El expediente es privado. Los archivos se abren con enlaces firmados que caducan en una
            hora. KONTIA conserva el SHA-256 para detectar sustituciones; no presenta declaraciones
            ante el SAT.
          </p>
        </div>
      </section>
    </div>,
    document.body,
  );
}
