/**
 * KONTIA — Paquete mensual SAT (vista única, §4.1 del alcance 2026-12-04)
 * ---------------------------------------------------------------------------
 * Para la entidad activa y el mes elegido, muestra en un solo lugar: la
 * declaración (IVA/ISR sugeridos), la DIOT, el Anexo 24, las obligaciones y el
 * estado de la nómina, leídos del MISMO período y la MISMA entidad. Si la
 * balanza no cuadra o las piezas no son del mismo mes, el paquete se marca
 * «no listo» y muestra el motivo.
 *
 * KONTIA prepara; el contador confirma. Nada se presenta al SAT (ADR-001).
 */
import { useCallback, useEffect, useState } from "react";
import { Download, FileArchive, Loader2 } from "lucide-react";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { cargarPaqueteMensual, type PaqueteMensual } from "@/kontia/services/paqueteMensualService";
import {
  construirPaqueteMensualZip,
  descargarArchivoCliente,
  empaquetarArchivoAnexo24Zip,
  nombreArchivoDiotTxt,
} from "@/kontia/services/paqueteMensualExportService";
import { generarTxtDiot } from "@/kontia/services/diotService";
import type { ArchivoContable, TipoArchivoSat } from "@/kontia/services/contabilidad/paqueteAnexo24";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Alert } from "@/kontia/components/ui/alert";
import { Button } from "@/kontia/components/ui/button";
import { LoadingState } from "@/kontia/components/ui/loading";
import { PreValidadorDiotAnexo24Panel } from "@/kontia/components/contabilidad/PreValidadorDiotAnexo24Panel";
import { ComparacionCruzadaIvaIsrPanel } from "@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel";
import type { ResumenComparacionCruzada } from "@/kontia/services/comparacionCruzadaIvaIsrService";

const MESES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

const TIPOS_ANEXO24: Array<{ tipo: TipoArchivoSat; etiqueta: string }> = [
  { tipo: "CT", etiqueta: "Catálogo (CT)" },
  { tipo: "BN", etiqueta: "Balanza normal (BN)" },
  { tipo: "BC", etiqueta: "Balanza compl. (BC)" },
  { tipo: "PL", etiqueta: "Pólizas (PL)" },
  { tipo: "XC", etiqueta: "Auxiliar cuentas (XC)" },
  { tipo: "XF", etiqueta: "Auxiliar folios (XF)" },
];

type TipoSolicitudSat = "AF" | "FC" | "DE" | "CO";

const dinero = (centavos: number | null | undefined) =>
  typeof centavos === "number"
    ? (centavos / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" })
    : "—";

const pesos = (valor: number | null | undefined) =>
  typeof valor === "number" && Number.isFinite(valor)
    ? valor.toLocaleString("es-MX", { style: "currency", currency: "MXN" })
    : "—";

const hoy = new Date();

export default function PaqueteMensualPage() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const [anio, setAnio] = useState(hoy.getFullYear());
  const [mes, setMes] = useState(hoy.getMonth() + 1);
  const [tiposAnexo24, setTiposAnexo24] = useState<TipoArchivoSat[]>(["CT", "BN"]);
  const [tipoSolicitud, setTipoSolicitud] = useState<TipoSolicitudSat>("AF");
  const [numOrden, setNumOrden] = useState("");
  const [numTramite, setNumTramite] = useState("");
  const [fechaModificacion, setFechaModificacion] = useState("");
  const [paquete, setPaquete] = useState<PaqueteMensual | null>(null);
  const [conciliacionCruzada, setConciliacionCruzada] =
    useState<ResumenComparacionCruzada | null>(null);
  const [cargando, setCargando] = useState(true);
  const [descargandoZip, setDescargandoZip] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avisoDescarga, setAvisoDescarga] = useState<string | null>(null);

  const requiereSolicitud = tiposAnexo24.some((t) => t === "PL" || t === "XC" || t === "XF");
  const requiereFechaMod = tiposAnexo24.includes("BC");
  const usaNumOrden = tipoSolicitud === "AF" || tipoSolicitud === "FC";

  const cargar = useCallback(async () => {
    if (!activeOrganization?.id || !activeLegalEntityId) {
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    setAvisoDescarga(null);
    try {
      const opciones: Parameters<typeof cargarPaqueteMensual>[0] = {
        organizationId: activeOrganization.id,
        legalEntityId: activeLegalEntityId,
        anio,
        mes,
        tiposAnexo24: tiposAnexo24.length > 0 ? tiposAnexo24 : ["CT", "BN"],
      };
      if (requiereSolicitud) {
        opciones.tipoSolicitud = tipoSolicitud;
        if (usaNumOrden && numOrden.trim()) opciones.numOrden = numOrden.trim();
        if (!usaNumOrden && numTramite.trim()) opciones.numTramite = numTramite.trim();
      }
      if (requiereFechaMod && fechaModificacion.trim()) {
        opciones.fechaModificacion = fechaModificacion.trim();
      }
      setPaquete(await cargarPaqueteMensual(opciones));
    } catch (e) {
      setError((e as Error).message);
      setPaquete(null);
    } finally {
      setCargando(false);
    }
  }, [
    activeOrganization?.id,
    activeLegalEntityId,
    anio,
    mes,
    tiposAnexo24,
    requiereSolicitud,
    tipoSolicitud,
    usaNumOrden,
    numOrden,
    numTramite,
    requiereFechaMod,
    fechaModificacion,
  ]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const alternarTipo = (tipo: TipoArchivoSat) => {
    setTiposAnexo24((prev) => {
      if (prev.includes(tipo)) {
        const siguientes = prev.filter((t) => t !== tipo);
        return siguientes.length > 0 ? siguientes : prev;
      }
      return [...prev, tipo];
    });
  };

  const manejarDescargarPaqueteZip = async () => {
    if (!paquete) return;
    setError(null);
    setAvisoDescarga(null);
    setDescargandoZip(true);
    try {
      const resultado = await construirPaqueteMensualZip(paquete, { conciliacionCruzada });
      descargarArchivoCliente(resultado.nombreZip, resultado.bytes, "application/zip");
      setAvisoDescarga(
        `Descargado ${resultado.nombreZip} (${resultado.manifiesto.archivos.length} archivo(s) + MANIFIESTO.json).`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDescargandoZip(false);
    }
  };

  const manejarDescargarDiot = () => {
    if (!paquete || paquete.diot.filas.length === 0) return;
    const nombre = nombreArchivoDiotTxt(
      paquete.encabezado.rfc,
      paquete.encabezado.anio,
      paquete.encabezado.mes,
    );
    descargarArchivoCliente(nombre, generarTxtDiot(paquete.diot.filas), "text/plain;charset=utf-8");
    setAvisoDescarga(`Descargado ${nombre} (${paquete.diot.filas.length} proveedor(es)).`);
  };

  const manejarDescargarArchivoAnexo = (archivo: ArchivoContable) => {
    const { nombreZip, bytes } = empaquetarArchivoAnexo24Zip(archivo);
    descargarArchivoCliente(nombreZip, bytes, "application/zip");
    setAvisoDescarga(`Descargado ${nombreZip} (listo para cargar en el portal del SAT).`);
  };

  if (cargando) return <LoadingState label="Cargando el paquete del mes…" />;
  if (!activeLegalEntityId) {
    return (
      <Page>
        <Alert tone="info" title="Sin entidad legal">
          Selecciona una empresa para ver su paquete mensual.
        </Alert>
      </Page>
    );
  }

  const iva = paquete?.declaracion.iva;
  const isr = paquete?.declaracion.isr;
  const conciliacion = paquete?.conciliacionRetIva;

  return (
    <Page>
      <PageHeader
        eyebrow="Cumplimiento fiscal"
        title="Paquete mensual"
        description="Todo lo que hay que presentar este mes: declaración, DIOT, contabilidad electrónica y obligaciones, del mismo período."
        meta={
          <div className="flex flex-wrap items-center gap-2">
            <label className="font-label-xs">
              Mes
              <select
                className="ml-1 rounded-lg border border-outline-variant px-2 py-1"
                value={mes}
                onChange={(e) => setMes(Number(e.target.value))}
              >
                {MESES.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              Año
              <input
                type="number"
                className="ml-1 w-20 rounded-lg border border-outline-variant px-2 py-1"
                value={anio}
                onChange={(e) => setAnio(Number(e.target.value))}
              />
            </label>
            <Button size="sm" variant="primary" onClick={() => void cargar()}>
              Actualizar
            </Button>
          </div>
        }
        actions={
          paquete ? (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-3 py-1 font-label-xs font-semibold ${paquete.listo ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}
              >
                {paquete.listo ? "Listo para revisar" : "No listo"}
              </span>
              <Button
                size="sm"
                variant="secondary"
                disabled={descargandoZip}
                onClick={() => void manejarDescargarPaqueteZip()}
              >
                {descargandoZip ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileArchive className="mr-1.5 h-3.5 w-3.5" />
                )}
                Descargar paquete ZIP
              </Button>
            </div>
          ) : null
        }
      />

      <section className="rounded-xl border border-outline-variant p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-label-sm font-semibold">Archivos de Anexo 24 a generar</p>
          <span className="font-label-xs text-on-surface-variant">
            Generación 100 % local en tu navegador · nombres oficiales SAT
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {TIPOS_ANEXO24.map(({ tipo, etiqueta }) => {
            const activo = tiposAnexo24.includes(tipo);
            return (
              <label
                key={tipo}
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-label-xs ${
                  activo
                    ? "border-primary bg-primary/10 font-medium text-on-surface"
                    : "border-outline-variant text-on-surface-variant"
                }`}
              >
                <input
                  type="checkbox"
                  checked={activo}
                  onChange={() => alternarTipo(tipo)}
                  className="accent-primary"
                />
                {etiqueta}
              </label>
            );
          })}
        </div>
        {(requiereSolicitud || requiereFechaMod) && (
          <div className="flex flex-wrap items-end gap-3 pt-1">
            {requiereSolicitud && (
              <>
                <label className="flex flex-col gap-1 font-label-xs">
                  Tipo de solicitud (PL/XC/XF)
                  <select
                    className="rounded-lg border border-outline-variant px-2 py-1"
                    value={tipoSolicitud}
                    onChange={(e) => setTipoSolicitud(e.target.value as TipoSolicitudSat)}
                  >
                    <option value="AF">AF — Acto de fiscalización</option>
                    <option value="FC">FC — Fiscalización compulsa</option>
                    <option value="DE">DE — Devolución</option>
                    <option value="CO">CO — Compensación</option>
                  </select>
                </label>
                {usaNumOrden ? (
                  <label className="flex flex-col gap-1 font-label-xs">
                    Número de orden
                    <input
                      type="text"
                      placeholder="Ej. ABC1234567/26"
                      className="w-44 rounded-lg border border-outline-variant px-2 py-1"
                      value={numOrden}
                      onChange={(e) => setNumOrden(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="flex flex-col gap-1 font-label-xs">
                    Número de trámite
                    <input
                      type="text"
                      placeholder="Ej. DC1234567890"
                      className="w-44 rounded-lg border border-outline-variant px-2 py-1"
                      value={numTramite}
                      onChange={(e) => setNumTramite(e.target.value)}
                    />
                  </label>
                )}
              </>
            )}
            {requiereFechaMod && (
              <label className="flex flex-col gap-1 font-label-xs">
                Fecha de modificación (BC)
                <input
                  type="date"
                  className="rounded-lg border border-outline-variant px-2 py-1"
                  value={fechaModificacion}
                  onChange={(e) => setFechaModificacion(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
      </section>

      {avisoDescarga && (
        <Alert tone="info" title="Archivo listo">
          {avisoDescarga}
        </Alert>
      )}

      {error && (
        <Alert tone="danger" title="No se pudo armar el paquete">
          {error}
        </Alert>
      )}

      {paquete && (
        <>
          {paquete.razones.length > 0 && (
            <Alert tone="warning" title="El paquete no está listo">
              <ul className="list-disc pl-4 space-y-1">
                {paquete.razones.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </Alert>
          )}

          <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-xs uppercase text-on-surface-variant">IVA acreditable</p>
              <p className="font-headline-sm font-semibold tabular-nums">
                {dinero(iva?.acreditableCentavos)}
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-xs uppercase text-on-surface-variant">IVA trasladado</p>
              <p className="font-headline-sm font-semibold tabular-nums">
                {dinero(iva?.trasladadoCentavos)}
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-xs uppercase text-on-surface-variant">
                IVA a cargo / a favor
              </p>
              <p className="font-headline-sm font-semibold tabular-nums">
                {(iva?.aCargoCentavos ?? 0) > 0
                  ? dinero(iva?.aCargoCentavos)
                  : `A favor ${dinero(iva?.aFavorCentavos)}`}
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-xs uppercase text-on-surface-variant">ISR provisional</p>
              <p className="font-headline-sm font-semibold tabular-nums">
                {dinero(isr?.isrCentavos ?? 0)}
              </p>
            </div>
          </section>

          {paquete.declaracion.advertencias.length > 0 && (
            <Alert tone="warning" title="Advertencias de la declaración">
              <ul className="list-disc pl-4 space-y-1">
                {paquete.declaracion.advertencias.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </Alert>
          )}

          <section className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-xl border border-outline-variant p-4 flex flex-col justify-between gap-3">
              <div>
                <p className="font-label-sm font-semibold">DIOT</p>
                <p className="font-body-sm mt-1 text-on-surface-variant">
                  {paquete.diot.filas.length} fila(s) · validación{" "}
                  {paquete.diot.validacion.valido
                    ? "OK"
                    : `${paquete.diot.validacion.errores.length} error(es)`}
                </p>
                {conciliacion && (
                  <p className="font-label-xs mt-2 tabular-nums text-on-surface-variant">
                    IVA ret. proveedores · DIOT: {pesos(conciliacion.retenidoDiot)} · CFDI:{" "}
                    {pesos(conciliacion.retenidoIvaRecibidos)} · Oblig.:{" "}
                    {pesos(conciliacion.obligacionRetIva)}
                  </p>
                )}
                <p className="font-label-xs mt-2 text-on-surface-variant">
                  El ISR retenido no va en la DIOT: va en la declaración de retenciones de ISR.
                </p>
              </div>
              <div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={paquete.diot.filas.length === 0}
                  onClick={manejarDescargarDiot}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  Descargar TXT DIOT
                </Button>
              </div>
            </div>

            <div className="rounded-xl border border-outline-variant p-4 flex flex-col justify-between gap-3">
              <div>
                <p className="font-label-sm font-semibold">Contabilidad electrónica (Anexo 24)</p>
                <p className="font-body-sm mt-1 text-on-surface-variant">
                  {paquete.anexo24.cuentas} cuenta(s) con movimiento · {paquete.anexo24.polizas}{" "}
                  póliza(s) · {paquete.anexo24.archivos.length} archivo(s)
                </p>
                {paquete.anexo24.errores.length > 0 && (
                  <p className="font-label-xs mt-2 text-rose-800">
                    {paquete.anexo24.errores.slice(0, 3).join(" · ")}
                  </p>
                )}
              </div>
              {paquete.anexo24.archivos.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {paquete.anexo24.archivos.map((archivo) => (
                    <Button
                      key={archivo.nombre}
                      size="sm"
                      variant="secondary"
                      onClick={() => manejarDescargarArchivoAnexo(archivo)}
                    >
                      <Download className="mr-1 h-3 w-3" />
                      {archivo.tipo}.zip
                    </Button>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-sm font-semibold">Obligaciones del mes</p>
              <p className="font-body-sm mt-1 text-on-surface-variant">
                {paquete.obligaciones.rows.length} obligación(es) ·{" "}
                {paquete.obligaciones.resumen.pendientes} pendiente(s) ·{" "}
                {paquete.obligaciones.resumen.vencidas} vencida(s)
              </p>
            </div>
          </section>

          <section className="rounded-xl border border-outline-variant p-4">
            <p className="font-label-sm font-semibold">Nómina</p>
            <p className="font-body-sm mt-1 text-on-surface-variant">{paquete.nomina.estado}</p>
            <p className="font-label-xs mt-2 text-on-surface-variant">
              El estado completo de IMSS/SUA/IDSE vive en su módulo; este paquete solo lo enlaza.
            </p>
          </section>

          {activeOrganization?.id && (
            <ComparacionCruzadaIvaIsrPanel
              organizationId={activeOrganization.id}
              legalEntityId={activeLegalEntityId}
              rfcEntidad={paquete.encabezado.rfc}
              empresaNombre={paquete.encabezado.nombre}
              periodo={`${anio}-${String(mes).padStart(2, "0")}`}
              obligaciones={paquete.obligaciones.rows}
              onResumenCargado={setConciliacionCruzada}
            />
          )}

          {activeOrganization?.id && (
            <PreValidadorDiotAnexo24Panel
              organizationId={activeOrganization.id}
              legalEntityId={activeLegalEntityId}
              entidadRfc={paquete.encabezado.rfc}
              despachoNombre={activeOrganization.name}
              periodo={`${anio}-${String(mes).padStart(2, "0")}`}
              tiposAnexo24={tiposAnexo24}
              tipoSolicitud={requiereSolicitud ? tipoSolicitud : undefined}
              numOrden={requiereSolicitud && usaNumOrden ? numOrden.trim() || undefined : undefined}
              numTramite={
                requiereSolicitud && !usaNumOrden ? numTramite.trim() || undefined : undefined
              }
              fechaModificacion={
                requiereFechaMod ? fechaModificacion.trim() || undefined : undefined
              }
            />
          )}

          <p className="font-label-xs text-on-surface-variant">
            KONTIA prepara los cálculos y los archivos; el contador los revisa, los presenta en el
            portal del SAT y aquí registra el acuse.
          </p>
        </>
      )}
    </Page>
  );
}
