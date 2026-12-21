import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
  KeyRound,
  Loader2,
  Play,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { Panel, PanelHeader } from "@/kontia/components/ui/panel";
import { Button } from "@/kontia/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/kontia/components/ui/table";
import {
  configurarMonitorCertificados,
  ejecutarBarridoCertificadosAhora,
  etiquetaSemaforoCertificado,
  etiquetaTipoCertificado,
  obtenerEstadoMonitorCertificados,
  registrarCertificadoPublico,
  type CertificadoMultiempresaEvaluado,
  type EstadoMonitorCertificados,
  type IntervaloCertificadosHoras,
  type TipoCertificadoSat,
} from "@/kontia/services/satCertificadosMonitorService";
import {
  descargarCsvCertificados,
  descargarPdfCertificados,
} from "@/kontia/services/certificadosMonitorExport";

type TabCertificados = "alertas" | "todos" | "sin_registro";

export interface EntidadSelectorCert {
  id: string;
  rfc: string;
  name: string;
}

const archivoABase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => {
      const res = String(lector.result ?? "");
      resolve(res.includes(",") ? res.slice(res.indexOf(",") + 1) : res);
    };
    lector.onerror = () => reject(new Error("No se pudo leer el certificado .cer."));
    lector.readAsDataURL(file);
  });

function BadgeSemaforo({ item }: { item: CertificadoMultiempresaEvaluado }) {
  if (item.semaforo === "vencido" || item.semaforo === "critico") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-error">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoCertificado(item.semaforo)}
      </span>
    );
  }
  if (item.semaforo === "por_vencer") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-warning">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoCertificado(item.semaforo)}
      </span>
    );
  }
  if (item.semaforo === "vigente") {
    return (
      <span className="inline-flex items-center gap-1 font-label-xs font-semibold text-success">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        {etiquetaSemaforoCertificado(item.semaforo)}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 font-label-xs text-on-surface-variant">
      <KeyRound className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {etiquetaSemaforoCertificado(item.semaforo)}
    </span>
  );
}

export function MonitorCertificadosMultiempresaPanel({
  organizationId,
  despachoNombre,
  entidades = [],
}: {
  organizationId: string;
  despachoNombre?: string | undefined;
  entidades?: EntidadSelectorCert[] | undefined;
}) {
  const [estado, setEstado] = useState<EstadoMonitorCertificados | null>(null);
  const [tab, setTab] = useState<TabCertificados>("alertas");
  const [programadorAbierto, setProgramadorAbierto] = useState(false);
  const [habilitado, setHabilitado] = useState(false);
  const [intervaloHoras, setIntervaloHoras] = useState<IntervaloCertificadosHoras>(24);
  const [diasAnticipacion, setDiasAnticipacion] = useState(60);
  const [diasCriticos, setDiasCriticos] = useState(15);

  const [registroAbierto, setRegistroAbierto] = useState(false);
  const [entidadSeleccionada, setEntidadSeleccionada] = useState("");
  const [tipoCer, setTipoCer] = useState<TipoCertificadoSat>("csd");
  const [validToManual, setValidToManual] = useState("");

  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [ejecutando, setEjecutando] = useState(false);
  const [subiendoCer, setSubiendoCer] = useState(false);
  const [exportandoPdf, setExportandoPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  useEffect(() => {
    if (!entidadSeleccionada && entidades[0]?.id) {
      setEntidadSeleccionada(entidades[0].id);
    }
  }, [entidades, entidadSeleccionada]);

  const cargar = useCallback(async () => {
    if (!organizationId) return;
    setCargando(true);
    try {
      const data = await obtenerEstadoMonitorCertificados(organizationId);
      setEstado(data);
      setHabilitado(data.configuracion.habilitado);
      setIntervaloHoras(data.configuracion.intervaloHoras);
      setDiasAnticipacion(data.configuracion.diasAnticipacion);
      setDiasCriticos(data.configuracion.diasCriticos);
    } catch {
      // Silencioso en carga inicial.
    } finally {
      setCargando(false);
    }
  }, [organizationId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const manejarGuardarConfig = async () => {
    setError(null);
    setGuardando(true);
    try {
      const data = await configurarMonitorCertificados({
        organizationId,
        habilitado,
        intervaloHoras,
        diasAnticipacion,
        diasCriticos,
      });
      setEstado(data);
      setAviso(
        data.configuracion.habilitado
          ? `Alertas automáticas activadas cada ${data.configuracion.intervaloHoras} h (aviso con ${data.configuracion.diasAnticipacion} días de anticipación).`
          : "Alertas programadas de certificados pausadas.",
      );
      setProgramadorAbierto(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "No se pudo guardar la programación del monitor de certificados.",
      );
    } finally {
      setGuardando(false);
    }
  };

  const manejarEjecutar = async () => {
    setError(null);
    setEjecutando(true);
    try {
      const data = await ejecutarBarridoCertificadosAhora({ organizationId });
      setEstado(data);
      const r = data.ultimoResumen;
      setAviso(
        r
          ? `Revisión completada en ${r.totalEmpresas} empresa(s): ${r.vencidos} vencido(s), ${r.criticos} crítico(s), ${r.porVencer} por vencer.`
          : "Revisión de certificados completada.",
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo ejecutar la revisión multiempresa.",
      );
    } finally {
      setEjecutando(false);
    }
  };

  const resolverEntidadActual = () => {
    const deProp = entidades.find((e) => e.id === entidadSeleccionada);
    if (deProp) return deProp;
    const sinReg = estado?.ultimoResumen?.empresasSinCertificado.find(
      (e) => e.legalEntityId === entidadSeleccionada,
    );
    if (sinReg) return { id: sinReg.legalEntityId, rfc: sinReg.rfc, name: sinReg.nombre };
    const primerCert = estado?.ultimoResumen?.certificados[0];
    if (primerCert) {
      return {
        id: primerCert.legalEntityId,
        rfc: primerCert.rfc,
        name: primerCert.empresaNombre,
      };
    }
    return null;
  };

  const manejarSubirCer = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const ent = resolverEntidadActual();
    if (!file || !ent) {
      setError("Selecciona primero la empresa cliente para asociar el archivo .cer.");
      return;
    }
    setError(null);
    setSubiendoCer(true);
    try {
      const base64 = await archivoABase64(file);
      const res = await registrarCertificadoPublico({
        organizationId,
        legalEntityId: ent.id,
        rfc: ent.rfc,
        empresaNombre: ent.name,
        tipo: tipoCer,
        nombreArchivo: file.name,
        base64,
      });
      setEstado(res.estado);
      setAviso(
        `${etiquetaTipoCertificado(res.certificado.tipo)} ${res.certificado.noCertificado} registrado para ${ent.rfc} · vence ${res.certificado.validTo ?? "N/D"} (${res.certificado.diasRestantes ?? 0} días).`,
      );
      setRegistroAbierto(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo registrar el archivo .cer.");
    } finally {
      setSubiendoCer(false);
    }
  };

  const manejarRegistrarManual = async () => {
    const ent = resolverEntidadActual();
    if (!ent || !validToManual) {
      setError("Selecciona la empresa y captura la fecha de vencimiento.");
      return;
    }
    setError(null);
    setSubiendoCer(true);
    try {
      const res = await registrarCertificadoPublico({
        organizationId,
        legalEntityId: ent.id,
        rfc: ent.rfc,
        empresaNombre: ent.name,
        tipo: tipoCer,
        nombreArchivo: `${tipoCer}_${ent.rfc}.cer`,
        validToManual,
      });
      setEstado(res.estado);
      setValidToManual("");
      setAviso(
        `Vigencia registrada para ${ent.rfc} (${etiquetaTipoCertificado(res.certificado.tipo)} hasta ${res.certificado.validTo}).`,
      );
      setRegistroAbierto(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "No se pudo guardar la vigencia del certificado.",
      );
    } finally {
      setSubiendoCer(false);
    }
  };

  const manejarPdf = async () => {
    if (!estado?.ultimoResumen) return;
    setExportandoPdf(true);
    setError(null);
    try {
      await descargarPdfCertificados({
        resumen: estado.ultimoResumen,
        despachoNombre,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo generar el PDF.");
    } finally {
      setExportandoPdf(false);
    }
  };

  const resumen = estado?.ultimoResumen ?? null;
  const entidadesOpciones = useMemo<EntidadSelectorCert[]>(() => {
    if (entidades.length > 0) return entidades;
    if (!resumen) return [];
    const map = new Map<string, EntidadSelectorCert>();
    for (const emp of resumen.empresasSinCertificado) {
      map.set(emp.legalEntityId, { id: emp.legalEntityId, rfc: emp.rfc, name: emp.nombre });
    }
    for (const c of resumen.certificados) {
      map.set(c.legalEntityId, { id: c.legalEntityId, rfc: c.rfc, name: c.empresaNombre });
    }
    return Array.from(map.values());
  }, [entidades, resumen]);

  const certificadosFiltrados = useMemo(() => {
    if (!resumen) return [];
    if (tab === "alertas") {
      return resumen.certificados.filter((c) => c.semaforo !== "vigente");
    }
    return resumen.certificados;
  }, [resumen, tab]);

  return (
    <Panel className="space-y-4">
      <PanelHeader
        title="Alertas programadas de vencimiento CSD y e.firma multiempresa"
        description="Vigila fechas de expiración de CSD (timbrado) y e.firma (FIEL SAT) de todas las empresas clientes. Solo lee certificados públicos .cer; nunca solicita llaves privadas (.key)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setRegistroAbierto((v) => !v)}>
              <Upload className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Registrar .cer / vigencia
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setProgramadorAbierto((v) => !v)}>
              <CalendarClock className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
              Programar alertas
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={ejecutando || !organizationId}
              onClick={() => void manejarEjecutar()}
            >
              {ejecutando ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Revisando…
                </>
              ) : (
                <>
                  <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  Ejecutar barrido
                </>
              )}
            </Button>
            {resumen && (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => descargarCsvCertificados({ resumen, despachoNombre })}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  CSV
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={exportandoPdf}
                  onClick={() => void manejarPdf()}
                >
                  <FileText className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                  {exportandoPdf ? "PDF…" : "PDF"}
                </Button>
              </>
            )}
          </div>
        }
      />

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-error/30 bg-error-container/30 px-4 py-3 font-body-sm text-error"
        >
          {error}
        </div>
      )}

      {aviso && (
        <div
          role="status"
          className="rounded-xl border border-outline-variant bg-surface-container-low px-4 py-2.5 font-body-sm text-on-surface"
        >
          {aviso}
        </div>
      )}

      {registroAbierto && (
        <div className="grid gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 md:grid-cols-4">
          <label className="flex flex-col gap-1 font-label-xs">
            Empresa cliente
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
              value={entidadSeleccionada}
              onChange={(e) => setEntidadSeleccionada(e.target.value)}
            >
              <option value="">Selecciona empresa…</option>
              {entidadesOpciones.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} · {e.rfc}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Tipo de certificado
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
              value={tipoCer}
              onChange={(e) => setTipoCer(e.target.value as TipoCertificadoSat)}
            >
              <option value="csd">CSD (Certificado de Sello Digital)</option>
              <option value="efirma">e.firma (FIEL SAT)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Opción A · Leer archivo .cer público
            <input
              type="file"
              accept=".cer,.crt"
              disabled={subiendoCer}
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 text-xs"
              onChange={(e) => void manejarSubirCer(e)}
            />
          </label>
          <div className="flex items-end gap-2">
            <label className="flex flex-1 flex-col gap-1 font-label-xs">
              Opción B · Vencimiento manual
              <input
                type="date"
                className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
                value={validToManual}
                onChange={(e) => setValidToManual(e.target.value)}
              />
            </label>
            <Button
              size="sm"
              variant="primary"
              disabled={subiendoCer || !validToManual}
              onClick={() => void manejarRegistrarManual()}
            >
              Guardar
            </Button>
          </div>
        </div>
      )}

      {programadorAbierto && (
        <div className="grid gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 md:grid-cols-5">
          <label className="flex items-center gap-2 font-body-sm cursor-pointer">
            <input
              type="checkbox"
              checked={habilitado}
              onChange={(e) => setHabilitado(e.target.checked)}
            />
            Activar vigilancia automática
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Frecuencia de revisión
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
              value={intervaloHoras}
              onChange={(e) =>
                setIntervaloHoras(Number(e.target.value) as IntervaloCertificadosHoras)
              }
            >
              <option value={12}>Cada 12 horas</option>
              <option value={24}>Diario (24 horas)</option>
              <option value={72}>Cada 3 días (72 horas)</option>
              <option value={168}>Semanal (168 horas)</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Alerta preventiva (días antes)
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
              value={diasAnticipacion}
              onChange={(e) => setDiasAnticipacion(Number(e.target.value))}
            >
              <option value={30}>30 días</option>
              <option value={60}>60 días (Recomendado)</option>
              <option value={90}>90 días</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 font-label-xs">
            Umbral crítico (días antes)
            <select
              className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 py-1.5 font-body-sm"
              value={diasCriticos}
              onChange={(e) => setDiasCriticos(Number(e.target.value))}
            >
              <option value={7}>7 días</option>
              <option value={15}>15 días (Recomendado)</option>
              <option value={30}>30 días</option>
            </select>
          </label>
          <div className="flex items-end">
            <Button
              size="sm"
              variant="primary"
              disabled={guardando}
              onClick={() => void manejarGuardarConfig()}
            >
              {guardando ? "Guardando…" : "Guardar programación"}
            </Button>
          </div>
        </div>
      )}

      {resumen ? (
        <>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">Vencidos / Críticos</p>
              <p
                className={`mt-1 font-headline-sm font-semibold tabular-nums ${
                  resumen.vencidos > 0 || resumen.criticos > 0 ? "text-error" : "text-success"
                }`}
              >
                {resumen.vencidos} / {resumen.criticos}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                Críticos &lt;= {resumen.diasCriticos} días
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">Por vencer</p>
              <p
                className={`mt-1 font-headline-sm font-semibold tabular-nums ${
                  resumen.porVencer > 0 ? "text-warning" : "text-on-surface"
                }`}
              >
                {resumen.porVencer}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                Dentro de {resumen.diasAnticipacion} días
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">Vigentes</p>
              <p className="mt-1 font-headline-sm font-semibold text-success tabular-nums">
                {resumen.vigentes}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                De {resumen.totalCertificados} certificado(s)
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3.5">
              <p className="font-label-xs uppercase text-on-surface-variant">
                Sin certificado registrado
              </p>
              <p className="mt-1 font-headline-sm font-semibold text-on-surface tabular-nums">
                {resumen.empresasSinRegistro}
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                {resumen.totalEmpresas} empresas monitoreadas
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 border-b border-outline-variant pb-2">
            {(
              [
                [
                  "alertas",
                  `Requieren atención (${resumen.vencidos + resumen.criticos + resumen.porVencer})`,
                ],
                ["todos", `Todos los certificados (${resumen.totalCertificados})`],
                ["sin_registro", `Sin registro (${resumen.empresasSinRegistro})`],
              ] as const
            ).map(([clave, label]) => (
              <Button
                key={clave}
                size="sm"
                variant={tab === clave ? "primary" : "ghost"}
                onClick={() => setTab(clave)}
              >
                {label}
              </Button>
            ))}
          </div>

          {tab === "sin_registro" ? (
            <div className="overflow-x-auto">
              {resumen.empresasSinCertificado.length === 0 ? (
                <p className="font-body-sm text-success">
                  Todas las empresas activas cuentan con al menos un CSD o e.firma en seguimiento.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Empresa cliente</TableHead>
                      <TableHead>RFC</TableHead>
                      <TableHead>Acción</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {resumen.empresasSinCertificado.map((emp) => (
                      <TableRow key={emp.legalEntityId}>
                        <TableCell className="font-medium">{emp.nombre}</TableCell>
                        <TableCell className="font-mono text-xs">{emp.rfc}</TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setEntidadSeleccionada(emp.legalEntityId);
                              setRegistroAbierto(true);
                            }}
                          >
                            Registrar .cer / fecha
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              {certificadosFiltrados.length === 0 ? (
                <p className="font-body-sm text-success">
                  No hay certificados vencidos o próximos a vencer dentro de los próximos{" "}
                  {resumen.diasAnticipacion} días.
                </p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Empresa / RFC</TableHead>
                      <TableHead>Tipo</TableHead>
                      <TableHead>No. Serie</TableHead>
                      <TableHead>Vencimiento</TableHead>
                      <TableHead className="text-right">Días</TableHead>
                      <TableHead>Semáforo</TableHead>
                      <TableHead>Acción recomendada</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {certificadosFiltrados.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell>
                          <p className="font-medium text-on-surface">{c.empresaNombre}</p>
                          <p className="font-mono text-xs text-on-surface-variant">{c.rfc}</p>
                        </TableCell>
                        <TableCell className="font-medium">
                          {etiquetaTipoCertificado(c.tipo)}
                        </TableCell>
                        <TableCell className="font-mono text-xs">{c.noCertificado}</TableCell>
                        <TableCell className="tabular-nums">{c.validTo ?? "Sin fecha"}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {c.diasRestantes != null ? c.diasRestantes : "—"}
                        </TableCell>
                        <TableCell>
                          <BadgeSemaforo item={c} />
                        </TableCell>
                        <TableCell className="font-label-xs text-on-surface-variant">
                          {c.accionSugerida}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-outline-variant bg-surface-container-lowest px-4 py-3 font-body-sm text-on-surface-variant">
          {cargando
            ? "Consultando estado del monitor de certificados…"
            : "Ejecuta el barrido multiempresa para detectar CSD y e.firmas próximos a vencer en todo el despacho."}
        </div>
      )}
    </Panel>
  );
}
