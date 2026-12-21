// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FiscalDocument, WorkflowStatus } from "../services/bandejaInteligente/dfn";
import { WORKFLOW_ORDER } from "../services/bandejaInteligente/dfn";
import {
  listarDfnResumen,
  cargarDfnDetalle,
  chequearViaticoDeDfn,
  type DfnResumen,
} from "../services/bandejaInteligente/bandejaDfnService";
import { confirmarClasificacion as confirmarClasificacionPersistida } from "../services/contabilidad/clasificacionCfdi";
import { readInvoiceXml, softCancelCfdiPerEntity } from "../services/invoiceImport";
import { enrutarYGuardarCfdiXml } from "../services/xml/enrutarCfdiXml";
import {
  aprobarDfnsPorEmpresa,
  type SupabaseLike,
} from "../services/bandejaInteligente/dfnRepository";
import { generarPolizasBorradorDesdeDfns } from "../services/bandejaInteligente/generarPolizasDesdeDfn";
import { descargarCsv } from "../lib/csvExport";
import { extraerXmlDeZip } from "../lib/zipImport";
import { MAX_BYTES_ZIP } from "../lib/limitesImportacion";
import { getSupabase } from "../lib/supabase";
import { invalidarTrasImportarCfdi } from "../lib/invalidarCfdi";
import { useAuth } from "../contexts/AuthContext";
import type { CanonicalDocument } from "../services/nomina/modeloCanonico";
import type { BusinessContext, TargetSubmodule } from "../services/satGroupingCatalog";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Panel, PanelHeader } from "@/kontia/components/ui/panel";
import { Button } from "@/kontia/components/ui/button";
import { Badge } from "@/kontia/components/ui/badge";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/kontia/components/ui/table";
import { PanelReglasFaltantes } from "@/kontia/components/contabilidad/PanelReglasFaltantes";

const ETIQUETAS: Record<WorkflowStatus, string> = {
  NEW: "Nuevo",
  CLASSIFIED: "Clasificado",
  DEDUCTIBILITY_EVALUATED: "Observado",
  POLICY_DRAFTED: "Borrador de póliza",
  APPROVED: "Aprobado",
  POSTED: "Contabilizado",
  REJECTED: "Cancelado / Rechazado",
};
const VARIANTE: Record<WorkflowStatus, "neutral" | "info" | "warning" | "success" | "danger"> = {
  NEW: "neutral",
  CLASSIFIED: "info",
  DEDUCTIBILITY_EVALUATED: "warning",
  POLICY_DRAFTED: "warning",
  APPROVED: "success",
  POSTED: "success",
  REJECTED: "danger",
};
const DEDU_VARIANTE: Record<string, "neutral" | "info" | "warning" | "success" | "danger"> = {
  DEDUCTIBLE: "success",
  PARCIALMENTE_DEDUCIBLE: "warning",
  NO_DEDUCIBLE: "danger",
  OBSERVADO: "warning",
  NOT_APPLICABLE: "neutral",
};
const ESTADO_CLASIF_VARIANTE: Record<
  string,
  "neutral" | "info" | "warning" | "success" | "danger"
> = {
  suggested: "info",
  review: "warning",
  ambiguous: "danger",
  routed: "neutral",
};
const RAMAS: BusinessContext[] = ["gasto_general", "gasto_venta", "financiero", "costo", "ingreso"];
const SUBMODULOS: TargetSubmodule[] = [
  "gastos",
  "viaticos",
  "caja_chica",
  "activos_fijos",
  "nomina",
  "inventarios",
  "compras",
  "ventas",
];
const inputCls =
  "h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface";

function esResumenExcepcion(r: DfnResumen): boolean {
  if (r.isCancelled || r.workflowStatus === "REJECTED") return false;
  if (r.deductibilityStatus === "NO_DEDUCIBLE" || r.deductibilityStatus === "OBSERVADO")
    return true;
  if (
    r.classification?.summary.status === "ambiguous" ||
    r.classification?.summary.status === "review"
  ) {
    return true;
  }
  return false;
}

function motivosResumen(r: DfnResumen): string[] {
  const m: string[] = [];
  if (r.deductibilityStatus === "NO_DEDUCIBLE") m.push("No deducible");
  if (r.deductibilityStatus === "OBSERVADO") m.push("Deducibilidad observada");
  if (r.classification?.summary.status === "ambiguous") m.push("Clasificación ambigua");
  if (r.classification?.summary.status === "review") m.push("Pendiente de clasificar");
  return m;
}

type PillEstado = "todos" | "nuevos" | "pendientes" | "observados" | "aprobados" | "cancelados";

function coincidePill(r: DfnResumen, pill: PillEstado): boolean {
  if (pill === "todos") return true;
  if (pill === "cancelados") return Boolean(r.isCancelled || r.workflowStatus === "REJECTED");
  if (r.isCancelled || r.workflowStatus === "REJECTED") return false;
  if (pill === "nuevos") return r.workflowStatus === "NEW";
  if (pill === "pendientes") {
    return (
      r.workflowStatus === "NEW" ||
      r.classification?.summary.status === "review" ||
      r.classification?.summary.status === "ambiguous"
    );
  }
  if (pill === "observados") {
    return (
      r.workflowStatus === "DEDUCTIBILITY_EVALUATED" ||
      r.deductibilityStatus === "NO_DEDUCIBLE" ||
      r.deductibilityStatus === "OBSERVADO"
    );
  }
  if (pill === "aprobados") {
    return r.workflowStatus === "APPROVED" || r.workflowStatus === "POSTED";
  }
  return true;
}

export default function BandejaInteligentePage() {
  const { user, activeOrganization, activeLegalEntity, configError } = useAuth();
  const queryClient = useQueryClient();
  const orgId = activeOrganization?.id ?? "";
  const entityId = activeLegalEntity?.id ?? "";
  const empresaRfc = activeLegalEntity?.rfc ?? "";

  const [sel, setSel] = useState<FiscalDocument | null>(null);
  const [cargandoDetalle, setCargandoDetalle] = useState(false);
  const [importando, setImportando] = useState(false);
  const [procesandoLote, setProcesandoLote] = useState(false);
  const [generandoPolizas, setGenerandoPolizas] = useState(false);
  const [aprobandoDetalle, setAprobandoDetalle] = useState(false);
  const [cancelando, setCancelando] = useState(false);
  const [motivoCancelacion, setMotivoCancelacion] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [errorMensaje, setErrorMensaje] = useState("");

  // Filtros del encargo: búsqueda rápida, pills, periodo, RFC, tipo CFDI, deducibilidad, workflow y clasificación.
  const [busqueda, setBusqueda] = useState("");
  const [pillEstado, setPillEstado] = useState<PillEstado>("todos");
  const [periodo, setPeriodo] = useState("");
  const [rfc, setRfc] = useState("");
  const [tipo, setTipo] = useState("");
  const [dedu, setDedu] = useState("");
  const [workflow, setWorkflow] = useState<WorkflowStatus | "TODOS">("TODOS");
  const [clasificacion, setClasificacion] = useState("");
  const [soloExcepciones, setSoloExcepciones] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  // Selección de la decisión canónica (cuenta SAT, rama, submódulo).
  const [cuentaSat, setCuentaSat] = useState("");
  const [rama, setRama] = useState<BusinessContext | "">("");
  const [submodulo, setSubmodulo] = useState<TargetSubmodule | "">("");

  const {
    data: resumenes = [],
    isLoading: cargando,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: ["dfn-resumen", orgId, entityId],
    enabled: Boolean(orgId && !configError),
    queryFn: () => listarDfnResumen(orgId, { legalEntityId: entityId || null }),
  });

  const errorCarga =
    queryError instanceof Error ? queryError.message : queryError ? String(queryError) : "";

  const pillCounts = useMemo(
    () => ({
      todos: resumenes.length,
      nuevos: resumenes.filter((r) => coincidePill(r, "nuevos")).length,
      pendientes: resumenes.filter((r) => coincidePill(r, "pendientes")).length,
      observados: resumenes.filter((r) => coincidePill(r, "observados")).length,
      aprobados: resumenes.filter((r) => coincidePill(r, "aprobados")).length,
      cancelados: resumenes.filter((r) => coincidePill(r, "cancelados")).length,
    }),
    [resumenes],
  );

  const visibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return resumenes.filter((r) => {
      if (!coincidePill(r, pillEstado)) return false;
      if (workflow !== "TODOS" && r.workflowStatus !== workflow) return false;
      if (soloExcepciones && !esResumenExcepcion(r)) return false;
      const fecha = (r.issueDate ?? r.createdAt ?? "").slice(0, 10);
      if (periodo && !fecha.startsWith(periodo)) return false;
      if (
        rfc &&
        ![r.issuerRfc, r.receiverRfc].some((x) => x.toUpperCase().includes(rfc.toUpperCase()))
      ) {
        return false;
      }
      if (q) {
        const campos = [r.uuid, r.issuerRfc, r.issuerName ?? "", r.receiverRfc ?? ""];
        if (!campos.some((c) => c.toLowerCase().includes(q))) return false;
      }
      if (tipo && r.cfdiType !== tipo) return false;
      if (dedu && r.deductibilityStatus !== dedu) return false;
      if (clasificacion && r.classification?.summary.suggestedCategory !== clasificacion) {
        return false;
      }
      return true;
    });
  }, [
    resumenes,
    busqueda,
    pillEstado,
    workflow,
    soloExcepciones,
    periodo,
    rfc,
    tipo,
    dedu,
    clasificacion,
  ]);

  const excepciones = useMemo(() => resumenes.filter((r) => esResumenExcepcion(r)), [resumenes]);

  const todosVisiblesSeleccionados =
    visibles.length > 0 && visibles.every((r) => selectedIds.has(r.id));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisibles = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (todosVisiblesSeleccionados) {
        for (const r of visibles) next.delete(r.id);
      } else {
        for (const r of visibles) next.add(r.id);
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const sincronizarFormulario = (d: FiscalDocument) => {
    const s = d.classification.summary;
    setCuentaSat(s.confirmedSatGroupingCode ?? s.satGroupingCode ?? "");
    setRama(s.businessContext ?? "");
    setSubmodulo(s.targetSubmodule ?? "");
    setMotivoCancelacion("");
  };

  const abrirPersistido = async (id: string) => {
    setErrorMensaje("");
    setCargandoDetalle(true);
    try {
      const d = await cargarDfnDetalle(id);
      if (d) {
        setSel(d);
        sincronizarFormulario(d);
      } else {
        setErrorMensaje("No se encontró el detalle del documento seleccionado.");
      }
    } catch (e) {
      setErrorMensaje(e instanceof Error ? e.message : "No se pudo cargar el detalle");
    } finally {
      setCargandoDetalle(false);
    }
  };

  const onFiles = async (files: FileList) => {
    const lista = Array.from(files);
    if (lista.length === 0) return;
    setMensaje("");
    setErrorMensaje("");

    if (!orgId || !entityId || !empresaRfc || !user?.id) {
      setErrorMensaje(
        "Selecciona una organización y empresa activa con RFC antes de ingerir XML o ZIP.",
      );
      return;
    }

    setImportando(true);
    let ieCount = 0;
    let repCount = 0;
    let nominaCount = 0;
    let trasladoCount = 0;
    let existentes = 0;
    let duales = 0;
    let fallidos = 0;
    const avisos: string[] = [];

    try {
      const xmls: Array<{ name: string; xml: string }> = [];
      for (const file of lista) {
        if (/\.zip$/i.test(file.name)) {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            if (bytes.length > MAX_BYTES_ZIP) {
              throw new Error(`ZIP mayor a ${Math.round(MAX_BYTES_ZIP / 1024 / 1024)} MB`);
            }
            const extraidos = extraerXmlDeZip(bytes);
            if (extraidos.length === 0) {
              fallidos++;
              avisos.push(`${file.name}: El ZIP no contiene archivos .xml`);
            } else {
              xmls.push(...extraidos);
            }
          } catch (err) {
            fallidos++;
            avisos.push(`${file.name}: ${err instanceof Error ? err.message : "ZIP inválido"}`);
          }
          continue;
        }
        try {
          const xml = await readInvoiceXml(file);
          xmls.push({ name: file.name, xml });
        } catch (err) {
          fallidos++;
          avisos.push(
            `${file.name}: ${err instanceof Error ? err.message : "No se pudo leer el XML"}`,
          );
        }
      }

      for (const item of xmls) {
        try {
          const res = await enrutarYGuardarCfdiXml(item.name, item.xml, {
            organizationId: orgId,
            legalEntityId: entityId,
            userId: user.id,
            rfc: empresaRfc,
            direction: "auto",
          });
          if (res.status === "existing") existentes++;
          else if (res.destino === "facturas_dfn") ieCount++;
          else if (res.destino === "rep") repCount++;
          else if (res.destino === "nomina_dfn") nominaCount++;
          else if (res.destino === "traslado_dfn") trasladoCount++;
          if (res.dualProjected) duales++;
          if (res.dfnWarning) avisos.push(`${item.name}: ${res.dfnWarning}`);
          if (res.advertencias?.length) {
            avisos.push(...res.advertencias.map((a) => `${item.name}: ${a}`));
          }
        } catch (err) {
          fallidos++;
          avisos.push(`${item.name}: ${err instanceof Error ? err.message : "Error al importar"}`);
        }
      }

      await invalidarTrasImportarCfdi(queryClient);
      await refetch();

      const resumenTexto = [
        ieCount > 0 ? `${ieCount} I/E (Facturas+DFN)` : null,
        repCount > 0 ? `${repCount} P (REP)` : null,
        nominaCount > 0 ? `${nominaCount} N (Nómina)` : null,
        trasladoCount > 0 ? `${trasladoCount} T (Traslado)` : null,
        existentes > 0 ? `${existentes} existente(s)` : null,
        duales > 0 ? `${duales} con proyección dual interempresa` : null,
        fallidos > 0 ? `${fallidos} con error` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      setMensaje(`Ingesta unificada completada: ${resumenTexto || "sin cambios"}.`);
      if (avisos.length > 0) setErrorMensaje(avisos.slice(0, 4).join(" | "));
    } finally {
      setImportando(false);
    }
  };

  const confirmar = async () => {
    if (!sel) return;
    setErrorMensaje("");
    setMensaje("");
    if (!cuentaSat.trim()) {
      setErrorMensaje("Elige la cuenta agrupadora SAT antes de confirmar.");
      return;
    }
    if (!orgId || !entityId) {
      setErrorMensaje("Falta la organización o empresa activa para confirmar la clasificación.");
      return;
    }
    const params = {
      satGroupingCode: cuentaSat.trim(),
      businessContext: (rama || null) as BusinessContext | null,
      targetSubmodule: (submodulo || null) as TargetSubmodule | null,
      usuario: user?.id ?? "contador",
    };
    try {
      const perConcept = sel.classification.perConcept ?? [];
      const clasesUnicas = new Set(
        perConcept.map((l) => l.code.slice(0, 6)).filter((c) => c.length === 6),
      );
      const conceptDecisions =
        clasesUnicas.size > 1 && perConcept.every((l) => l.decision.satGroup?.code)
          ? perConcept.map((l) => ({
              numero: l.numero,
              claveProdServ: l.code,
              satGroupingCode: l.decision.satGroup!.code,
              businessContext: l.decision.businessContext ?? params.businessContext,
              targetSubmodule: l.decision.targetSubmodule ?? params.targetSubmodule,
            }))
          : undefined;
      const res = await confirmarClasificacionPersistida({
        uuid: sel.uuid,
        organizationId: orgId,
        legalEntityId: entityId,
        satGroupingCode: params.satGroupingCode,
        businessContext: params.businessContext,
        targetSubmodule: params.targetSubmodule,
        userId: params.usuario,
        conceptDecisions,
      });
      if (!res.aplicado) {
        setErrorMensaje(
          res.motivo ??
            "No se encontró el CFDI en la organización y contribuyente activos; no se actualizó nada.",
        );
        return;
      }
      await invalidarTrasImportarCfdi(queryClient);
      await abrirPersistido(sel.id);
      setMensaje(
        res.aprendida
          ? "Clasificación confirmada. Regla aprendida: " + (res.detalle ?? "sí")
          : "Clasificación confirmada. " + (res.motivo ?? "No se aprendió regla."),
      );
    } catch (err) {
      setErrorMensaje(err instanceof Error ? err.message : "No se pudo confirmar la clasificación");
    }
  };

  const cancelarPorEmpresa = async () => {
    if (!sel) return;
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje("Falta la empresa activa o sesión para cancelar este comprobante.");
      return;
    }
    setCancelando(true);
    try {
      const res = await softCancelCfdiPerEntity({
        organizationId: orgId,
        legalEntityId: entityId,
        uuid: sel.uuid,
        actorId: user.id,
        reason: motivoCancelacion,
      });
      if (!res.cfdiUpdated && !res.dfnCancelled) {
        setErrorMensaje(
          "No se encontró el comprobante en la empresa activa; no se modificó ningún registro.",
        );
        return;
      }
      await invalidarTrasImportarCfdi(queryClient);
      await abrirPersistido(sel.id);
      setMensaje(
        "Comprobante cancelado lógicamente solo para la empresa activa. El registro de cualquier contraparte se conserva intacto.",
      );
    } catch (err) {
      setErrorMensaje(err instanceof Error ? err.message : "No se pudo cancelar el comprobante");
    } finally {
      setCancelando(false);
    }
  };

  const confirmarSeleccionLote = async () => {
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje("Selecciona una organización y empresa activa antes de confirmar en lote.");
      return;
    }
    const seleccionados = resumenes.filter((r) => selectedIds.has(r.id));
    if (seleccionados.length === 0) return;

    setProcesandoLote(true);
    let confirmados = 0;
    let omitidos = 0;
    let fallidos = 0;
    const processedIds = new Set<string>();
    try {
      for (const row of seleccionados) {
        if (row.isCancelled || row.workflowStatus === "REJECTED") {
          omitidos++;
          continue;
        }
        const codigoSat =
          cuentaSat.trim() ||
          row.classification?.summary.confirmedSatGroupingCode ||
          row.classification?.summary.satGroupingCode ||
          "";
        if (!codigoSat) {
          omitidos++;
          continue;
        }
        try {
          const res = await confirmarClasificacionPersistida({
            uuid: row.uuid,
            organizationId: orgId,
            legalEntityId: entityId,
            satGroupingCode: codigoSat,
            businessContext: (rama ||
              row.classification?.summary.businessContext ||
              null) as BusinessContext | null,
            targetSubmodule: (submodulo ||
              row.classification?.summary.targetSubmodule ||
              null) as TargetSubmodule | null,
            userId: user.id,
          });
          if (res.aplicado) {
            confirmados++;
            processedIds.add(row.id);
          } else {
            omitidos++;
          }
        } catch {
          fallidos++;
        }
      }
      await invalidarTrasImportarCfdi(queryClient);
      await refetch();
      setSelectedIds((prev) => new Set([...prev].filter((id) => !processedIds.has(id))));
      setMensaje(
        `Confirmación en lote: ${confirmados} confirmado(s) · ${omitidos} omitido(s)${fallidos > 0 ? ` · ${fallidos} con error` : ""}.`,
      );
      if (fallidos > 0) {
        setErrorMensaje(
          `${fallidos} documento(s) no se pudieron confirmar; revisa los que siguen seleccionados.`,
        );
      }
    } finally {
      setProcesandoLote(false);
    }
  };

  const aprobarSeleccionLote = async () => {
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje("Selecciona una organización y empresa activa antes de aprobar en lote.");
      return;
    }
    const ids = [...selectedIds];
    if (ids.length === 0) return;

    setProcesandoLote(true);
    try {
      const sb = getSupabase() as unknown as SupabaseLike;
      const res = await aprobarDfnsPorEmpresa(sb, {
        tenantId: orgId,
        legalEntityId: entityId,
        ids,
        actorId: user.id,
        comments: "Aprobación en lote desde Bandeja Inteligente DFN.",
      });
      await invalidarTrasImportarCfdi(queryClient);
      await refetch();
      if (sel && res.approvedIds.includes(sel.id)) {
        await abrirPersistido(sel.id);
      }
      const approvedSet = new Set(res.approvedIds);
      setSelectedIds((prev) => new Set([...prev].filter((id) => !approvedSet.has(id))));
      setMensaje(
        `Aprobación en lote: ${res.approvedIds.length} aprobado(s) · ${res.skippedIds.length} omitido(s)${res.errors.length > 0 ? ` · ${res.errors.length} con error` : ""}.`,
      );
      if (res.errors.length > 0) {
        setErrorMensaje(res.errors.slice(0, 3).join(" | "));
      }
    } finally {
      setProcesandoLote(false);
    }
  };

  const aprobarActual = async () => {
    if (!sel) return;
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje("Falta la empresa activa o sesión para aprobar este comprobante.");
      return;
    }
    setAprobandoDetalle(true);
    try {
      const sb = getSupabase() as unknown as SupabaseLike;
      const res = await aprobarDfnsPorEmpresa(sb, {
        tenantId: orgId,
        legalEntityId: entityId,
        ids: [sel.id],
        actorId: user.id,
        comments: "Aprobado desde detalle en Bandeja Inteligente DFN.",
      });
      if (res.approvedIds.length === 0) {
        setErrorMensaje(
          res.errors[0] ??
            "El documento no es elegible para aprobación (ya aprobado, contabilizado o cancelado).",
        );
        return;
      }
      await invalidarTrasImportarCfdi(queryClient);
      await refetch();
      await abrirPersistido(sel.id);
      setMensaje("Documento aprobado y registrado en el historial de workflow.");
    } finally {
      setAprobandoDetalle(false);
    }
  };

  const generarPolizasSeleccionLote = async () => {
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje(
        "Selecciona una organización y empresa activa antes de generar pólizas borrador.",
      );
      return;
    }
    const ids = [...selectedIds];
    if (ids.length === 0) return;

    setGenerandoPolizas(true);
    try {
      const res = await generarPolizasBorradorDesdeDfns(getSupabase(), {
        organizationId: orgId,
        legalEntityId: entityId,
        entityRfc: empresaRfc,
        dfnIds: ids,
        actorId: user.id,
      });
      await invalidarTrasImportarCfdi(queryClient);
      await refetch();
      if (sel && res.created.some((c) => c.dfnId === sel.id)) {
        await abrirPersistido(sel.id);
      }
      const createdSet = new Set(res.created.map((c) => c.dfnId));
      setSelectedIds((prev) => new Set([...prev].filter((id) => !createdSet.has(id))));
      setMensaje(
        `Pólizas borrador: ${res.created.length} creada(s) · ${res.skipped.length} omitida(s)${res.errors.length > 0 ? ` · ${res.errors.length} con error` : ""}. Nunca se contabilizan automáticamente.`,
      );
      if (res.errors.length > 0) {
        setErrorMensaje(res.errors.slice(0, 3).join(" | "));
      } else if (res.created.length === 0 && res.skipped.length > 0) {
        setErrorMensaje(res.skipped[0].reason);
      }
    } finally {
      setGenerandoPolizas(false);
    }
  };

  const generarPolizaActual = async () => {
    if (!sel) return;
    setErrorMensaje("");
    setMensaje("");
    if (!orgId || !entityId || !user?.id) {
      setErrorMensaje("Falta la empresa activa o sesión para generar la póliza borrador.");
      return;
    }
    setGenerandoPolizas(true);
    try {
      const res = await generarPolizasBorradorDesdeDfns(getSupabase(), {
        organizationId: orgId,
        legalEntityId: entityId,
        entityRfc: empresaRfc,
        dfnIds: [sel.id],
        actorId: user.id,
      });
      if (res.created.length === 0) {
        setErrorMensaje(
          res.errors[0] ??
            res.skipped[0]?.reason ??
            "No se pudo generar la póliza borrador para este DFN.",
        );
        return;
      }
      const c = res.created[0];
      await invalidarTrasImportarCfdi(queryClient);
      await refetch();
      await abrirPersistido(sel.id);
      setMensaje(
        `Póliza borrador #${c.entryNumber} (${c.entryType}) creada para revisión del contador.`,
      );
    } finally {
      setGenerandoPolizas(false);
    }
  };

  const exportarCsvVisibles = () => {
    const encabezados = [
      "Fecha",
      "UUID",
      "RFC emisor",
      "Emisor",
      "RFC receptor",
      "Tipo",
      "Total",
      "Moneda",
      "Clasificación",
      "Deducibilidad",
      "Estado",
      "Cancelado",
    ];
    const filas = visibles.map((r) => [
      (r.issueDate ?? r.createdAt ?? "").slice(0, 10),
      r.uuid,
      r.issuerRfc,
      r.issuerName ?? "",
      r.receiverRfc ?? "",
      r.cfdiType,
      r.total,
      r.currency,
      r.classification?.summary.confirmedSatGroupingCode ??
        r.classification?.summary.satGroupingCode ??
        r.classification?.summary.suggestedCategory ??
        "",
      r.deductibilityStatus ?? "",
      ETIQUETAS[r.workflowStatus as WorkflowStatus] ?? r.workflowStatus,
      r.isCancelled ? "Sí" : "No",
    ]);
    const sufijo = periodo || new Date().toISOString().slice(0, 10);
    const slugRfc = (empresaRfc || "empresa").replace(/[^a-zA-Z0-9_-]/g, "");
    descargarCsv(`buzon-dfn-${slugRfc}-${sufijo}.csv`, encabezados, filas);
  };

  const resumenClasif = (c: DfnResumen["classification"]) => {
    if (!c) return "Sin decisión";
    return (
      c.summary.suggestedCategory ??
      (c.summary.status === "routed" ? "Ruteado (N/P/T)" : "Sin clasificar")
    );
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Contabilidad · CFDI"
        title="Bandeja Inteligente de Documentos Fiscales"
        description="Fuente unificada: cada XML importado se guarda una vez por empresa y se proyecta como DFN real para clasificación, deducibilidad, conciliación y pólizas."
        actions={
          <>
            {excepciones.length > 0 && (
              <Badge variant="warning">Excepciones: {excepciones.length}</Badge>
            )}
            <Link
              to="/conciliacion"
              className="inline-flex h-8 items-center whitespace-nowrap rounded-lg border border-outline-variant px-3 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
            >
              Conciliación
            </Link>
            <Link
              to="/cobranza/ppd"
              className="inline-flex h-8 items-center whitespace-nowrap rounded-lg border border-outline-variant px-3 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
            >
              Pagos PPD / REP
            </Link>
            {entityId && (
              <Link
                to={`/clientes/${entityId}/configuracion?tab=deducibilidad`}
                className="inline-flex h-8 items-center whitespace-nowrap rounded-lg border border-outline-variant px-3 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
              >
                Reglas fiscales
              </Link>
            )}
            <label
              className={`inline-flex h-8 cursor-pointer items-center whitespace-nowrap rounded-lg bg-primary px-3 text-[12px] font-semibold text-on-primary ${
                importando || !entityId || Boolean(configError)
                  ? "pointer-events-none opacity-60"
                  : ""
              }`}
            >
              {importando ? "Ingiriendo…" : "Ingerir XML / ZIP"}
              <input
                type="file"
                accept=".xml,.zip,application/xml,text/xml,application/zip"
                multiple
                disabled={importando || !entityId || Boolean(configError)}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void onFiles(e.target.files);
                  e.currentTarget.value = "";
                }}
              />
            </label>
          </>
        }
      />

      {configError && (
        <div
          role="alert"
          className="rounded-xl border border-error/30 bg-error-container px-4 py-3 font-body-sm text-on-error-container"
        >
          {configError}. Configura tus credenciales de Supabase para leer e importar documentos DFN
          reales.
        </div>
      )}

      {!configError && !entityId && (
        <div
          role="status"
          className="rounded-xl border border-outline-variant bg-surface-container-low px-4 py-3 font-body-sm text-on-surface-variant"
        >
          Selecciona una empresa activa en el encabezado para consultar sus documentos fiscales e
          ingerir XML.
        </div>
      )}

      {/* Filtros */}
      <div className="flex flex-wrap items-end gap-2" aria-label="Filtros de la bandeja">
        <label className="flex flex-col gap-1 font-label-xs">
          Periodo
          <input
            type="month"
            className={inputCls}
            value={periodo}
            onChange={(e) => setPeriodo(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          RFC
          <input
            className={inputCls}
            placeholder="Emisor o receptor"
            value={rfc}
            onChange={(e) => setRfc(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Tipo CFDI
          <select className={inputCls} value={tipo} onChange={(e) => setTipo(e.target.value)}>
            <option value="">Todos</option>
            {["I", "E", "N", "P", "T"].map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Deducibilidad
          <select className={inputCls} value={dedu} onChange={(e) => setDedu(e.target.value)}>
            <option value="">Todas</option>
            {[
              "DEDUCTIBLE",
              "PARCIALMENTE_DEDUCIBLE",
              "NO_DEDUCIBLE",
              "OBSERVADO",
              "NOT_APPLICABLE",
            ].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Estado
          <select
            className={inputCls}
            value={workflow}
            onChange={(e) => setWorkflow(e.target.value as WorkflowStatus | "TODOS")}
          >
            <option value="TODOS">Todos</option>
            {[...WORKFLOW_ORDER, "REJECTED" as WorkflowStatus].map((s) => (
              <option key={s} value={s}>
                {ETIQUETAS[s]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-label-xs">
          Clasificación
          <select
            className={inputCls}
            value={clasificacion}
            onChange={(e) => setClasificacion(e.target.value)}
          >
            <option value="">Todas</option>
            {[
              "VENTA",
              "VIATICO",
              "CAJA_CHICA",
              "ACTIVO_FIJO",
              "INVENTARIO",
              "COMPRA",
              "GASTO",
              "NOMINA",
              "PAGO",
            ].map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex h-8 items-center gap-2 font-body-sm">
          <input
            type="checkbox"
            checked={soloExcepciones}
            onChange={(e) => setSoloExcepciones(e.target.checked)}
          />{" "}
          Solo excepciones
        </label>
      </div>

      {mensaje && (
        <p
          role="status"
          className="rounded-lg border border-success/30 bg-success-container px-3 py-2 font-body-sm text-on-success-container"
        >
          {mensaje}
        </p>
      )}
      {errorMensaje && (
        <p
          role="alert"
          className="rounded-lg border border-error/30 bg-error-container px-3 py-2 font-body-sm text-on-error-container"
        >
          {errorMensaje}
        </p>
      )}
      {cargando && (
        <p role="status" className="font-body-sm text-on-surface-variant">
          Cargando DFN desde Supabase…
        </p>
      )}
      {errorCarga && (
        <p role="alert" className="font-body-sm text-error">
          No se pudo leer la bandeja persistida: {errorCarga}
        </p>
      )}

      <PanelReglasFaltantes
        organizationId={orgId || undefined}
        legalEntityId={entityId || undefined}
      />

      {excepciones.length > 0 && (
        <Panel>
          <PanelHeader
            title="Cola de excepciones"
            description={`${excepciones.length} documento(s) requieren atención prioritaria`}
          />
          <ul className="space-y-1 px-5 py-4 font-body-sm">
            {excepciones.slice(0, 12).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2">
                <Badge variant="warning">{r.issuerRfc || "Sin RFC"}</Badge>
                <button
                  type="button"
                  className="font-semibold text-primary hover:underline"
                  onClick={() => void abrirPersistido(r.id)}
                >
                  {r.issuerName || r.uuid.slice(0, 8)}
                </button>
                <span className="text-on-surface-variant">— {motivosResumen(r).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <Panel>
          <PanelHeader
            title="Documentos fiscales (DFN)"
            description={`${visibles.length} de ${resumenes.length} en la empresa activa`}
            actions={
              <Button
                size="sm"
                variant="secondary"
                disabled={visibles.length === 0}
                onClick={exportarCsvVisibles}
              >
                Exportar CSV ({visibles.length})
              </Button>
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/60 px-5 py-3">
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Filtrar por estado DFN"
            >
              {(
                [
                  { key: "todos", label: `Todos (${pillCounts.todos})` },
                  { key: "nuevos", label: `Nuevos (${pillCounts.nuevos})` },
                  { key: "pendientes", label: `Pend. clasificar (${pillCounts.pendientes})` },
                  { key: "observados", label: `Observados (${pillCounts.observados})` },
                  { key: "aprobados", label: `Aprobados (${pillCounts.aprobados})` },
                  { key: "cancelados", label: `Cancelados (${pillCounts.cancelados})` },
                ] as Array<{ key: PillEstado; label: string }>
              ).map((pill) => (
                <button
                  key={pill.key}
                  type="button"
                  onClick={() => setPillEstado(pill.key)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                    pillEstado === pill.key
                      ? "bg-primary text-on-primary"
                      : "border border-outline-variant text-on-surface hover:bg-surface-container-low"
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              className={`${inputCls} w-full sm:w-60`}
              placeholder="Buscar UUID, RFC o proveedor…"
              aria-label="Buscar documentos DFN"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
            />
          </div>

          {selectedIds.size > 0 && (
            <div
              role="region"
              aria-label="Acciones en lote"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/60 bg-surface-container-low px-5 py-2.5 text-xs"
            >
              <span className="font-semibold text-on-surface">
                {selectedIds.size} documento(s) seleccionado(s)
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={procesandoLote || !entityId || Boolean(configError)}
                  onClick={() => void confirmarSeleccionLote()}
                >
                  {procesandoLote ? "Procesando…" : "Confirmar selección"}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={procesandoLote || generandoPolizas || !entityId || Boolean(configError)}
                  onClick={() => void aprobarSeleccionLote()}
                >
                  {procesandoLote ? "Procesando…" : "Aprobar selección"}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={procesandoLote || generandoPolizas || !entityId || Boolean(configError)}
                  onClick={() => void generarPolizasSeleccionLote()}
                >
                  {generandoPolizas ? "Generando…" : "Generar pólizas borrador"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={procesandoLote || generandoPolizas}
                  onClick={clearSelection}
                >
                  Limpiar selección
                </Button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8">
                    <input
                      type="checkbox"
                      aria-label="Seleccionar visibles"
                      checked={todosVisiblesSeleccionados}
                      onChange={toggleSelectAllVisibles}
                    />
                  </TableHead>
                  <TableHead>Fecha</TableHead>
                  <TableHead>UUID</TableHead>
                  <TableHead>RFC emisor</TableHead>
                  <TableHead>Proveedor / emisor</TableHead>
                  <TableHead>Tipo</TableHead>
                  <TableHead>Total</TableHead>
                  <TableHead>Clasificación</TableHead>
                  <TableHead>Deducibilidad</TableHead>
                  <TableHead>Estado</TableHead>
                  <TableHead>Póliza</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibles.map((r) => (
                  <TableRow
                    key={r.id}
                    className={`cursor-pointer ${sel?.id === r.id ? "bg-surface-container-low" : ""}`}
                    onClick={() => void abrirPersistido(r.id)}
                  >
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Seleccionar ${r.uuid.slice(0, 8)}`}
                        checked={selectedIds.has(r.id)}
                        onChange={() => toggleSelect(r.id)}
                      />
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-body-sm">
                      {(r.issueDate ?? r.createdAt).slice(0, 10)}
                    </TableCell>
                    <TableCell className="font-mono text-[11px]">{r.uuid.slice(0, 8)}…</TableCell>
                    <TableCell className="font-mono text-[11px]">{r.issuerRfc}</TableCell>
                    <TableCell>
                      {r.issuerName || r.issuerRfc}
                      {r.isCancelled && (
                        <span className="ml-2 inline-block text-xs font-medium text-error">
                          Cancelado
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{r.cfdiType}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono tabular-nums">
                      ${r.total.toLocaleString("es-MX")} {r.currency}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <span>
                          {r.classification?.summary.satGroupingCode ??
                            resumenClasif(r.classification)}
                        </span>
                        {r.classification && (
                          <Badge
                            variant={
                              ESTADO_CLASIF_VARIANTE[r.classification.summary.status] ?? "neutral"
                            }
                          >
                            {r.classification.summary.status}
                          </Badge>
                        )}
                        {r.classification?.summary.isShadow &&
                          r.classification?.summary.shadowSatGroupingCode && (
                            <Badge variant="warning">
                              Sombra: {r.classification.summary.shadowSatGroupingCode}
                            </Badge>
                          )}
                        {r.classification && (
                          <span className="text-on-surface-variant">
                            ({Math.round((r.classification.summary.confidence ?? 0) * 100)}%)
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {r.deductibilityStatus ? (
                        <Badge variant={DEDU_VARIANTE[r.deductibilityStatus] ?? "neutral"}>
                          {r.deductibilityStatus}
                        </Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={VARIANTE[r.workflowStatus as WorkflowStatus] ?? "neutral"}>
                        {ETIQUETAS[r.workflowStatus as WorkflowStatus] ?? r.workflowStatus}
                      </Badge>
                    </TableCell>
                    <TableCell>{r.policyDraftId ? "Borrador" : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {!cargando && visibles.length === 0 && (
            <div className="space-y-2 px-5 py-6 font-body-sm text-on-surface-variant">
              <p>
                {resumenes.length === 0
                  ? "Todavía no hay documentos fiscales proyectados para esta empresa. Sube un XML con «Ingerir XML» o importa facturas desde Facturas."
                  : "No hay documentos que coincidan con los filtros actuales."}
              </p>
            </div>
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Detalle, explicabilidad y cancelación por empresa" />
          <div className="space-y-4 px-5 py-4">
            {cargandoDetalle && (
              <p role="status" className="font-body-sm text-on-surface-variant">
                Cargando detalle…
              </p>
            )}
            {!cargandoDetalle && !sel && (
              <p className="font-body-sm text-on-surface-variant">
                Selecciona un CFDI para ver explicabilidad, línea de tiempo, borrador y acciones
                reales por empresa.
              </p>
            )}
            {!cargandoDetalle &&
              sel &&
              (() => {
                const s = sel.classification.summary;
                return (
                  <>
                    <div>
                      <h2 className="font-headline-sm">{sel.issuer.name || sel.issuer.rfc}</h2>
                      <p className="font-body-sm text-on-surface-variant">
                        UUID: <span className="font-mono">{sel.uuid}</span>
                        <br />
                        Tipo {sel.cfdiType} · Total ${sel.amounts.total.toLocaleString("es-MX")}{" "}
                        {sel.amounts.currency}
                        <br />
                        Estado SAT empresa: <strong>{sel.satMetadata.satStatus}</strong>
                        <br />
                        Decisión: {s.satGroupingCode ??
                          s.suggestedCategory ??
                          "Sin clasificar"} · {s.status} ({Math.round(s.confidence * 100)}%) —
                        confirma o corrige, nunca es automática.
                      </p>
                    </div>

                    <div>
                      <h3 className="font-label-sm font-semibold">Clasificación canónica</h3>
                      <p className="font-body-sm">
                        Cuenta SAT:{" "}
                        <strong>{s.confirmedSatGroupingCode ?? s.satGroupingCode ?? "—"}</strong> ·
                        Rama: <strong>{s.businessContext ?? "—"}</strong> · Submódulo:{" "}
                        <strong>{s.targetSubmodule ?? "—"}</strong> · Conciliación:{" "}
                        <strong>{s.reconciliationRoute ?? "—"}</strong>
                      </p>
                      <p className="font-body-sm">
                        Estado:{" "}
                        <Badge variant={ESTADO_CLASIF_VARIANTE[s.status] ?? "neutral"}>
                          {s.status}
                        </Badge>{" "}
                        · Confianza {Math.round(s.confidence * 100)}%
                      </p>
                      {s.isShadow && s.shadowSatGroupingCode && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 font-body-sm">
                          <span>
                            Modo sombra: sugerencia orientativa{" "}
                            <strong className="font-mono">{s.shadowSatGroupingCode}</strong>. Valida
                            antes de confirmar.
                          </span>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setCuentaSat(s.shadowSatGroupingCode ?? "")}
                          >
                            Aplicar sugerencia sombra
                          </Button>
                        </div>
                      )}
                      {s.reasons.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 font-body-sm text-on-surface-variant">
                          {s.reasons.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      )}
                      {sel.classification.perConcept.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 font-body-sm">
                          {sel.classification.perConcept.map((l) => (
                            <li key={l.numero}>
                              L{l.numero} {l.code}: {l.decision.satGroup?.code ?? l.decision.status}{" "}
                              · {l.decision.businessContext ?? "—"} →{" "}
                              {l.decision.targetSubmodule ?? "—"}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>

                    <div>
                      <h3 className="font-label-sm font-semibold">
                        Confirmar cuenta / rama / submódulo
                      </h3>
                      <div className="mt-1 grid gap-2 sm:grid-cols-3">
                        <label className="flex flex-col gap-1 font-label-xs">
                          Cuenta SAT
                          <input
                            className={inputCls}
                            value={cuentaSat}
                            onChange={(e) => setCuentaSat(e.target.value)}
                            placeholder="601.50"
                          />
                        </label>
                        <label className="flex flex-col gap-1 font-label-xs">
                          Rama
                          <select
                            className={inputCls}
                            value={rama}
                            onChange={(e) => setRama(e.target.value as BusinessContext | "")}
                          >
                            <option value="">—</option>
                            {RAMAS.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 font-label-xs">
                          Submódulo
                          <select
                            className={inputCls}
                            value={submodulo}
                            onChange={(e) => setSubmodulo(e.target.value as TargetSubmodule | "")}
                          >
                            <option value="">—</option>
                            {SUBMODULOS.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="primary" onClick={() => void confirmar()}>
                          Confirmar clasificación
                        </Button>
                        {!sel.satMetadata.isCancelled &&
                          sel.workflow.currentStatus !== "APPROVED" &&
                          sel.workflow.currentStatus !== "POSTED" &&
                          sel.workflow.currentStatus !== "REJECTED" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={
                                aprobandoDetalle ||
                                generandoPolizas ||
                                !entityId ||
                                Boolean(configError)
                              }
                              onClick={() => void aprobarActual()}
                            >
                              {aprobandoDetalle ? "Aprobando…" : "Aprobar"}
                            </Button>
                          )}
                        {!sel.satMetadata.isCancelled &&
                          sel.workflow.currentStatus === "APPROVED" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={generandoPolizas || !entityId || Boolean(configError)}
                              onClick={() => void generarPolizaActual()}
                            >
                              {generandoPolizas ? "Generando…" : "Generar póliza borrador"}
                            </Button>
                          )}
                      </div>
                    </div>

                    <div>
                      <h3 className="font-label-sm font-semibold">Explicabilidad fiscal</h3>
                      <p className="font-body-sm">
                        <Badge variant={DEDU_VARIANTE[sel.deductibility.status ?? ""] ?? "neutral"}>
                          {sel.deductibility.status ?? "—"}
                        </Badge>{" "}
                        · Deducible ${sel.deductibility.deductibleAmount} · No deducible $
                        {sel.deductibility.nonDeductibleAmount} · IVA acreditable $
                        {sel.deductibility.ivaAccreditable}
                      </p>
                      {sel.deductibility.rulesApplied.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 font-body-sm">
                          {sel.deductibility.rulesApplied.map((r) => (
                            <li key={r.ruleCode}>
                              <strong>{r.ruleCode}</strong> · {r.result} · {r.message}
                            </li>
                          ))}
                        </ul>
                      )}
                      {sel.deductibility.observations.length > 0 && (
                        <ul className="mt-1 list-disc pl-5 font-body-sm text-warning">
                          {sel.deductibility.observations.map((o, i) => (
                            <li key={i}>{o}</li>
                          ))}
                        </ul>
                      )}
                    </div>

                    {s.targetSubmodule === "viaticos" &&
                      (() => {
                        const chequeo = chequearViaticoDeDfn(sel);
                        return (
                          <div>
                            <h3 className="font-label-sm font-semibold">Chequeo de viáticos</h3>
                            <p className="font-body-sm">
                              Deducible ${chequeo.deducible} · Exceso ${chequeo.exceso} ·{" "}
                              {chequeo.bloqueado
                                ? "Bloqueado"
                                : chequeo.revision
                                  ? "En revisión"
                                  : "Completo"}
                            </p>
                          </div>
                        );
                      })()}

                    <div>
                      <h3 className="font-label-sm font-semibold">Borrador de póliza (DRAFT)</h3>
                      <ul className="list-disc pl-5 font-body-sm">
                        {sel.policyDraft.entries.map((e, i) => (
                          <li key={i}>
                            {e.account} {e.accountName}: debe ${e.debit} / haber ${e.credit}
                          </li>
                        ))}
                      </ul>
                      {sel.policyDraft.entries.length === 0 && (
                        <p className="font-body-sm text-on-surface-variant">
                          Sin borrador todavía.
                        </p>
                      )}
                    </div>

                    <div>
                      <h3 className="font-label-sm font-semibold">Línea de tiempo del workflow</h3>
                      <ol className="mt-1 space-y-1 border-l border-outline-variant pl-4 font-body-sm">
                        {sel.workflow.history.map((h, i) => (
                          <li key={i}>
                            <Badge variant={VARIANTE[h.status]}>{ETIQUETAS[h.status]}</Badge>{" "}
                            <span className="text-on-surface-variant">
                              {h.timestamp}
                              {h.by ? ` · ${h.by}` : ""}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </div>

                    {sel.documentType === "NOMINA" &&
                      (() => {
                        const n = sel.complements.nomina as CanonicalDocument | null;
                        if (!n) return null;
                        return (
                          <div className="space-y-1 font-body-sm">
                            <h3 className="font-label-sm font-semibold">Nómina</h3>
                            <p>
                              Empleado: {n.employee?.rfc} · CURP {n.employee?.curp ?? "—"} · Neto $
                              {n.totals.netAmount}
                            </p>
                          </div>
                        );
                      })()}

                    <div className="space-y-2 rounded-lg border border-outline-variant bg-surface-container-low p-3">
                      <h3 className="font-label-sm font-semibold">
                        Cancelación lógica por empresa
                      </h3>
                      <p className="font-body-sm text-on-surface-variant">
                        Marca este comprobante como cancelado solo para la empresa activa. No
                        elimina registros ni afecta a la contraparte en operaciones interempresa.
                      </p>
                      <input
                        className={`${inputCls} w-full`}
                        placeholder="Motivo de cancelación (opcional)"
                        value={motivoCancelacion}
                        onChange={(e) => setMotivoCancelacion(e.target.value)}
                      />
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={cancelando || sel.satMetadata.isCancelled}
                        onClick={() => void cancelarPorEmpresa()}
                      >
                        {sel.satMetadata.isCancelled
                          ? "Ya cancelado en esta empresa"
                          : cancelando
                            ? "Cancelando…"
                            : "Cancelar en esta empresa"}
                      </Button>
                    </div>
                  </>
                );
              })()}
          </div>
        </Panel>
      </div>
    </Page>
  );
}
