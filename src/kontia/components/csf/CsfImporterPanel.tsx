import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { Button } from "@/kontia/components/ui/button";
import { Badge } from "@/kontia/components/ui/badge";
import { descargarCsv } from "@/kontia/lib/csvExport";
import { extraerCsfDeArchivo, type CsfExtraida } from "@/kontia/services/csf/csfParser";
import {
  analizarCsfConIaArchivo,
  analizarCsfConIaTexto,
} from "@/kontia/services/csf/csfAiService";
import {
  detectarRolCsf,
  extraerPdfsDeZip,
  sincronizarCsfEnKontia,
  validarCsfContraCfdi,
  type DestinoCsf,
  type ResultadoSincronizacionCsf,
  type ResultadoValidacionCfdi40,
} from "@/kontia/services/csf/csfSyncService";

interface ItemCsf {
  id: string;
  archivo: string;
  fileRef?: File;
  csf?: CsfExtraida;
  error?: string | undefined;
  errorMotor?: "ia" | "local" | undefined;
  rolDetectado?: DestinoCsf | "nuevo";
  destino: DestinoCsf;
  sincronizarRegimenes: boolean;
  sincronizarObligaciones: boolean;
  mostrarObligaciones: boolean;
  validacion?: ResultadoValidacionCfdi40;
  validando?: boolean;
  resultado?: ResultadoSincronizacionCsf;
  errorSync?: string | undefined;
  guardando?: boolean;
}

function periodoActualStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
  })
    .format(new Date())
    .slice(0, 7);
}

const INPUT_CLS =
  "h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface";

export function CsfImporterPanel({
  organizationId,
  legalEntityId,
  destinoInicial = "empresa",
  defaultPeriodo,
  defaultOpen = false,
  titulo = "Importar Constancia de Situación Fiscal (CSF)",
  onSynced,
}: {
  organizationId: string;
  legalEntityId: string | null;
  destinoInicial?: DestinoCsf;
  defaultPeriodo?: string;
  defaultOpen?: boolean;
  titulo?: string;
  onSynced?: (res: ResultadoSincronizacionCsf) => void;
}) {
  const { user, activeRole } = useAuth();
  const [open, setOpen] = useState(defaultOpen);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progreso, setProgreso] = useState("");
  const [periodo, setPeriodo] = useState(
    defaultPeriodo && /^\d{4}-\d{2}$/.test(defaultPeriodo) ? defaultPeriodo : periodoActualStr(),
  );
  const [items, setItems] = useState<ItemCsf[]>([]);
  const [errorGlobal, setErrorGlobal] = useState("");
  const [motorExtraccion, setMotorExtraccion] = useState<"ia" | "local">("ia");
  const [mostrarTexto, setMostrarTexto] = useState(false);
  const [textoCrudo, setTextoCrudo] = useState("");

  const puedeEditar = ["owner", "admin", "accountant", "treasury"].includes(activeRole ?? "");

  const procesarArchivos = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setOpen(true);
    setBusy(true);
    setErrorGlobal("");
    const nuevos: ItemCsf[] = [];

    try {
      const archivos: File[] = [];
      for (const file of fileList) {
        if (/\.zip$/i.test(file.name)) {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const pdfs = extraerPdfsDeZip(bytes);
            if (pdfs.length === 0) {
              nuevos.push({
                id: `${file.name}-${Date.now()}-${Math.random()}`,
                archivo: file.name,
                error: "El ZIP no contiene archivos .pdf.",
                destino: destinoInicial,
                sincronizarRegimenes: true,
                sincronizarObligaciones: true,
                mostrarObligaciones: false,
              });
            } else {
              archivos.push(...pdfs);
            }
          } catch (err) {
            nuevos.push({
              id: `${file.name}-${Date.now()}-${Math.random()}`,
              archivo: file.name,
              error: `ZIP inválido: ${(err as Error).message}`,
              destino: destinoInicial,
              sincronizarRegimenes: true,
              sincronizarObligaciones: true,
              mostrarObligaciones: false,
            });
          }
        } else {
          archivos.push(file);
        }
      }

      for (const f of archivos) {
        const id = `${f.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        try {
          const csf =
            motorExtraccion === "ia"
              ? await analizarCsfConIaArchivo(f, {
                  targetRoleHint: destinoInicial,
                  organizationId,
                  onProgreso: (msg) => setProgreso(msg),
                })
              : await extraerCsfDeArchivo(f, (msg) => setProgreso(msg));
          const rol = await detectarRolCsf(organizationId, legalEntityId, csf.rfc);
          const destino: DestinoCsf = rol.rol === "nuevo" ? destinoInicial : rol.rol;
          nuevos.push({
            id,
            archivo: f.name,
            fileRef: f,
            csf,
            rolDetectado: rol.rol,
            destino,
            sincronizarRegimenes: true,
            sincronizarObligaciones: true,
            mostrarObligaciones: csf.obligaciones.length > 0 && archivos.length === 1,
          });
        } catch (err) {
          nuevos.push({
            id,
            archivo: f.name,
            fileRef: f,
            error: err instanceof Error ? err.message : "No se pudo leer la CSF.",
            errorMotor: motorExtraccion,
            destino: destinoInicial,
            sincronizarRegimenes: true,
            sincronizarObligaciones: true,
            mostrarObligaciones: false,
          });
        }
      }
      setItems((prev) => [...nuevos, ...prev]);
    } finally {
      setBusy(false);
      setProgreso("");
    }
  };

  const reintentarConLocal = async (item: ItemCsf) => {
    if (!item.fileRef) return;
    setBusy(true);
    setErrorGlobal("");
    try {
      const csf = await extraerCsfDeArchivo(item.fileRef, (msg) => setProgreso(msg));
      const rol = await detectarRolCsf(organizationId, legalEntityId, csf.rfc);
      const destino: DestinoCsf = rol.rol === "nuevo" ? destinoInicial : rol.rol;
      updateItem(item.id, {
        csf,
        error: undefined,
        errorMotor: undefined,
        rolDetectado: rol.rol,
        destino,
        mostrarObligaciones: csf.obligaciones.length > 0,
      });
    } catch (err) {
      updateItem(item.id, {
        error: err instanceof Error ? err.message : "No se pudo leer la CSF localmente.",
        errorMotor: "local",
      });
    } finally {
      setBusy(false);
      setProgreso("");
    }
  };

  const analizarTextoPegado = async () => {
    const contenido = textoCrudo.trim();
    if (!contenido) {
      setErrorGlobal("Pega el texto de la CSF, XML u OCR antes de analizar.");
      return;
    }
    setOpen(true);
    setBusy(true);
    setErrorGlobal("");
    const id = `texto-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const pareceXml = /^<\?xml|^<[a-zA-Z0-9_:-]+[\s>]/i.test(contenido);
    try {
      const csf = await analizarCsfConIaTexto({
        ...(pareceXml ? { xmlText: contenido } : { rawText: contenido }),
        fileName: pareceXml ? "texto-xml.xml" : "texto-ocr.txt",
        targetRoleHint: destinoInicial,
        organizationId,
        onProgreso: (msg) => setProgreso(msg),
      });
      const rol = await detectarRolCsf(organizationId, legalEntityId, csf.rfc);
      const destino: DestinoCsf = rol.rol === "nuevo" ? destinoInicial : rol.rol;
      setItems((prev) => [
        {
          id,
          archivo: csf.archivo ?? (pareceXml ? "texto-xml.xml" : "texto-ocr.txt"),
          csf,
          rolDetectado: rol.rol,
          destino,
          sincronizarRegimenes: true,
          sincronizarObligaciones: true,
          mostrarObligaciones: csf.obligaciones.length > 0,
        },
        ...prev,
      ]);
      setTextoCrudo("");
      setMostrarTexto(false);
    } catch (err) {
      setErrorGlobal(err instanceof Error ? err.message : "No se pudo analizar el texto con IA.");
    } finally {
      setBusy(false);
      setProgreso("");
    }
  };

  const updateItem = (id: string, patch: Partial<ItemCsf>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const updateCsfField = (id: string, patch: Partial<CsfExtraida>) => {
    setItems((prev) =>
      prev.map((it) => (it.id === id && it.csf ? { ...it, csf: { ...it.csf, ...patch } } : it)),
    );
  };

  const validarUno = async (item: ItemCsf) => {
    if (!item.csf || !legalEntityId) {
      setErrorGlobal("Selecciona una empresa activa para validar contra sus CFDI 4.0.");
      return;
    }
    updateItem(item.id, { validando: true, errorSync: undefined });
    try {
      const validacion = await validarCsfContraCfdi(organizationId, legalEntityId, item.csf);
      updateItem(item.id, { validacion, validando: false });
    } catch (err) {
      updateItem(item.id, {
        validando: false,
        errorSync: err instanceof Error ? err.message : "No se pudo validar contra CFDI.",
      });
    }
  };

  const sincronizarUno = async (item: ItemCsf) => {
    if (!item.csf || !user?.id) return;
    const [anio, mes] = periodo.split("-").map(Number);
    updateItem(item.id, { guardando: true, errorSync: undefined });
    try {
      const res = await sincronizarCsfEnKontia({
        organizationId,
        legalEntityIdActiva: legalEntityId,
        actorId: user.id,
        csf: item.csf,
        destino: item.destino,
        sincronizarRegimenes: item.sincronizarRegimenes,
        sincronizarObligaciones: item.sincronizarObligaciones,
        ...(anio !== undefined && Number.isFinite(anio) ? { anioObligaciones: anio } : {}),
        ...(mes !== undefined && Number.isFinite(mes) ? { mesObligaciones: mes } : {}),
      });
      updateItem(item.id, { guardando: false, resultado: res });
      onSynced?.(res);
    } catch (err) {
      updateItem(item.id, {
        guardando: false,
        errorSync: err instanceof Error ? err.message : "No se pudo sincronizar la CSF.",
      });
    }
  };

  const sincronizarTodos = async () => {
    const pendientes = items.filter((i) => i.csf && !i.resultado);
    for (const item of pendientes) {
      await sincronizarUno(item);
    }
  };

  const exportarCsv = () => {
    const validos = items.filter((i) => i.csf);
    if (validos.length === 0) return;
    const encabezados = [
      "Archivo",
      "Destino",
      "RFC",
      "Razón social",
      "Régimen capital",
      "idCIF",
      "Estatus",
      "Fecha emisión",
      "Vigencia",
      "CP",
      "Domicilio",
      "Municipio",
      "Estado",
      "Regímenes SAT",
      "Actividades económicas",
      "Obligaciones activas",
    ];
    const filas = validos.map((it) => {
      const c = it.csf!;
      return [
        it.archivo,
        it.destino,
        c.rfc,
        c.razonSocial,
        c.regimenCapital,
        c.idCif,
        c.estatusPadron,
        c.fechaEmision ?? "",
        c.vigencia.nivel,
        c.domicilio.codigoPostal,
        c.domicilio.calleYNumero,
        c.domicilio.municipio,
        c.domicilio.entidadFederativa,
        c.regimenes.map((r) => `${r.codigoSat ?? "?"} ${r.descripcion}`).join(" | "),
        c.actividades.map((a) => `${a.descripcion} (${a.porcentaje}%)`).join(" | "),
        c.obligaciones.filter((o) => o.activa).length,
      ];
    });
    descargarCsv(
      `constancias-csf-${new Date().toISOString().slice(0, 10)}.csv`,
      encabezados,
      filas,
    );
  };

  const pendientesCount = items.filter((i) => i.csf && !i.resultado).length;

  return (
    <section
      aria-label="Importación de Constancia de Situación Fiscal"
      className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText size={18} className="text-primary" aria-hidden="true" />
          <div>
            <p className="font-label-md font-semibold">{titulo}</p>
            <p className="font-label-xs text-on-surface-variant">
              Extrae RFC, razón social, domicilio, regímenes, actividades y obligaciones desde PDF,
              ZIP, imagen o texto XML/OCR.
            </p>
          </div>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setOpen((v) => !v)}>
          {open ? "Ocultar lector CSF" : "Cargar CSF (PDF / ZIP / IA)"}
        </Button>
      </div>

      {open && (
        <div className="space-y-3 pt-1">
          {!puedeEditar && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-body-sm text-amber-900">
              Tu rol es de solo lectura: puedes previsualizar la CSF, pero no sincronizar cambios.
            </p>
          )}
          {errorGlobal && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body-sm text-rose-800"
            >
              {errorGlobal}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2">
            <div
              className="flex flex-wrap items-center gap-2 text-xs"
              role="group"
              aria-label="Motor de extracción de CSF"
            >
              <span className="font-semibold text-on-surface-variant">Motor:</span>
              <button
                type="button"
                aria-pressed={motorExtraccion === "ia"}
                onClick={() => setMotorExtraccion("ia")}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  motorExtraccion === "ia"
                    ? "bg-primary text-on-primary"
                    : "border border-outline-variant bg-surface-container-lowest text-on-surface"
                }`}
              >
                <Sparkles size={13} aria-hidden="true" /> IA (Gemini)
              </button>
              <button
                type="button"
                aria-pressed={motorExtraccion === "local"}
                onClick={() => setMotorExtraccion("local")}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                  motorExtraccion === "local"
                    ? "bg-primary text-on-primary"
                    : "border border-outline-variant bg-surface-container-lowest text-on-surface"
                }`}
              >
                <FileText size={13} aria-hidden="true" /> Parser local
              </button>
            </div>
            <button
              type="button"
              className="text-xs font-semibold text-primary hover:underline"
              onClick={() => setMostrarTexto((v) => !v)}
            >
              {mostrarTexto ? "Ocultar texto XML / OCR" : "Pegar texto de CSF / XML / OCR"}
            </button>
          </div>

          {mostrarTexto && (
            <div className="space-y-2 rounded-xl border border-outline-variant bg-surface-container-low p-3">
              <label className="block text-xs font-semibold text-on-surface">
                Pega el contenido de un XML (CFDI) o texto extraído/OCR de la CSF
                <textarea
                  rows={5}
                  value={textoCrudo}
                  onChange={(e) => setTextoCrudo(e.target.value)}
                  disabled={busy}
                  placeholder="Ejemplo: RFC: XAXX010101000, Denominación/Razón Social: ..., Código Postal: 38000, o un fragmento <cfdi:Comprobante>..."
                  className="mt-1.5 w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2.5 font-mono text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </label>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-on-surface-variant">
                  El análisis con IA detecta automáticamente RFC, razón social, régimen SAT, CP y
                  domicilio.
                </span>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setTextoCrudo("");
                      setMostrarTexto(false);
                    }}
                  >
                    Cancelar
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || !textoCrudo.trim()}
                    onClick={() => void analizarTextoPegado()}
                  >
                    <Sparkles size={13} /> Analizar texto con IA
                  </Button>
                </div>
              </div>
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (!busy) void procesarArchivos(Array.from(e.dataTransfer.files ?? []));
            }}
            className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
              dragOver
                ? "border-primary bg-primary/5"
                : "border-outline-variant bg-surface-container-low"
            }`}
          >
            <UploadCloud size={24} className="mx-auto mb-1.5 text-primary" aria-hidden="true" />
            <p className="text-sm font-semibold">
              {dragOver
                ? "Suelta tus constancias aquí"
                : "Arrastra una o varias CSF (.pdf), un .zip o imagen escaneada"}
            </p>
            <p className="mt-1 text-xs text-on-surface-variant">
              {motorExtraccion === "ia"
                ? "Análisis inteligente en servidor (Gemini) · no retiene el documento"
                : "Procesamiento 100% local en tu navegador · respaldo OCR automático para PDFs escaneados"}
            </p>
            <label className="mt-3 inline-flex cursor-pointer items-center rounded-lg bg-primary px-4 py-1.5 text-xs font-semibold text-on-primary hover:opacity-95">
              Seleccionar CSF
              <input
                type="file"
                multiple
                accept=".pdf,.zip,.png,.jpg,.jpeg,.webp,application/pdf,application/zip,image/*"
                disabled={busy}
                className="hidden"
                onChange={(e) => {
                  void procesarArchivos(Array.from(e.target.files ?? []));
                  e.currentTarget.value = "";
                }}
              />
            </label>
          </div>

          {busy && (
            <p role="status" className="flex items-center gap-2 font-body-sm text-primary">
              <RefreshCw size={14} className="animate-spin" />{" "}
              {progreso || "Analizando constancias…"}
            </p>
          )}

          {items.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span>
                  <strong>{items.filter((i) => i.csf).length}</strong> extraída(s) ·{" "}
                  <strong>{items.filter((i) => i.resultado).length}</strong> sincronizada(s)
                </span>
                <label className="flex items-center gap-1.5">
                  Período obligaciones:
                  <input
                    type="month"
                    className={INPUT_CLS}
                    value={periodo}
                    onChange={(e) => setPeriodo(e.target.value)}
                  />
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!items.some((i) => i.csf)}
                  onClick={exportarCsv}
                >
                  Exportar CSV
                </Button>
                {pendientesCount > 1 && puedeEditar && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    onClick={() => void sincronizarTodos()}
                  >
                    Sincronizar todas ({pendientesCount})
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setItems([])}>
                  Limpiar
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {items.map((item) => {
              const c = item.csf;
              if (!c) {
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 font-body-sm text-rose-800"
                  >
                    <span>
                      <strong>{item.archivo}:</strong> {item.error}
                    </span>
                    {item.errorMotor === "ia" && item.fileRef && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void reintentarConLocal(item)}
                      >
                        Probar con parser local
                      </Button>
                    )}
                  </div>
                );
              }
              const activasOb = c.obligaciones.filter((o) => o.activa);
              return (
                <article
                  key={item.id}
                  className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-on-surface">
                          {c.rfc || "SIN RFC"}
                        </span>
                        {c.idCif && (
                          <span className="font-mono text-xs text-on-surface-variant">
                            idCIF {c.idCif}
                          </span>
                        )}
                        <Badge
                          variant={
                            c.estatusNormalizado === "active"
                              ? "success"
                              : c.estatusNormalizado === "unknown"
                                ? "neutral"
                                : "danger"
                          }
                          size="sm"
                        >
                          {c.estatusPadron || "Estatus N/D"}
                        </Badge>
                        {c.vigencia.nivel !== "desconocida" && (
                          <Badge
                            variant={
                              c.vigencia.nivel === "vigente"
                                ? "success"
                                : c.vigencia.nivel === "por_vencer"
                                  ? "warning"
                                  : "danger"
                            }
                            size="sm"
                          >
                            {c.vigencia.nivel === "vigente"
                              ? `Vigente (${c.fechaEmision})`
                              : c.vigencia.nivel === "por_vencer"
                                ? `Vence pronto (${c.vigencia.diasTranscurridos}d)`
                                : `Antigua (${c.vigencia.diasTranscurridos}d)`}
                          </Badge>
                        )}
                        {item.rolDetectado && item.rolDetectado !== "nuevo" && (
                          <Badge variant="info" size="sm">
                            Detectado: {item.rolDetectado}
                          </Badge>
                        )}
                        {c.origen === "ai" && (
                          <Badge variant="info" size="sm">
                            <Sparkles size={11} className="mr-1 inline" aria-hidden="true" />
                            IA · Gemini
                          </Badge>
                        )}
                      </div>
                      <p className="font-body-sm font-semibold text-on-surface">{c.razonSocial}</p>
                      {c.regimenCapital && (
                        <p className="font-label-xs text-on-surface-variant">{c.regimenCapital}</p>
                      )}
                      {c.resumenIa && (
                        <p className="font-label-xs text-primary">{c.resumenIa}</p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        className={INPUT_CLS}
                        aria-label={`Destino para ${c.rfc}`}
                        value={item.destino}
                        disabled={Boolean(item.resultado) || item.guardando}
                        onChange={(e) =>
                          updateItem(item.id, { destino: e.target.value as DestinoCsf })
                        }
                      >
                        <option value="empresa">Empresa propia</option>
                        <option value="cliente">Cliente</option>
                        <option value="proveedor">Proveedor</option>
                      </select>
                      {legalEntityId && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={item.validando}
                          onClick={() => void validarUno(item)}
                        >
                          <ShieldCheck size={14} />{" "}
                          {item.validando ? "Validando…" : "Validar CFDI 4.0"}
                        </Button>
                      )}
                      {puedeEditar && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={item.guardando || Boolean(item.resultado)}
                          onClick={() => void sincronizarUno(item)}
                        >
                          {item.resultado
                            ? "Sincronizado"
                            : item.guardando
                              ? "Sincronizando…"
                              : "Sincronizar"}
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Campos editables clave */}
                  <div className="grid gap-2 sm:grid-cols-4">
                    <label className="flex flex-col gap-0.5 font-label-xs text-on-surface-variant">
                      RFC
                      <input
                        className={INPUT_CLS}
                        value={c.rfc}
                        onChange={(e) =>
                          updateCsfField(item.id, { rfc: e.target.value.toUpperCase() })
                        }
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 font-label-xs text-on-surface-variant sm:col-span-2">
                      Razón social (sin régimen capital)
                      <input
                        className={INPUT_CLS}
                        value={c.razonSocial}
                        onChange={(e) => updateCsfField(item.id, { razonSocial: e.target.value })}
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 font-label-xs text-on-surface-variant">
                      Código postal
                      <input
                        className={INPUT_CLS}
                        maxLength={5}
                        value={c.domicilio.codigoPostal}
                        onChange={(e) =>
                          updateCsfField(item.id, {
                            domicilio: {
                              ...c.domicilio,
                              codigoPostal: e.target.value.replace(/\D/g, "").slice(0, 5),
                            },
                          })
                        }
                      />
                    </label>
                  </div>

                  {/* Resumen extraído */}
                  <div className="grid gap-3 rounded-lg border border-outline-variant/60 bg-surface-container-low p-3 text-xs sm:grid-cols-3">
                    <div>
                      <p className="font-semibold text-on-surface">Domicilio fiscal</p>
                      <p className="mt-0.5 text-on-surface-variant">
                        {c.domicilio.calleYNumero || "—"}
                        {c.domicilio.colonia ? `, Col. ${c.domicilio.colonia}` : ""}
                        <br />
                        {c.domicilio.municipio || "—"}
                        {c.domicilio.entidadFederativa ? `, ${c.domicilio.entidadFederativa}` : ""}
                        {c.domicilio.codigoPostal ? ` · CP ${c.domicilio.codigoPostal}` : ""}
                      </p>
                    </div>
                    <div>
                      <p className="font-semibold text-on-surface">
                        Regímenes ({c.regimenes.length})
                      </p>
                      <ul className="mt-0.5 space-y-0.5 text-on-surface-variant">
                        {c.regimenes.length === 0 && <li>Sin regímenes detectados</li>}
                        {c.regimenes.map((r, i) => (
                          <li key={i}>
                            <strong className="text-on-surface">{r.codigoSat ?? "?"}</strong> ·{" "}
                            {r.descripcion}
                            {r.fechaInicio ? ` (desde ${r.fechaInicio})` : ""}
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div>
                      <p className="font-semibold text-on-surface">
                        Actividades ({c.actividades.length})
                      </p>
                      <ul className="mt-0.5 space-y-0.5 text-on-surface-variant">
                        {c.actividades.length === 0 && <li>Sin actividades detectadas</li>}
                        {c.actividades.map((a, i) => (
                          <li key={i}>
                            {a.descripcion} ({a.porcentaje}%)
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>

                  {item.destino === "empresa" && (
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={item.sincronizarRegimenes}
                          onChange={(e) =>
                            updateItem(item.id, { sincronizarRegimenes: e.target.checked })
                          }
                        />
                        Sincronizar regímenes y actividades
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={item.sincronizarObligaciones}
                          onChange={(e) =>
                            updateItem(item.id, { sincronizarObligaciones: e.target.checked })
                          }
                        />
                        Sincronizar obligaciones de {periodo} (
                        {activasOb.filter((o) => o.periodicidad === "mensual").length} mensuales)
                      </label>
                    </div>
                  )}

                  {c.obligaciones.length > 0 && (
                    <div>
                      <button
                        type="button"
                        className="text-xs font-semibold text-primary hover:underline"
                        onClick={() =>
                          updateItem(item.id, { mostrarObligaciones: !item.mostrarObligaciones })
                        }
                      >
                        {item.mostrarObligaciones
                          ? "Ocultar obligaciones fiscales"
                          : `Ver obligaciones fiscales detectadas (${c.obligaciones.length})`}
                      </button>
                      {item.mostrarObligaciones && (
                        <div className="mt-2 overflow-x-auto rounded-lg border border-outline-variant">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-surface-container-low text-on-surface-variant">
                              <tr>
                                <th className="px-2.5 py-1.5">Obligación</th>
                                <th className="px-2.5 py-1.5">Clave KONTIA</th>
                                <th className="px-2.5 py-1.5">Periodicidad</th>
                                <th className="px-2.5 py-1.5">Vencimiento</th>
                                <th className="px-2.5 py-1.5">Inicio</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-outline-variant/60">
                              {c.obligaciones.map((ob, i) => (
                                <tr key={i}>
                                  <td className="px-2.5 py-1.5">{ob.descripcion}</td>
                                  <td className="px-2.5 py-1.5 font-mono text-[11px]">
                                    {ob.claveKontia}
                                  </td>
                                  <td className="px-2.5 py-1.5 capitalize">{ob.periodicidad}</td>
                                  <td className="px-2.5 py-1.5 text-on-surface-variant">
                                    {ob.vencimiento}
                                  </td>
                                  <td className="px-2.5 py-1.5 whitespace-nowrap font-mono text-[11px]">
                                    {ob.fechaInicio ?? "—"}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}

                  {c.advertencias.length > 0 && (
                    <ul className="space-y-0.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                      {c.advertencias.map((adv, idx) => (
                        <li key={idx} className="flex items-start gap-1.5">
                          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {adv}
                        </li>
                      ))}
                    </ul>
                  )}

                  {item.validacion && (
                    <div className="rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-xs space-y-1">
                      <p className="font-semibold">
                        Validación CFDI 4.0 ({item.validacion.totalCfdisRevisados} comprobante(s)
                        revisado(s))
                      </p>
                      {item.validacion.totalCfdisRevisados === 0 ? (
                        <p className="text-on-surface-variant">
                          Aún no hay CFDI registrados con este RFC en la empresa activa.
                        </p>
                      ) : (
                        <ul className="space-y-0.5">
                          {item.validacion.hallazgos.map((h, i) => (
                            <li
                              key={i}
                              className={`flex items-start gap-1.5 ${
                                h.nivel === "alerta" ? "text-rose-800" : "text-emerald-800"
                              }`}
                            >
                              {h.nivel === "alerta" ? (
                                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                              ) : (
                                <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
                              )}
                              <span>
                                {h.mensaje}
                                {h.nivel === "alerta" && (
                                  <span className="ml-1 font-mono text-[11px]">
                                    (CSF: «{h.csfValor}» vs CFDI: «{h.cfdiValor}»)
                                  </span>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {item.errorSync && (
                    <p
                      role="alert"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"
                    >
                      {item.errorSync}
                    </p>
                  )}

                  {item.resultado && (
                    <div
                      role="status"
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-950 space-y-1"
                    >
                      <p className="flex items-center gap-1.5 font-semibold">
                        <CheckCircle2 size={14} />
                        Sincronizado como {item.resultado.destino} ({item.resultado.rfc})
                      </p>
                      {item.resultado.destino === "empresa" && (
                        <p>
                          Regímenes: {item.resultado.regimenesSincronizados} · Actividades:{" "}
                          {item.resultado.actividadesSincronizadas} · Obligaciones nuevas:{" "}
                          {item.resultado.obligacionesCreadas} (existentes:{" "}
                          {item.resultado.obligacionesExistentes})
                        </p>
                      )}
                      {item.resultado.documentoProveedorRegistrado && (
                        <p>Vigencia de la CSF registrada en el expediente del proveedor.</p>
                      )}
                      {item.resultado.sobrantesEnKontia.length > 0 && (
                        <p className="text-amber-900">
                          Obligaciones presentes en KONTIA que no aparecen en la CSF:{" "}
                          {item.resultado.sobrantesEnKontia.join(", ")}.
                        </p>
                      )}
                      {item.resultado.advertencias.length > 0 && (
                        <p className="text-amber-900">
                          Notas: {item.resultado.advertencias.join(" · ")}
                        </p>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
