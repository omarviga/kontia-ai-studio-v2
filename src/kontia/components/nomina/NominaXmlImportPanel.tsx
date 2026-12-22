/**
 * KONTIA — Panel de importación masiva de recibos XML de nómina
 * ---------------------------------------------------------------------------
 * Permite subir paquetes `.zip` o múltiples `.xml` (CFDI tipo N) directamente
 * dentro del módulo de Nómina con vista previa, detección estricta por UUID y
 * huella SHA-256 (contra el servidor y dentro del mismo lote), filtrado de
 * filas y confirmación exclusiva de recibos nuevos.
 */
import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  FileArchive,
  RefreshCw,
  Search,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { Button } from "@/kontia/components/ui/button";
import { invalidarTrasImportarCfdi } from "@/kontia/lib/invalidarCfdi";
import {
  confirmarPaqueteRecibosNomina,
  MAX_RECIBOS_NOMINA_LOTE,
  prepararPaqueteRecibosNomina,
  verificarDuplicadosPaqueteNomina,
  type ItemPaqueteReciboNomina,
  type ProgresoPaqueteNomina,
  type ResultadoConfirmacionNomina,
  type VistaPreviaPaqueteNomina,
} from "@/kontia/services/nomina/importarRecibosXmlNomina";

const dinero = (n: number | undefined) =>
  n === undefined
    ? "—"
    : n.toLocaleString("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 2 });

type FiltroEstado = "todos" | "nuevo" | "duplicado" | "error";

export interface NominaXmlImportPanelProps {
  organizationId: string | null;
  legalEntityId: string | null;
  empresaRfc: string | null;
  userId: string | null;
  onImportado?: (() => void) | undefined;
}

function badgeDuplicado(item: ItemPaqueteReciboNomina): { label: string; className: string } {
  if (item.duplicadoPor === "uuid_conflicto") {
    return {
      label: "Conflicto UUID",
      className: "bg-red-500/15 text-red-700 dark:text-red-300",
    };
  }
  const origenTxt = item.duplicadoOrigen === "lote" ? "Lote" : "Servidor";
  const porTxt = item.duplicadoPor === "hash" ? "Hash" : "UUID";
  return {
    label: `Duplicado · ${porTxt} (${origenTxt})`,
    className: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  };
}

export function NominaXmlImportPanel({
  organizationId,
  legalEntityId,
  empresaRfc,
  userId,
  onImportado,
}: NominaXmlImportPanelProps) {
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);

  const [vistaPrevia, setVistaPrevia] = useState<VistaPreviaPaqueteNomina | null>(null);
  const [nombrePaquete, setNombrePaquete] = useState<string>("");
  const [progreso, setProgreso] = useState<ProgresoPaqueteNomina | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ResultadoConfirmacionNomina | null>(null);
  const [filtroEstado, setFiltroEstado] = useState<FiltroEstado>("todos");
  const [busqueda, setBusqueda] = useState<string>("");

  const sinContexto = !organizationId || !legalEntityId || !userId;

  const limpiar = () => {
    setVistaPrevia(null);
    setNombrePaquete("");
    setProgreso(null);
    setError(null);
    setResultado(null);
    setFiltroEstado("todos");
    setBusqueda("");
    if (inputRef.current) inputRef.current.value = "";
  };

  const procesarArchivos = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || !organizationId || !legalEntityId) return;
    const files = Array.from(fileList);
    setOcupado(true);
    setError(null);
    setResultado(null);
    setVistaPrevia(null);
    setFiltroEstado("todos");
    setBusqueda("");
    setNombrePaquete(
      files.length === 1 ? (files[0]?.name ?? "paquete.xml") : `${files.length} archivos`,
    );

    try {
      const vp = await prepararPaqueteRecibosNomina({
        files,
        organizationId,
        legalEntityId,
        rfcEmpresa: empresaRfc ?? "",
        onProgress: setProgreso,
      });
      setVistaPrevia(vp);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al analizar el paquete de recibos XML.");
    } finally {
      setOcupado(false);
      setProgreso(null);
    }
  };

  const reintentarVerificacion = async () => {
    if (!vistaPrevia || !organizationId || !legalEntityId) return;
    setOcupado(true);
    setError(null);
    try {
      const vp = await verificarDuplicadosPaqueteNomina({
        items: vistaPrevia.items,
        organizationId,
        legalEntityId,
        onProgress: setProgreso,
      });
      setVistaPrevia(vp);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "No se pudo reintentar la verificación contra el servidor.",
      );
    } finally {
      setOcupado(false);
      setProgreso(null);
    }
  };

  const confirmarImportacion = async () => {
    if (!vistaPrevia || !organizationId || !legalEntityId || !userId) return;
    setOcupado(true);
    setError(null);
    setResultado(null);
    try {
      const res = await confirmarPaqueteRecibosNomina({
        vistaPrevia,
        organizationId,
        legalEntityId,
        userId,
        rfcEmpresa: empresaRfc ?? "",
        onProgress: setProgreso,
      });
      setResultado(res);
      if (res.importados > 0) {
        await invalidarTrasImportarCfdi(qc);
        onImportado?.();
      }
      // Re-evaluamos la vista previa para reflejar inmediatamente lo ya importado como duplicado.
      if (res.importados > 0) {
        const uuidsSet = new Set(res.uuidsImportados.map((u) => u.toUpperCase()));
        const actualizados = vistaPrevia.items.map((it) => {
          if (it.uuid && uuidsSet.has(it.uuid.toUpperCase())) {
            return {
              ...it,
              estado: "duplicado" as const,
              duplicado: true,
              duplicadoOrigen: "servidor" as const,
              duplicadoPor: "uuid" as const,
              duplicadoMotivo: "Recién importado en este lote.",
            };
          }
          return it;
        });
        const resumenActualizado = {
          ...vistaPrevia.resumen,
          nuevos: actualizados.filter((i) => i.estado === "nuevo").length,
          duplicadosServidor: actualizados.filter(
            (i) => i.estado === "duplicado" && i.duplicadoOrigen === "servidor",
          ).length,
          duplicadosLote: actualizados.filter(
            (i) => i.estado === "duplicado" && i.duplicadoOrigen === "lote",
          ).length,
          totalNetoNuevo: actualizados
            .filter((i) => i.estado === "nuevo")
            .reduce((acc, i) => acc + (i.neto ?? 0), 0),
        };
        setVistaPrevia({ items: actualizados, resumen: resumenActualizado });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al importar los recibos XML.");
    } finally {
      setOcupado(false);
      setProgreso(null);
    }
  };

  const totalDuplicados = vistaPrevia
    ? vistaPrevia.resumen.duplicadosServidor + vistaPrevia.resumen.duplicadosLote
    : 0;

  const itemsFiltrados = useMemo(() => {
    if (!vistaPrevia) return [];
    const q = busqueda.trim().toLowerCase();
    return vistaPrevia.items.filter((it) => {
      if (filtroEstado !== "todos" && it.estado !== filtroEstado) return false;
      if (!q) return true;
      return (
        it.nombreArchivo.toLowerCase().includes(q) ||
        (it.uuid ?? "").toLowerCase().includes(q) ||
        (it.xmlHash ?? "").toLowerCase().includes(q) ||
        (it.rfcReceptor ?? "").toLowerCase().includes(q) ||
        (it.nombreReceptor ?? "").toLowerCase().includes(q) ||
        (it.numEmpleado ?? "").toLowerCase().includes(q)
      );
    });
  }, [vistaPrevia, filtroEstado, busqueda]);

  const totalOmitidosResultado = resultado
    ? resultado.omitidosDuplicadosServidor +
      resultado.omitidosDuplicadosLote +
      resultado.omitidosDuplicadosRevalidacion
    : 0;

  return (
    <section
      aria-label="Importar paquetes masivos de recibos XML de nómina"
      className="rounded-xl border border-outline-variant bg-surface-container-low p-space-md space-y-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-label-md font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-primary shrink-0" />
            Importación masiva de recibos XML de nómina (anti-duplicados)
          </h2>
          <p className="font-label-xs text-on-surface-variant mt-1">
            Carga paquetes <strong>.zip</strong> o múltiples <strong>.xml</strong> (hasta{" "}
            {MAX_RECIBOS_NOMINA_LOTE} recibos tipo <strong>N</strong>). Cada archivo se valida por{" "}
            <strong>UUID</strong> y huella <strong>SHA-256</strong> contra el servidor y dentro del
            mismo lote: los duplicados y conflictos se bloquean estrictamente.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <label className="cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-on-primary font-label-xs font-semibold hover:opacity-90 transition-opacity has-[:disabled]:opacity-40 has-[:disabled]:cursor-not-allowed">
            <FileArchive className="w-3.5 h-3.5" />
            <span>{ocupado ? "Procesando…" : "Seleccionar ZIP o XML"}</span>
            <input
              ref={inputRef}
              type="file"
              aria-label="Seleccionar paquete ZIP o archivos XML de nómina"
              multiple
              accept=".xml,.zip,text/xml,application/xml,application/zip"
              disabled={ocupado || sinContexto}
              onChange={(e) => {
                void procesarArchivos(e.target.files);
              }}
              className="sr-only"
            />
          </label>
          {vistaPrevia && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={ocupado}
              onClick={limpiar}
            >
              Limpiar
            </Button>
          )}
        </div>
      </div>

      {progreso && (
        <div className="rounded-lg bg-surface-container-high px-3 py-2 flex items-center justify-between gap-3">
          <span className="font-label-xs text-on-surface">
            {progreso.fase === "leyendo"
              ? "Leyendo y validando XML de nómina…"
              : progreso.fase === "verificando"
                ? "Verificando UUID y SHA-256 en servidor y lote…"
                : "Importando recibos nuevos…"}
          </span>
          <span className="font-label-xs font-semibold tabular-nums">
            {progreso.hechos} / {progreso.total}
          </span>
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-error-container/40 border-l-2 border-error px-3 py-2">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}

      {resultado && (
        <div
          role="status"
          className="rounded-lg bg-emerald-500/10 border-l-2 border-emerald-600 px-3 py-2 space-y-1"
        >
          <p className="font-label-xs text-emerald-800 dark:text-emerald-300 font-semibold flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            {resultado.importados} recibo(s) importado(s) · {totalOmitidosResultado} duplicado(s)
            omitido(s)
            {resultado.errores.length > 0 ? ` · ${resultado.errores.length} error(es)` : ""}
          </p>
          <p className="font-label-xs text-on-surface-variant tabular-nums">
            Omitidos: {resultado.omitidosDuplicadosServidor} en servidor ·{" "}
            {resultado.omitidosDuplicadosLote} en el lote
            {resultado.omitidosDuplicadosRevalidacion > 0
              ? ` · ${resultado.omitidosDuplicadosRevalidacion} en revalidación final`
              : ""}
            .
          </p>
          {resultado.errores.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-error">
              {resultado.errores.slice(0, 5).map((er, idx) => (
                <li key={`${er.nombreArchivo}-${idx}`}>
                  {er.nombreArchivo}: {er.motivo}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {vistaPrevia && (
        <div className="space-y-3 pt-1">
          {/* Resumen KPI */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                Paquete
              </p>
              <p className="font-label-md font-bold tabular-nums mt-0.5">
                {vistaPrevia.resumen.totalLeidos}
              </p>
              <p className="font-label-xs text-on-surface-variant truncate" title={nombrePaquete}>
                {nombrePaquete || "XML"}
              </p>
            </div>
            <div className="rounded-lg border border-emerald-600/40 bg-emerald-500/5 p-2.5">
              <p className="font-label-xs uppercase tracking-wider text-emerald-800 dark:text-emerald-300">
                Nuevos listos
              </p>
              <p className="font-label-md font-bold tabular-nums mt-0.5 text-emerald-800 dark:text-emerald-300">
                {vistaPrevia.resumen.nuevos}
              </p>
              <p className="font-label-xs text-on-surface-variant tabular-nums">
                {dinero(vistaPrevia.resumen.totalNetoNuevo)}
              </p>
            </div>
            <div className="rounded-lg border border-amber-600/40 bg-amber-500/5 p-2.5">
              <p className="font-label-xs uppercase tracking-wider text-amber-800 dark:text-amber-300">
                Dup. servidor
              </p>
              <p className="font-label-md font-bold tabular-nums mt-0.5 text-amber-800 dark:text-amber-300">
                {vistaPrevia.resumen.duplicadosServidor}
              </p>
              <p className="font-label-xs text-on-surface-variant">UUID / SHA-256</p>
            </div>
            <div className="rounded-lg border border-amber-600/40 bg-amber-500/5 p-2.5">
              <p className="font-label-xs uppercase tracking-wider text-amber-800 dark:text-amber-300">
                Dup. lote
              </p>
              <p className="font-label-md font-bold tabular-nums mt-0.5 text-amber-800 dark:text-amber-300">
                {vistaPrevia.resumen.duplicadosLote}
              </p>
              <p className="font-label-xs text-on-surface-variant">Repetidos en ZIP</p>
            </div>
            <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                Errores
              </p>
              <p
                className={`font-label-md font-bold tabular-nums mt-0.5 ${
                  vistaPrevia.resumen.errores > 0 ? "text-error" : ""
                }`}
              >
                {vistaPrevia.resumen.errores}
              </p>
              <p className="font-label-xs text-on-surface-variant">
                {vistaPrevia.resumen.conflictosUuid > 0
                  ? `${vistaPrevia.resumen.conflictosUuid} conflicto(s) UUID`
                  : "Bloqueados"}
              </p>
            </div>
          </div>

          {/* Bloqueo fail-closed si falla la verificación contra el servidor */}
          {!vistaPrevia.resumen.verificacionServidorOk && (
            <div
              role="alert"
              className="rounded-lg border-l-2 border-error bg-error-container/40 px-3 py-2.5 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-error shrink-0 mt-0.5" />
                <div>
                  <p className="font-label-xs font-semibold text-on-error-container">
                    Verificación contra el servidor incompleta — importación bloqueada
                  </p>
                  <p className="font-label-xs text-on-error-container/90 mt-0.5">
                    {vistaPrevia.resumen.advertenciaServidor ??
                      "No se pudo comprobar qué UUID y huellas SHA-256 ya existen."}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={ocupado}
                onClick={() => void reintentarVerificacion()}
                className="gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Reintentar verificación
              </Button>
            </div>
          )}

          {/* Barra de filtros + búsqueda */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar recibos">
              {(
                [
                  { id: "todos", label: `Todos (${vistaPrevia.resumen.totalLeidos})` },
                  { id: "nuevo", label: `Solo nuevos (${vistaPrevia.resumen.nuevos})` },
                  { id: "duplicado", label: `Solo duplicados (${totalDuplicados})` },
                  { id: "error", label: `Con error (${vistaPrevia.resumen.errores})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFiltroEstado(tab.id)}
                  className={`px-2.5 py-1 rounded-lg font-label-xs font-medium border transition-colors ${
                    filtroEstado === tab.id
                      ? "bg-primary text-on-primary border-primary"
                      : "bg-surface-container-lowest text-on-surface-variant border-outline-variant hover:bg-surface-container-high"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <label className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-on-surface-variant absolute left-2.5 pointer-events-none" />
              <input
                type="search"
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                placeholder="Buscar UUID, hash, RFC o empleado…"
                aria-label="Buscar en vista previa de nómina"
                className="pl-8 pr-3 py-1 rounded-lg border border-outline-variant bg-surface-container-lowest font-label-xs w-64"
              />
            </label>
          </div>

          {/* Tabla de vista previa */}
          <div className="max-h-72 overflow-auto rounded-lg border border-outline-variant bg-surface-container-lowest">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 bg-surface-container-high z-10">
                <tr className="border-b border-outline-variant text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant">
                  <th className="py-2 px-3">Archivo / Empleado</th>
                  <th className="py-2 px-3">Periodo</th>
                  <th className="py-2 px-3">UUID / SHA-256</th>
                  <th className="py-2 px-3 text-right">Neto</th>
                  <th className="py-2 px-3">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant text-xs">
                {itemsFiltrados.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 px-3 text-center text-on-surface-variant">
                      Sin recibos que coincidan con el filtro seleccionado.
                    </td>
                  </tr>
                ) : (
                  itemsFiltrados.map((it) => {
                    const dupBadge = it.estado === "duplicado" ? badgeDuplicado(it) : null;
                    return (
                      <tr key={`${it.index}-${it.nombreArchivo}`} className="hover:bg-surface-container-high/30">
                        <td className="py-2 px-3 max-w-[240px]">
                          <p className="font-medium truncate" title={it.nombreArchivo}>
                            {it.nombreArchivo}
                          </p>
                          {(it.rfcReceptor || it.nombreReceptor) && (
                            <p className="font-label-xs text-on-surface-variant truncate">
                              {it.numEmpleado ? `#${it.numEmpleado} · ` : ""}
                              {it.rfcReceptor}
                              {it.nombreReceptor ? ` · ${it.nombreReceptor}` : ""}
                            </p>
                          )}
                        </td>
                        <td className="py-2 px-3 whitespace-nowrap tabular-nums">
                          <span className="font-medium">{it.periodo ?? "—"}</span>
                          {it.fechaPago && (
                            <span className="block font-label-xs text-on-surface-variant">
                              {it.fechaPago}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px]">
                          {it.uuid ? (
                            <span title={it.uuid} className="block">
                              {it.uuid.slice(0, 18)}…
                            </span>
                          ) : (
                            <span className="text-on-surface-variant">—</span>
                          )}
                          {it.xmlHash && (
                            <span
                              title={`SHA-256: ${it.xmlHash}`}
                              className="block text-[10px] text-on-surface-variant"
                            >
                              sha256:{it.xmlHash.slice(0, 12)}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right tabular-nums whitespace-nowrap font-medium">
                          {dinero(it.neto)}
                        </td>
                        <td className="py-2 px-3 min-w-[200px]">
                          {it.estado === "nuevo" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-label-xs font-medium bg-emerald-500/15 text-emerald-800 dark:text-emerald-300">
                              <CheckCircle2 className="w-3 h-3" />
                              Nuevo
                            </span>
                          )}
                          {it.estado === "duplicado" && dupBadge && (
                            <div>
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-label-xs font-medium ${dupBadge.className}`}
                              >
                                <AlertTriangle className="w-3 h-3" />
                                {dupBadge.label}
                              </span>
                              {it.duplicadoMotivo && (
                                <p className="font-label-xs text-on-surface-variant mt-0.5">
                                  {it.duplicadoMotivo}
                                </p>
                              )}
                            </div>
                          )}
                          {it.estado === "error" && (
                            <div>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-label-xs font-medium bg-red-500/15 text-red-700 dark:text-red-300">
                                <XCircle className="w-3 h-3" />
                                Error
                              </span>
                              {it.error && (
                                <p className="font-label-xs text-error mt-0.5">{it.error}</p>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Barra de confirmación */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="font-label-xs text-on-surface-variant tabular-nums">
              {vistaPrevia.resumen.nuevos} nuevo(s) · {totalDuplicados} duplicado(s) bloqueado(s) ·{" "}
              {vistaPrevia.resumen.errores} con error
              {vistaPrevia.resumen.periodos.length > 0
                ? ` · Periodos: ${vistaPrevia.resumen.periodos.join(", ")}`
                : ""}
            </p>
            <Button
              type="button"
              disabled={
                ocupado ||
                sinContexto ||
                vistaPrevia.resumen.nuevos === 0 ||
                !vistaPrevia.resumen.verificacionServidorOk
              }
              onClick={() => void confirmarImportacion()}
            >
              {ocupado
                ? "Importando…"
                : `Importar ${vistaPrevia.resumen.nuevos} recibo(s) nuevo(s)`}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
