// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useRef, useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UploadCloud } from "lucide-react";
import { useAuth } from "../../contexts/AuthContext";
import {
  prepareInvoiceXml,
  savePreparedInvoice,
  readInvoiceXml,
  type PreparedInvoice,
} from "../../services/invoiceImport";
import { parseInvoicePaperXml } from "../../services/invoicePaper";
import { invoiceDate } from "../../services/invoicePresentation";
import { parseREP, esComplementoDePago } from "../../services/importer/parsers/rep";
import { importarRep } from "../../services/repService";
import { requestDeadline } from "../../services/requestDeadline";
import type { CanonicalRep } from "../../types/importer";
import {
  MAX_ARCHIVOS_LOTE,
  MAX_BYTES_ARCHIVO,
  MAX_BYTES_ZIP,
  validarArchivo,
  validarLote,
} from "../../lib/limitesImportacion";
import { extraerXmlDeZip } from "../../lib/zipImport";
import { invalidarTrasImportarCfdi } from "../../lib/invalidarCfdi";
import { ejecutarEnCola } from "../../lib/colaConcurrencia";
import { getSupabase } from "../../lib/supabase";
import {
  detectarTipoCfdi,
  enrutarYGuardarCfdiXml,
  type TipoCfdiEnrutado,
} from "../../services/xml/enrutarCfdiXml";
import { agruparErroresImportacion } from "../../lib/erroresImportacion";
import { sha256Hex } from "../../services/bandejaInteligente/dfn";
import {
  detectarDuplicadosLote,
  type ItemParaDetectarDuplicado,
} from "../../services/xml/detectarDuplicadosLote";

const ENCODER_UTF8 = new TextEncoder();

type Row = {
  name: string;
  uuid?: string;
  xmlHash?: string;
  tipoCfdi?: TipoCfdiEnrutado;
  resolvedDirection?: "issued" | "received";
  prepared?: PreparedInvoice;
  rep?: CanonicalRep;
  rawDfnXml?: string;
  error?: string;
  status?: string;
  duplicado?: boolean;
  duplicadoOrigen?: "servidor" | "lote";
  duplicadoPor?: "uuid" | "hash" | "uuid_conflicto";
  duplicadoMotivo?: string;
  advertencias?: string[];
};

function etiquetaBadgeRow(r: Row): string | null {
  if (r.tipoCfdi === "P") return "REP";
  if (r.tipoCfdi === "N") return "Nómina";
  if (r.tipoCfdi === "T") return "Traslado";
  if (r.resolvedDirection) return r.resolvedDirection === "issued" ? "Emitida" : "Recibida";
  return null;
}

function detectarDireccionXml(xml: string, rfcEntidad: string): "issued" | "received" {
  const rfcNorm = rfcEntidad.trim().toUpperCase();
  const paper = parseInvoicePaperXml(xml);
  const emisor = paper.issuer.rfc.trim().toUpperCase();
  const receptor = paper.receiver.rfc.trim().toUpperCase();
  if (emisor === rfcNorm) return "issued";
  if (receptor === rfcNorm) return "received";
  throw new Error(
    `Ni el emisor (${emisor}) ni el receptor (${receptor}) corresponden al RFC ${rfcNorm}.`,
  );
}

export function InvoiceImportPanel({
  org,
  entity,
  rfc,
  direction = "auto",
  defaultOpen = false,
  onImported,
}: {
  org: string;
  entity: string;
  rfc: string;
  direction?: "issued" | "received" | "auto";
  defaultOpen?: boolean;
  onImported?: () => void;
}) {
  const { user, activeRole } = useAuth();
  const cache = useQueryClient();
  const [open, setOpen] = useState(defaultOpen);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [soloErrores, setSoloErrores] = useState(false);
  const [soloDuplicados, setSoloDuplicados] = useState(false);
  const [duplicadoAdvertencia, setDuplicadoAdvertencia] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [resultado, setResultado] = useState<{
    importadas: number;
    existentes: number;
    omitidosDuplicados: number;
    errores: number;
    parciales: number;
    porDestino: { ie: number; rep: number; nomina: number; traslado: number };
  } | null>(null);
  const [progreso, setProgreso] = useState({ hechos: 0, total: 0 });
  const [fase, setFase] = useState<"preparando" | "guardando" | null>(null);
  const [cancelado, setCancelado] = useState(false);
  const alive = useRef(true);
  const lock = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const cancelar = () => {
    abortRef.current?.abort();
    setCancelado(true);
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  if (!["owner", "admin", "accountant", "treasury"].includes(activeRole ?? "")) return null;

  async function prepare(files: File[]) {
    if (lock.current) return;
    lock.current = true;
    setOpen(true);
    setBusy(true);
    setCancelado(false);
    setFase("preparando");
    setSoloErrores(false);
    setSoloDuplicados(false);
    setDuplicadoAdvertencia(null);
    setResultado(null);
    abortRef.current = new AbortController();
    const signal = abortRef.current.signal;
    const next: Row[] = [];
    try {
      const xmls: Array<{ name: string; xml: string; byteLength: number }> = [];
      const lecturas = await ejecutarEnCola(
        files,
        { concurrencia: 8, signal },
        async (file) => {
          if (/\.zip$/i.test(file.name)) {
            try {
              const bytes = new Uint8Array(await file.arrayBuffer());
              if (bytes.length > MAX_BYTES_ZIP)
                throw new Error(`ZIP mayor a ${Math.round(MAX_BYTES_ZIP / 1024 / 1024)} MB`);
              const extraidos = extraerXmlDeZip(bytes);
              if (extraidos.length === 0) {
                return {
                  xmls: [] as Array<{ name: string; xml: string; byteLength: number }>,
                  errorRow: { name: file.name, error: "El ZIP no contiene archivos .xml" } as Row,
                };
              }
              return {
                xmls: extraidos.map((x) => ({
                  name: x.name,
                  xml: x.xml,
                  byteLength: x.byteLength ?? ENCODER_UTF8.encode(x.xml).length,
                })),
                errorRow: null as Row | null,
              };
            } catch (e) {
              return {
                xmls: [] as Array<{ name: string; xml: string; byteLength: number }>,
                errorRow: { name: file.name, error: `ZIP inválido: ${(e as Error).message}` } as Row,
              };
            }
          }
          try {
            if (!file.size || file.size > MAX_BYTES_ARCHIVO)
              throw new Error(
                `Archivo vacío o mayor a ${Math.round(MAX_BYTES_ARCHIVO / 1024 / 1024)} MB`,
              );
            const xml = await readInvoiceXml(file);
            return {
              xmls: [{ name: file.name, xml, byteLength: file.size }],
              errorRow: null as Row | null,
            };
          } catch (e) {
            return {
              xmls: [] as Array<{ name: string; xml: string; byteLength: number }>,
              errorRow: { name: file.name, error: (e as Error).message } as Row,
            };
          }
        },
      );

      for (const lec of lecturas) {
        if (!lec) continue;
        if (lec.errorRow) next.push(lec.errorRow);
        if (lec.xmls.length > 0) xmls.push(...lec.xmls);
      }

      const rechazo = validarLote(xmls.map((x) => ({ size: x.byteLength })));
      if (rechazo) {
        setRows([{ name: "Selección", error: rechazo }]);
        return;
      }

      setProgreso({ hechos: 0, total: xmls.length });
      let ultimoProgresoMs = 0;
      const preparados = await ejecutarEnCola(
        xmls,
        {
          concurrencia: 8,
          signal,
          cederCada: 16,
          onAvance: (hechos, total) => {
            const ahora = performance.now();
            if (alive.current && (hechos === total || ahora - ultimoProgresoMs >= 80)) {
              ultimoProgresoMs = ahora;
              setProgreso({ hechos, total });
            }
          },
        },
        async ({ name, xml, byteLength }): Promise<Row> => {
          const invalido = validarArchivo(name, byteLength);
          if (invalido) {
            return { name, error: invalido };
          }
          try {
            const tipoCfdi = detectarTipoCfdi(xml);
            if (tipoCfdi === "P" || esComplementoDePago(xml)) {
              const rep = await parseREP(xml);
              const rfcNorm = rfc.trim().toUpperCase();
              const emisorRep = rep.issuer_rfc.trim().toUpperCase();
              const receptorRep = rep.receiver_rfc.trim().toUpperCase();
              const dirRep: "issued" | "received" =
                direction === "auto"
                  ? emisorRep === rfcNorm
                    ? "issued"
                    : receptorRep === rfcNorm
                      ? "received"
                      : (() => {
                          throw new Error(`El REP no corresponde al RFC ${rfcNorm}.`);
                        })()
                  : direction;
              const rfcEsperado = dirRep === "issued" ? emisorRep : receptorRep;
              if (rfcEsperado !== rfcNorm) {
                throw new Error(
                  `El RFC ${dirRep === "issued" ? "emisor" : "receptor"} del REP no corresponde a la empresa seleccionada.`,
                );
              }
              return {
                name,
                uuid: rep.uuid.toUpperCase(),
                xmlHash: rep.xml_hash,
                rep,
                tipoCfdi: "P",
                resolvedDirection: dirRep,
              };
            }
            if (tipoCfdi === "N" || tipoCfdi === "T") {
              const paper = parseInvoicePaperXml(xml);
              const dirXml =
                tipoCfdi === "N" || direction === "auto"
                  ? detectarDireccionXml(xml, rfc)
                  : direction;
              return {
                name,
                uuid: paper.uuid.toUpperCase(),
                xmlHash: sha256Hex(xml),
                rawDfnXml: xml,
                tipoCfdi,
                resolvedDirection: dirXml,
                advertencias: [
                  tipoCfdi === "N"
                    ? "Se enviará al Buzón Inteligente DFN (Nómina)."
                    : "Se enviará al Buzón Inteligente DFN (Traslado / Carta Porte).",
                ],
              };
            }
            const dirXml = direction === "auto" ? detectarDireccionXml(xml, rfc) : direction;
            const prepared = await prepareInvoiceXml(name, xml, rfc, dirXml, byteLength);
            return {
              name,
              uuid: prepared.cfdi.uuid.toUpperCase(),
              xmlHash: prepared.cfdi.xml_hash,
              prepared,
              tipoCfdi,
              resolvedDirection: dirXml,
              advertencias: prepared.advertencias,
            };
          } catch (e) {
            return { name, error: (e as Error).message };
          }
        },
      );
      for (const p of preparados) {
        if (p) next.push(p);
      }

      // Verificar duplicados contra el servidor (UUID y hash XML) y dentro del mismo lote.
      if (!signal.aborted && org && entity) {
        const candidatos: ItemParaDetectarDuplicado[] = [];
        next.forEach((r, idx) => {
          if ((r.prepared || r.rep || r.rawDfnXml) && r.tipoCfdi && (r.uuid || r.xmlHash)) {
            candidatos.push({
              index: idx,
              tipoCfdi: r.tipoCfdi,
              uuid: r.uuid ?? "",
              xmlHash: r.xmlHash ?? "",
            });
          }
        });
        if (candidatos.length > 0) {
          const dupRes = await detectarDuplicadosLote({
            organizationId: org,
            legalEntityId: entity,
            items: candidatos,
          });
          for (const [idx, info] of dupRes.porIndice.entries()) {
            next[idx] = {
              ...next[idx],
              duplicado: true,
              duplicadoOrigen: info.origen,
              duplicadoPor: info.por,
              duplicadoMotivo: info.motivo,
            };
          }
          if (dupRes.advertencia && alive.current) {
            setDuplicadoAdvertencia(dupRes.advertencia);
          }
        }
      }

      if (alive.current) setRows(next);
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        setFase(null);
        setProgreso({ hechos: 0, total: 0 });
      }
    }
  }

  async function save() {
    if (lock.current || !user) return;
    lock.current = true;
    setBusy(true);
    setCancelado(false);
    setFase("guardando");
    abortRef.current = new AbortController();
    const signal = abortRef.current.signal;
    setResultado(null);
    let importadas = 0;
    let existentes = 0;
    const omitidosDuplicados = rows.filter((r) => r.duplicado).length;
    let errores = 0;
    let parciales = 0;
    const porDestino = { ie: 0, rep: 0, nomina: 0, traslado: 0 };
    const fallidos = new Set<number>();
    const porCompletar = new Set<number>();
    try {
      const pendientes = rows
        .map((r, i) => ({ r, i }))
        .filter(
          ({ r }) =>
            (r.prepared || r.rep || r.rawDfnXml) &&
            !r.duplicado &&
            r.status !== "imported" &&
            r.status !== "existing" &&
            r.status !== "repaired",
        );
      setProgreso({ hechos: 0, total: pendientes.length });
      // Precarga única de entidad activa y hermanas para evitar N*2 consultas por XML.
      let prefetchedEntityRfc: string | undefined;
      let prefetchedSiblingByRfc: Record<string, { id: string; rfc: string }> | undefined;
      try {
        const sb = getSupabase();
        const { data: entidadesOrg } = await sb
          .from("legal_entities")
          .select("id, rfc")
          .eq("organization_id", org);
        if (Array.isArray(entidadesOrg) && entidadesOrg.length > 0) {
          const actual = entidadesOrg.find((e) => String(e.id) === entity);
          if (actual?.rfc) {
            prefetchedEntityRfc = String(actual.rfc);
            const mapa: Record<string, { id: string; rfc: string }> = {};
            for (const e of entidadesOrg) {
              const idEnt = String(e.id);
              const rfcEnt = String(e.rfc ?? "").trim().toUpperCase();
              if (idEnt !== entity && rfcEnt) {
                mapa[rfcEnt] = { id: idEnt, rfc: rfcEnt };
              }
            }
            prefetchedSiblingByRfc = mapa;
          }
        }
      } catch {
        // Fallback silencioso a validación individual dentro de savePreparedInvoice.
      }

      const actualizacionesPendientes = new Map<
        number,
        { error?: string; status?: string; advertenciasExtra?: string[] }
      >();
      let hechos = 0;
      let ultimoFlushMs = performance.now();

      const flushEstado = (forzar = false) => {
        const ahora = performance.now();
        if (!alive.current) return;
        if (!forzar && actualizacionesPendientes.size < 15 && ahora - ultimoFlushMs < 120) {
          return;
        }
        ultimoFlushMs = ahora;
        setProgreso({ hechos, total: pendientes.length });
        if (actualizacionesPendientes.size === 0) return;
        const lote = new Map(actualizacionesPendientes);
        actualizacionesPendientes.clear();
        setRows((old) =>
          old.map((rr, j) => {
            const patch = lote.get(j);
            if (!patch) return rr;
            return {
              ...rr,
              error: patch.error,
              status: patch.status ?? rr.status,
              advertencias: patch.advertenciasExtra?.length
                ? [...(rr.advertencias ?? []), ...patch.advertenciasExtra]
                : rr.advertencias,
            };
          }),
        );
      };

      await ejecutarEnCola(
        pendientes,
        { concurrencia: 10, signal },
        async ({ r, i }) => {
          try {
            if (r.rep) {
              const repResult = await requestDeadline(
                () => importarRep(r.rep!, { organizationId: org, legalEntityId: entity }),
                {
                  timeoutMs: 30000,
                  signal,
                  timeoutMessage:
                    "El complemento de pago no respondió en 30 segundos; reinténtalo.",
                },
              );
              importadas++;
              porDestino.rep++;
              const advertenciasExtra = [
                ...(repResult.advertencias ?? []),
                ...(repResult.sin_relacionar?.length
                  ? [
                      `Importado sin relacionar: ${repResult.sin_relacionar.length} factura(s) relacionada(s) aún no están importadas; el pago se resolverá al importarlas.`,
                    ]
                  : []),
              ];
              actualizacionesPendientes.set(i, { status: "imported", advertenciasExtra });
            } else if (r.rawDfnXml) {
              const routed = await requestDeadline(
                () =>
                  enrutarYGuardarCfdiXml(r.name, r.rawDfnXml!, {
                    organizationId: org,
                    legalEntityId: entity,
                    userId: user.id,
                    rfc,
                    direction: r.resolvedDirection ?? direction,
                  }),
                {
                  timeoutMs: 30000,
                  signal,
                  timeoutMessage: "El comprobante no respondió en 30 segundos; reinténtalo.",
                },
              );
              if (routed.status === "existing") existentes++;
              else importadas++;
              if (routed.tipo === "N") porDestino.nomina++;
              else porDestino.traslado++;
              actualizacionesPendientes.set(i, {
                status: routed.status,
                advertenciasExtra: routed.advertencias ?? [],
              });
            } else {
              const dirEfectiva =
                r.resolvedDirection ?? (direction === "auto" ? "received" : direction);
              const result = await requestDeadline(
                () =>
                  savePreparedInvoice(r.prepared!, {
                    organizationId: org,
                    legalEntityId: entity,
                    userId: user.id,
                    rfc,
                    direction: dirEfectiva,
                    ...(prefetchedEntityRfc !== undefined ? { prefetchedEntityRfc } : {}),
                    ...(prefetchedSiblingByRfc !== undefined ? { prefetchedSiblingByRfc } : {}),
                  }),
                {
                  timeoutMs: 30000,
                  signal,
                  timeoutMessage:
                    "La factura no respondió en 30 segundos; puede no haberse guardado, reinténtala.",
                },
              );
              if (result.status === "imported") importadas++;
              else if (result.status === "imported_with_pending") {
                parciales++;
                porCompletar.add(i);
              } else existentes++;
              porDestino.ie++;
              const advertenciasExtra = [
                ...(result.pendingWarning ? [result.pendingWarning] : []),
                ...(result.dualProjected
                  ? [
                      "Proyección dual creada: se registró como ingreso y gasto en ambas empresas de la organización.",
                    ]
                  : []),
                ...(result.dfnWarning ? [result.dfnWarning] : []),
              ];
              actualizacionesPendientes.set(i, { status: result.status, advertenciasExtra });
            }
          } catch (e) {
            if (signal.aborted) return;
            errores++;
            fallidos.add(i);
            actualizacionesPendientes.set(i, {
              error: (e as Error).message,
              status: "error",
            });
          }
          hechos++;
          flushEstado(false);
        },
      );
      flushEstado(true);
      await invalidarTrasImportarCfdi(cache);
      await cache.invalidateQueries({ queryKey: ["rep-followup", org] });
      if (importadas > 0) onImported?.();
      if (alive.current) {
        setResultado({
          importadas,
          existentes,
          omitidosDuplicados,
          errores,
          parciales,
          porDestino,
        });
        const conservar = new Set([...fallidos, ...porCompletar]);
        setRows((old) =>
          fallidos.size || porCompletar.size ? old.filter((_, j) => conservar.has(j)) : [],
        );
        if (fallidos.size) setSoloErrores(true);
      }
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        setFase(null);
        setProgreso({ hechos: 0, total: 0 });
      }
    }
  }

  const duplicados = rows.filter((r) => r.duplicado);
  const pending = rows.filter(
    (r) =>
      (r.prepared || r.rep || r.rawDfnXml) &&
      !r.duplicado &&
      r.status !== "imported" &&
      r.status !== "existing" &&
      r.status !== "repaired",
  );
  const errores = rows.filter((r) => r.error);
  const listos = rows.filter((r) => (r.prepared || r.rep || r.rawDfnXml) && !r.duplicado);
  const descargarErrores = () => {
    const csv = [
      "archivo,error",
      ...errores.map((r) => `"${r.name}","${(r.error ?? "").replace(/"/g, '""')}"`),
    ].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "errores-importacion.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const etiquetaDireccion =
    direction === "issued"
      ? "Emitidas"
      : direction === "received"
        ? "Recibidas"
        : "Emitidas o Recibidas (auto-detectadas por RFC)";

  return (
    <section
      aria-label="Importación manual de XML o ZIP"
      className="portfolio-panel space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <UploadCloud size={18} className="text-primary" aria-hidden="true" />
          <span className="font-label-md font-semibold">Subida manual de XML / ZIP del SAT</span>
        </div>
        <button
          className="recon-secondary"
          disabled={busy}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Ocultar importador" : "Subir XML o ZIP"}
        </button>
      </div>

      {open && (
        <>
          <p className="font-body-sm text-on-surface-variant">
            Empresa RFC <strong>{rfc}</strong> · {etiquetaDireccion}. Revisa la previsualización y
            confirma para guardar tus comprobantes en el sistema.
          </p>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (!busy) void prepare(Array.from(e.dataTransfer.files ?? []));
            }}
            className={`mt-2 rounded-xl border-2 border-dashed p-6 text-center transition ${
              dragOver
                ? "border-primary bg-primary/5"
                : "border-outline-variant bg-surface-container-low"
            }`}
          >
            <UploadCloud size={26} className="mx-auto mb-2 text-primary" aria-hidden="true" />
            <p className="text-sm font-semibold">
              {dragOver
                ? "Suelta los XML o ZIP aquí"
                : "Arrastra aquí tus XML del SAT o un archivo .ZIP"}
            </p>
            <p className="mt-1 text-xs text-on-surface-variant">o bien</p>
            <label className="mt-2 inline-block cursor-pointer rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:opacity-95">
              Seleccionar archivos (.xml / .zip)
              <input
                type="file"
                multiple
                accept=".xml,.zip,application/xml,text/xml,application/zip"
                disabled={busy}
                className="hidden"
                onChange={(e) => {
                  void prepare(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
            </label>
            <p className="mt-2 text-xs text-on-surface-variant">
              Hasta {MAX_ARCHIVOS_LOTE} XML · 2 MB c/u · acepta I, E, P (REP), N (Nómina) y T
              (Traslado)
            </p>
          </div>

          {busy && (
            <div className="flex flex-wrap items-center gap-3">
              <p role="status">
                {fase === "preparando"
                  ? `Preparando… ${progreso.hechos} de ${progreso.total}`
                  : `Guardando… ${progreso.hechos} de ${progreso.total}`}
              </p>
              <button
                type="button"
                className="rounded-lg border border-outline-variant px-3 py-1.5 text-sm font-semibold"
                onClick={cancelar}
              >
                Cancelar
              </button>
            </div>
          )}

          {cancelado && !busy && (
            <p role="status">
              Operación cancelada. Se conserva lo ya preparado o guardado hasta ese momento.
            </p>
          )}

          {resultado && (
            <div
              className={`rounded-lg border p-4 ${resultado.errores || resultado.parciales ? "border-amber-300 bg-amber-50" : "border-emerald-200 bg-emerald-50"}`}
              role="status"
            >
              <p className="font-semibold">
                {resultado.errores || resultado.parciales
                  ? "Lote guardado con errores"
                  : "✓ Lote guardado"}
              </p>
              <p className="mt-1 text-sm">
                {resultado.importadas} importadas · {resultado.omitidosDuplicados} duplicados
                omitidos · {resultado.existentes} ya existentes · {resultado.errores} con error ·{" "}
                {resultado.parciales} parciales
                {(resultado.porDestino.ie > 0 ||
                  resultado.porDestino.rep > 0 ||
                  resultado.porDestino.nomina > 0 ||
                  resultado.porDestino.traslado > 0) && (
                  <>
                    {" "}
                    — Destinos:{" "}
                    {[
                      resultado.porDestino.ie > 0 ? `${resultado.porDestino.ie} I/E` : null,
                      resultado.porDestino.rep > 0 ? `${resultado.porDestino.rep} REP` : null,
                      resultado.porDestino.nomina > 0
                        ? `${resultado.porDestino.nomina} Nómina`
                        : null,
                      resultado.porDestino.traslado > 0
                        ? `${resultado.porDestino.traslado} Traslado`
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </>
                )}
                {resultado.errores || resultado.parciales
                  ? " — las facturas con error o parciales se conservan abajo para reintentarlas"
                  : ""}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {(resultado.errores > 0 || resultado.parciales > 0) && (
                  <button
                    type="button"
                    className="rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-on-primary disabled:opacity-50"
                    disabled={busy}
                    onClick={() => void save()}
                  >
                    Reintentar fallidos ({resultado.errores + resultado.parciales})
                  </button>
                )}
                <button
                  type="button"
                  className="rounded-lg border border-outline-variant px-3 py-1.5 text-sm font-semibold"
                  onClick={() => {
                    setResultado(null);
                    setRows([]);
                    setSoloErrores(false);
                    setSoloDuplicados(false);
                  }}
                >
                  Cargar otro lote
                </button>
              </div>
            </div>
          )}

          {duplicadoAdvertencia && (
            <p
              role="status"
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900"
            >
              Aviso al validar duplicados: {duplicadoAdvertencia}
            </p>
          )}

          {!!rows.length && (
            <>
              <div className="-mx-4 border-b border-outline-variant bg-white px-4 py-2 shadow-sm">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xs">
                    <strong>{listos.length}</strong> nuevos · <strong>{duplicados.length}</strong>{" "}
                    duplicados · <strong>{errores.length}</strong> con error · {rows.length}{" "}
                    seleccionados
                  </span>
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={soloErrores}
                      onChange={(e) => {
                        setSoloErrores(e.target.checked);
                        if (e.target.checked) setSoloDuplicados(false);
                      }}
                    />
                    Solo errores
                  </label>
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={soloDuplicados}
                      onChange={(e) => {
                        setSoloDuplicados(e.target.checked);
                        if (e.target.checked) setSoloErrores(false);
                      }}
                    />
                    Solo duplicados ({duplicados.length})
                  </label>
                  {errores.length > 0 && (
                    <button type="button" className="text-xs underline" onClick={descargarErrores}>
                      Descargar errores (CSV)
                    </button>
                  )}
                  <button
                    className="portfolio-primary ml-auto"
                    disabled={busy || !pending.length || !user}
                    onClick={() => void save()}
                  >
                    {busy
                      ? "Guardando…"
                      : pending.length > 0
                        ? `Confirmar importación de ${pending.length} archivo(s) nuevo(s)`
                        : duplicados.length > 0
                          ? `Sin nuevos (${duplicados.length} duplicado(s) omitido(s))`
                          : "Confirmar importación de 0 archivo(s)"}
                  </button>
                </div>
              </div>

              {errores.length > 0 && (
                <div
                  role="status"
                  className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs"
                >
                  <p className="font-semibold">
                    Por qué no entraron {errores.length} de {rows.length} archivos:
                  </p>
                  <ul className="mt-1.5 space-y-2 pl-1">
                    {agruparErroresImportacion(errores).map((grupo) => (
                      <li
                        key={grupo.clave}
                        className="rounded-md border border-amber-200/80 bg-white/70 px-2.5 py-1.5"
                      >
                        <div>
                          <strong>{grupo.cantidad}</strong> · {grupo.mensaje}
                        </div>
                        {grupo.archivosEjemplo.length > 0 && (
                          <div className="mt-0.5 text-[11px] text-amber-900/75">
                            Ej.: {grupo.archivosEjemplo.join(", ")}
                            {grupo.cantidad > grupo.archivosEjemplo.length
                              ? ` y ${grupo.cantidad - grupo.archivosEjemplo.length} más`
                              : ""}
                          </div>
                        )}
                        {grupo.sqlHint && (
                          <div className="mt-1 rounded bg-amber-100/90 px-2 py-1 text-[11px] font-medium text-amber-950">
                            Solución sugerida: {grupo.sqlHint}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="max-h-[60vh] overflow-y-auto pr-1">
                <ul className="space-y-2" aria-live="polite">
                  {(soloErrores ? errores : soloDuplicados ? duplicados : rows).map((r, i) => (
                    <li
                      key={i}
                      className={`rounded-lg border p-3 ${r.duplicado ? "border-amber-300 bg-amber-50/60" : ""}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{r.name}</strong>
                        <div className="flex items-center gap-1.5">
                          {r.duplicado && (
                            <span className="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-950">
                              {r.duplicadoOrigen === "lote" ? "Duplicado (lote)" : "Duplicado"}
                            </span>
                          )}
                          {etiquetaBadgeRow(r) && (
                            <span className="rounded-full bg-surface-container px-2 py-0.5 text-[11px] font-medium text-on-surface-variant">
                              {etiquetaBadgeRow(r)}
                            </span>
                          )}
                        </div>
                      </div>
                      {r.prepared && (
                        <p>
                          {[r.prepared.cfdi.series, r.prepared.cfdi.folio]
                            .filter(Boolean)
                            .join(" ") || "Sin serie / folio"}{" "}
                          · {invoiceDate(r.prepared.cfdi.issue_date)} ·{" "}
                          {r.prepared.cfdi.total_amount} {r.prepared.cfdi.currency}
                        </p>
                      )}
                      {r.prepared && (
                        <p>
                          {r.prepared.cfdi.issuer_name} → {r.prepared.cfdi.receiver_name}
                        </p>
                      )}
                      {r.rep && <p>Complemento de pago (REP) · {r.rep.uuid}</p>}
                      {r.rawDfnXml && (
                        <p>
                          Comprobante tipo{" "}
                          {r.tipoCfdi === "N" ? "N (Nómina)" : "T (Traslado / Carta Porte)"} ·{" "}
                          {r.duplicado
                            ? "se omitirá al confirmar."
                            : "listo para proyectar en DFN."}
                        </p>
                      )}
                      {r.duplicado && r.duplicadoMotivo && (
                        <p role="status" className="text-xs font-medium text-amber-900">
                          {r.duplicadoMotivo} Se omitirá para no duplicar.
                        </p>
                      )}
                      {r.error && (
                        <p role="alert" className="text-red-800">
                          {r.error}
                        </p>
                      )}
                      {r.status === "imported" && (
                        <p>Importado con conceptos y relaciones fiscales.</p>
                      )}
                      {r.advertencias?.map((a, k) => (
                        <p key={k} role="status" className="text-amber-800">
                          {a}
                        </p>
                      ))}
                      {r.status === "error" && (
                        <p>
                          Esta factura no se guardó. Corrige la causa y usa «Reintentar fallidos».
                        </p>
                      )}
                      {r.status === "repaired" && (
                        <p>
                          Conceptos recuperados del mismo XML; sin modificar pagos, estado SAT ni
                          revisión contable.
                        </p>
                      )}
                      {r.status === "imported_with_pending" && (
                        <p role="status" className="text-amber-800">
                          Importado parcial: el documento quedó registrado, pero faltan conceptos o
                          relaciones. Usa «Reintentar fallidos» para completarlo sin volver a subir
                          el XML.
                        </p>
                      )}
                      {r.status === "existing" && (
                        <p>Ya registrado con la misma huella; se conservó sin cambios.</p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            </>
          )}
          <p className="text-xs text-on-surface-variant">
            Revisión estructural local. La autenticidad y el estado SAT requieren una consulta
            específica. Una nota de crédito importada conserva su relación fiscal; su aplicación
            operativa se revisa por separado.
          </p>
        </>
      )}
    </section>
  );
}
