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
import { useAuth } from "@/kontia/contexts/AuthContext";
import { cargarPaqueteMensual, type PaqueteMensual } from "@/kontia/services/paqueteMensualService";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Alert } from "@/kontia/components/ui/alert";
import { Button } from "@/kontia/components/ui/button";
import { LoadingState } from "@/kontia/components/ui/loading";
import { PreValidadorDiotAnexo24Panel } from "@/kontia/components/contabilidad/PreValidadorDiotAnexo24Panel";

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

const dinero = (centavos: number | null | undefined) =>
  typeof centavos === "number"
    ? (centavos / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" })
    : "—";

const hoy = new Date();

export default function PaqueteMensualPage() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const [anio, setAnio] = useState(hoy.getFullYear());
  const [mes, setMes] = useState(hoy.getMonth() + 1);
  const [paquete, setPaquete] = useState<PaqueteMensual | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!activeOrganization?.id || !activeLegalEntityId) {
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      setPaquete(
        await cargarPaqueteMensual({
          organizationId: activeOrganization.id,
          legalEntityId: activeLegalEntityId,
          anio,
          mes,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
      setPaquete(null);
    } finally {
      setCargando(false);
    }
  }, [activeOrganization?.id, activeLegalEntityId, anio, mes]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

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
            <span
              className={`rounded-full px-3 py-1 font-label-xs font-semibold ${paquete.listo ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}
            >
              {paquete.listo ? "Listo para revisar" : "No listo"}
            </span>
          ) : null
        }
      />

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
            <div className="rounded-xl border border-outline-variant p-4">
              <p className="font-label-sm font-semibold">DIOT</p>
              <p className="font-body-sm mt-1 text-on-surface-variant">
                {paquete.diot.filas.length} fila(s) · validación{" "}
                {paquete.diot.validacion.valido
                  ? "OK"
                  : `${paquete.diot.validacion.errores.length} error(es)`}
              </p>
              <p className="font-label-xs mt-2 text-on-surface-variant">
                El ISR retenido no va en la DIOT: va en la declaración de retenciones de ISR.
              </p>
            </div>
            <div className="rounded-xl border border-outline-variant p-4">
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
            <PreValidadorDiotAnexo24Panel
              organizationId={activeOrganization.id}
              legalEntityId={activeLegalEntityId}
              entidadRfc={paquete.encabezado.rfc}
              despachoNombre={activeOrganization.name}
              periodo={`${anio}-${String(mes).padStart(2, "0")}`}
              tiposAnexo24={["CT", "BN"]}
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
