// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cierre mensual guiado
 * ---------------------------------------------------------------------------
 * Por empresa y período: muestra el estado de las 3 dimensiones (operativo, contable, fiscal)
 * derivado de EVIDENCIA y enlaza a la pantalla donde se resuelve cada pendiente.
 */
import { useEffect, useState } from "react";
import { mesActual } from "@/kontia/lib/periodo";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { Badge } from "@/kontia/components/ui/badge";
import { Button } from "@/kontia/components/ui/button";
import { StatsCard } from "@/kontia/components/ui/stats-card";
import { useActiveEntity } from "@/kontia/hooks/useActiveEntity";
import {
  cargarCierreMensual,
  cerrarPeriodoConConfirmacion,
  type CierreMensual,
} from "@/kontia/services/contabilidad/cierreMensualService";
import { PreCierreMultiempresaPanel } from "@/kontia/components/cierre/PreCierreMultiempresaPanel";
import { ComparacionCruzadaIvaIsrPanel } from "@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel";
import { EVENTO_CFDI_ACTUALIZADO } from "@/kontia/lib/invalidarCfdi";
import { descargarCsv } from "@/kontia/lib/csvExport";

const INPUT =
  "rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm";

const ETIQUETA: Record<string, string> = {
  no_descargado: "Sin descargar",
  descargado: "Descargado",
  importado: "Por clasificar",
  clasificado: "Clasificado",
  conciliado: "Conciliado",
  sin_poliza: "Sin póliza",
  poliza_propuesta: "Póliza propuesta",
  contabilizada: "Contabilizada",
  pendiente_validacion: "Pendiente",
  con_hallazgo: "Con hallazgo",
  validado: "Validado",
  determinado: "Determinado",
};

const ETIQUETA_PERIODO: Record<string, string> = {
  open: "Abierto",
  review: "En revisión",
  closed: "Cerrado",
  reopened: "Reabierto",
};

export default function CierreMensualPage() {
  const { user, activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const { entities, entityId, setEntityId } = useActiveEntity(orgId);
  const [searchParams] = useSearchParams();
  const entidadParam = searchParams.get("entidad");
  const mesParam = searchParams.get("mes");
  const entidadCierre = entityId;

  useEffect(() => {
    if (entidadParam && entities.some((e) => e.id === entidadParam) && entidadParam !== entityId) {
      setEntityId(entidadParam);
    }
  }, [entidadParam, entities, entityId, setEntityId]);
  const [mes, setMes] = useState(
    mesParam && /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : mesActual(),
  );
  const [cierre, setCierre] = useState<CierreMensual | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [mostrarConfirmarCierre, setMostrarConfirmarCierre] = useState(false);
  const [aceptoPendientes, setAceptoPendientes] = useState(false);
  const [cerrando, setCerrando] = useState(false);

  const [recargaNonce, setRecargaNonce] = useState(0);

  useEffect(() => {
    const onCfdiUpdated = () => setRecargaNonce((n) => n + 1);
    window.addEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
    return () => window.removeEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
  }, []);

  useEffect(() => {
    setMostrarConfirmarCierre(false);
    setAceptoPendientes(false);
    setMensaje(null);
  }, [entidadCierre, mes]);

  useEffect(() => {
    if (!orgId || !entidadCierre) {
      setCierre(null);
      return;
    }
    const [y, m] = mes.split("-").map(Number);
    let vivo = true;
    setCargando(true);
    setError(null);
    void cargarCierreMensual({
      organizationId: orgId,
      legalEntityId: entidadCierre,
      year: y,
      month: m,
    })
      .then((c) => {
        if (vivo) setCierre(c);
      })
      .catch((e) => {
        if (vivo) setError((e as Error).message);
      })
      .finally(() => {
        if (vivo) setCargando(false);
      });
    return () => {
      vivo = false;
    };
  }, [orgId, entidadCierre, mes, recargaNonce]);

  const est = cierre?.estado;
  const met = cierre?.metricas;
  const entidadActual = entities.find((e) => e.id === entidadCierre);
  const periodoCerrado = cierre?.periodStatus === "closed";

  const pendientes = met
    ? [
        {
          label: "DFN pendientes de confirmar o aprobar",
          count: met.dfnPendientes,
          to: "/contabilidad/bandeja-inteligente",
        },
        {
          label: "Facturas PPD sin complemento REP completo",
          count: met.ppdSinRep,
          to: "/cobranza/ppd?tab=monitor",
        },
        {
          label: "Movimientos bancarios sin conciliar",
          count: met.bancoPendiente,
          to: "/conciliacion",
        },
        {
          label: "Pólizas en borrador sin contabilizar",
          count: met.polizasBorrador,
          to: `/contabilidad/electronica?entidad=${entityId ?? ""}`,
        },
        {
          label: "CFDI sin clasificar",
          count: met.cfdiSinClasificar,
          to: `/facturas?entidad=${entityId ?? ""}`,
        },
        {
          label: "Obligaciones fiscales pendientes",
          count: met.obligacionesPendientes,
          to: `/calculo-601?entidad=${entityId ?? ""}`,
        },
      ].filter((p) => p.count > 0)
    : [];

  const exportarCsvCierre = () => {
    if (!cierre || !est || !met) return;
    const empresa = entidadActual?.legal_name || entidadActual?.rfc || "Empresa";
    const rfc = entidadActual?.rfc || "";
    const encabezados = [
      "Empresa",
      "RFC",
      "Período",
      "Estado período",
      "Categoría",
      "Indicador",
      "Valor",
      "Estado dimensión",
    ];
    const filas: Array<Array<string | number>> = [
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Resumen",
        "Avance del cierre (%)",
        cierre.avance,
        "",
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Operación",
        "CFDI del período",
        met.cfdiTotal,
        ETIQUETA[est.operativo] ?? est.operativo,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Operación",
        "CFDI sin clasificar",
        met.cfdiSinClasificar,
        ETIQUETA[est.operativo] ?? est.operativo,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Operación",
        "DFN pendientes",
        met.dfnPendientes,
        ETIQUETA[est.operativo] ?? est.operativo,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Operación",
        "PPD sin REP",
        met.ppdSinRep,
        ETIQUETA[est.operativo] ?? est.operativo,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Operación",
        "Movimientos banco pendientes",
        met.bancoPendiente,
        ETIQUETA[est.operativo] ?? est.operativo,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Contabilidad",
        "Pólizas contabilizadas",
        met.polizasContabilizadas,
        ETIQUETA[est.contable] ?? est.contable,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Contabilidad",
        "Pólizas en borrador",
        met.polizasBorrador,
        ETIQUETA[est.contable] ?? est.contable,
      ],
      [
        empresa,
        rfc,
        mes,
        ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus,
        "Fiscal",
        "Obligaciones pendientes",
        met.obligacionesPendientes,
        ETIQUETA[est.fiscal] ?? est.fiscal,
      ],
    ];
    const slug = (rfc || "empresa").replace(/[^a-zA-Z0-9_-]/g, "");
    descargarCsv(`cierre-mensual-${slug}-${mes}.csv`, encabezados, filas);
  };

  const confirmarCierrePeriodo = async () => {
    if (!orgId || !entidadCierre || !user?.id) {
      setError("Falta la sesión, organización o empresa activa para cerrar el período.");
      return;
    }
    const [y, m] = mes.split("-").map(Number);
    setCerrando(true);
    setError(null);
    setMensaje(null);
    try {
      await cerrarPeriodoConConfirmacion({
        organizationId: orgId,
        legalEntityId: entidadCierre,
        year: y,
        month: m,
        actorId: user.id,
      });
      setCierre((prev) => (prev ? { ...prev, periodStatus: "closed" } : prev));
      setMostrarConfirmarCierre(false);
      setAceptoPendientes(false);
      setMensaje(
        `Período ${mes} cerrado correctamente${pendientes.length > 0 ? " (con confirmación de pendientes)." : "."}`,
      );
      setRecargaNonce((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cerrar el período.");
    } finally {
      setCerrando(false);
    }
  };

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CIERRE MENSUAL</p>
          <div className="flex flex-wrap items-center gap-2">
            <h1>Cierre del período</h1>
            {cierre && (
              <Badge variant={periodoCerrado ? "success" : "neutral"} size="sm">
                {ETIQUETA_PERIODO[cierre.periodStatus] ?? cierre.periodStatus}
              </Badge>
            )}
          </div>
          <p className="font-body-sm text-on-surface-variant">
            Estado por evidencia: operativo, contable y fiscal.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {entities.length > 0 && (
            <label className="text-xs">
              Empresa
              <select
                className="ml-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5"
                value={entityId ?? ""}
                onChange={(e) => setEntityId(e.target.value)}
              >
                {entities.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.legal_name || e.rfc}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-xs">
            Período
            <input
              type="month"
              className={`${INPUT} ml-1`}
              value={mes}
              onChange={(e) => setMes(e.target.value)}
            />
          </label>
          <Button
            size="sm"
            variant="secondary"
            disabled={!cierre || cargando}
            onClick={exportarCsvCierre}
          >
            Exportar CSV
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!cierre || cargando || periodoCerrado || !user?.id}
            onClick={() => {
              setAceptoPendientes(pendientes.length === 0);
              setMostrarConfirmarCierre(true);
            }}
          >
            {periodoCerrado ? "Período cerrado" : "Cerrar período"}
          </Button>
        </div>
      </header>

      {mensaje && (
        <p
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 font-body-sm text-emerald-900"
        >
          {mensaje}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">
          {error}
        </p>
      )}
      {cargando && <p className="font-body-sm text-on-surface-variant">Calculando el cierre…</p>}

      {mostrarConfirmarCierre && cierre && met && (
        <section
          role="region"
          aria-label="Confirmar cierre de período"
          className={`rounded-xl border p-4 space-y-3 ${pendientes.length > 0 ? "border-amber-300 bg-amber-50" : "border-emerald-300 bg-emerald-50"}`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-sm">
              {pendientes.length > 0
                ? `Advertencia: hay ${pendientes.length} rubro(s) con pendientes en ${mes}`
                : `Confirmar cierre del período ${mes}`}
            </h2>
            <Badge variant={pendientes.length > 0 ? "warning" : "success"} size="sm">
              Avance {cierre.avance}%
            </Badge>
          </div>

          {pendientes.length > 0 ? (
            <>
              <p className="font-body-sm text-amber-950">
                Puedes resolver los pendientes antes de cerrar o confirmar explícitamente el cierre
                con advertencias:
              </p>
              <ul className="list-disc space-y-1 pl-5 font-body-sm text-amber-950">
                {pendientes.map((p) => (
                  <li key={p.label}>
                    <strong>{p.count}</strong> · {p.label}{" "}
                    <Link className="underline font-medium" to={p.to}>
                      Revisar →
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="font-body-sm text-emerald-950">
              No hay pendientes registrados en DFN, PPD/REP, banco ni pólizas borrador para {mes}.
            </p>
          )}

          <label className="flex items-start gap-2 font-body-sm">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={aceptoPendientes}
              onChange={(e) => setAceptoPendientes(e.target.checked)}
            />
            <span>
              {pendientes.length > 0
                ? `Confirmo que revisé las advertencias anteriores y deseo cerrar el período ${mes} con pendientes abiertos.`
                : `Confirmo el cierre del período ${mes} para ${entidadActual?.legal_name || entidadActual?.rfc || "esta empresa"}.`}
            </span>
          </label>

          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={!aceptoPendientes || cerrando}
              onClick={() => void confirmarCierrePeriodo()}
            >
              {cerrando ? "Cerrando…" : "Confirmar cierre"}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={cerrando}
              onClick={() => {
                setMostrarConfirmarCierre(false);
                setAceptoPendientes(false);
              }}
            >
              Cancelar
            </Button>
          </div>
        </section>
      )}

      {cierre && est && met && (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <StatsCard
              titulo="Avance del cierre"
              valor={`${cierre.avance}%`}
              detalle="por evidencia"
              tono={
                cierre.avance >= 100 ? "positive" : cierre.avance >= 50 ? "warning" : "negative"
              }
              icono="trending_up"
            />
            <StatsCard
              titulo="CFDI del período"
              valor={String(met.cfdiTotal)}
              detalle={`${met.cfdiSinClasificar} sin clasificar`}
              tono={met.cfdiSinClasificar > 0 ? "warning" : "neutral"}
              icono="receipt_long"
            />
            <StatsCard
              titulo="DFN pendientes"
              valor={String(met.dfnPendientes)}
              detalle="por confirmar o aprobar"
              tono={met.dfnPendientes > 0 ? "warning" : "positive"}
              icono="inbox"
            />
            <StatsCard
              titulo="PPD sin REP"
              valor={String(met.ppdSinRep)}
              detalle="complementos pendientes"
              tono={met.ppdSinRep > 0 ? "warning" : "positive"}
              icono="payments"
            />
            <StatsCard
              titulo="Pólizas contabilizadas"
              valor={String(met.polizasContabilizadas)}
              detalle={`${met.polizasBorrador} en borrador`}
              tono={met.polizasBorrador > 0 ? "warning" : "neutral"}
              icono="edit_note"
            />
            <StatsCard
              titulo="Obligaciones pendientes"
              valor={String(met.obligacionesPendientes)}
              detalle="del período"
              tono={met.obligacionesPendientes > 0 ? "negative" : "positive"}
              icono="fact_check"
            />
          </section>

          <div className="grid gap-4 md:grid-cols-3">
            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">1. Operación · comprobantes y banco</h2>
              <Badge variant={est.operativo === "conciliado" ? "success" : "warning"} size="sm">
                {ETIQUETA[est.operativo] ?? est.operativo}
              </Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.cfdiSinClasificar > 0
                  ? `${met.cfdiSinClasificar} concepto(s) sin clasificar.`
                  : "CFDI clasificados."}
                {met.dfnPendientes > 0
                  ? ` ${met.dfnPendientes} DFN pendiente(s) de confirmar o aprobar.`
                  : " DFN al corriente."}
                {met.ppdSinRep > 0
                  ? ` ${met.ppdSinRep} factura(s) PPD sin REP completo.`
                  : " PPD/REP al corriente."}
                {met.bancoPendiente > 0
                  ? ` ${met.bancoPendiente} movimiento(s) de banco pendientes de conciliar.`
                  : " Banco conciliado."}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
                <Link className="portfolio-link" to={`/contabilidad/bandeja-inteligente`}>
                  Buzón DFN ({met.dfnPendientes}) →
                </Link>
                <Link className="portfolio-link" to={`/cobranza/ppd?tab=monitor`}>
                  PPD / REP ({met.ppdSinRep}) →
                </Link>
                <Link className="portfolio-link" to={`/conciliacion`}>
                  Conciliación ({met.bancoPendiente}) →
                </Link>
                <Link className="portfolio-link" to={`/facturas?entidad=${entityId ?? ""}`}>
                  Facturas →
                </Link>
              </div>
            </section>

            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">2. Contabilidad · pólizas</h2>
              <Badge variant={est.contable === "contabilizada" ? "success" : "warning"} size="sm">
                {ETIQUETA[est.contable] ?? est.contable}
              </Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.polizasBorrador > 0
                  ? `${met.polizasBorrador} póliza(s) en borrador por contabilizar.`
                  : "Sin pólizas en borrador."}
              </p>
              <Link
                className="portfolio-link"
                to={`/contabilidad/electronica?entidad=${entityId ?? ""}`}
              >
                Ir a pólizas →
              </Link>
            </section>

            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">3. Cumplimiento fiscal</h2>
              <Badge
                variant={
                  est.fiscal === "validado" || est.fiscal === "determinado" ? "success" : "warning"
                }
                size="sm"
              >
                {ETIQUETA[est.fiscal] ?? est.fiscal}
              </Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.obligacionesPendientes > 0
                  ? `${met.obligacionesPendientes} obligación(es) pendientes.`
                  : "Obligaciones al corriente."}
              </p>
              <Link className="portfolio-link" to={`/calculo-601?entidad=${entityId ?? ""}`}>
                Ir al cálculo 601 →
              </Link>
            </section>
          </div>

          <p className="font-label-xs text-on-surface-variant">
            El avance se calcula por evidencia real (CFDI clasificados, pólizas posteadas, banco
            conciliado, obligaciones presentadas), no por pantallas visitadas.
          </p>
        </>
      )}

      {orgId && entidadCierre && entidadActual?.rfc && (
        <ComparacionCruzadaIvaIsrPanel
          organizationId={orgId}
          legalEntityId={entidadCierre}
          rfcEntidad={entidadActual.rfc}
          empresaNombre={entidadActual.legal_name ?? entidadActual.rfc}
          periodo={mes}
        />
      )}

      {orgId && (
        <PreCierreMultiempresaPanel
          organizationId={orgId}
          despachoNombre={activeOrganization?.name}
          periodoInicial={mes}
        />
      )}
    </main>
  );
}
