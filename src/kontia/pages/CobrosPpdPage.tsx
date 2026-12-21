// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { InvoiceSummaryScope, InvoiceIdentity } from "../components/facturas/InvoiceIdentity";
import { CobranzaTabs } from "../components/cobranza/CobranzaTabs";
import { ConfirmacionMasivaCobrosPpdPanel } from "../components/cobranza/ConfirmacionMasivaCobrosPpdPanel";
/**
 * KONTIA — Cobros PPD multi-factura (rebanada 1).
 * Crea un cobro, permite aplicar una transferencia a varias facturas y confirma en servidor.
 * La importación del XML y la exportación viven en rebanadas posteriores.
 *
 * Esta pantalla conserva la misma interfaz de comportamiento: hooks, handlers, servicios,
 * validaciones y navegación. El rediseño es exclusivamente de presentación.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { cargarEmpresasYActiva } from "@/kontia/hooks/useActiveEntity";
import { useRepRealtimeSync } from "@/kontia/hooks/useRepRealtimeSync";
import { validarAsignacionFacturasPpd } from "@/kontia/services/validacionPago";
import {
  autorizarExcepcion,
  centavosDesdeDecimal,
  confirmarCobro,
  crearCobro,
  decimalDesdeCentavos,
  listarCobros,
  listarFacturasElegibles,
  solicitarExcepcion,
  sugerirAplicacionFifo,
  type AplicacionPropuesta,
  type CobroListado,
  type FacturaElegible,
} from "@/kontia/services/paymentCollectionsService";
import {
  activarAnticipo,
  calcularDiferenciaCobro,
  cancelarAnticipo,
  listarMovimientosCobrables,
  registrarAnticipoPendiente,
  validarCobroConMovimiento,
  vincularAnticipoACobro,
  type MovimientoCobrable,
} from "@/kontia/services/customerAdvancesService";
import {
  cargarCuentasYSeleccion,
  generarPolizaAnticipo,
  type CuentaPoliza,
} from "@/kontia/services/advanceAccountingService";
import { Badge } from "@/kontia/components/ui/badge";
import { EstadoBadge } from "@/kontia/components/ui/estado-badge";
import { Button } from "@/kontia/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/kontia/components/ui/table";

const formatoMoneda = new Intl.NumberFormat("es-MX", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const dinero = (centavos: number): string => "$" + formatoMoneda.format(centavos / 100);

const fechaCorta = (iso: string): string => {
  const [anio, mes, dia] = iso.slice(0, 10).split("-");
  return dia && mes && anio ? `${dia}/${mes}/${anio}` : iso;
};

const uuidCorto = (uuid: string): string =>
  uuid.length > 16 ? `${uuid.slice(0, 8)}…${uuid.slice(-4)}` : uuid;

const CLASE_INPUT =
  "h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface placeholder:text-on-surface-variant/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export default function CobrosPpdPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [entidad, setEntidad] = useState<string | null>(null);
  const [entidadInfo, setEntidadInfo] = useState<{ nombre?: string; rfc?: string }>({});
  const [facturas, setFacturas] = useState<FacturaElegible[]>([]);
  const [seleccion, setSeleccion] = useState<Record<string, number>>({});
  const [montoDeposito, setMontoDeposito] = useState("");
  const [fecha, setFecha] = useState(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Mexico_City",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date()),
  );
  const [referencia, setReferencia] = useState("");
  const [cobros, setCobros] = useState<CobroListado[]>([]);
  const [cobroCreado, setCobroCreado] = useState<string | null>(null);
  const [movimientos, setMovimientos] = useState<MovimientoCobrable[]>([]);
  const [movimientoId, setMovimientoId] = useState("");
  const [aceptaAnticipo, setAceptaAnticipo] = useState(false);
  const [anticipoCreado, setAnticipoCreado] = useState<{ id: string; amountCents: number } | null>(
    null,
  );
  const [cuentasPoliza, setCuentasPoliza] = useState<CuentaPoliza[]>([]);
  const [bancoCuenta, setBancoCuenta] = useState("");
  const [clienteCuenta, setClienteCuenta] = useState("");
  const [anticipoCuenta, setAnticipoCuenta] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [actualizandoEnVivo, setActualizandoEnVivo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [refreshMasivo, setRefreshMasivo] = useState(0);
  const cargaInicialLista = useRef(false);
  const [paso, setPaso] = useState<1 | 2 | 3>(() => {
    if (typeof window === "undefined") return 1;
    return new URLSearchParams(window.location.search).get("paso") === "2" ? 2 : 1;
  });

  const cargar = useCallback(async (silencioso = false) => {
    if (!activeOrganization?.id) return;
    if (silencioso && cargaInicialLista.current) setActualizandoEnVivo(true);
    else setCargando(true);
    if (!silencioso) setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(activeOrganization.id);
      const id =
        activeLegalEntityId && entities.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : activa;
      setEntidad(id);
      const info = entities.find((e) => e.id === id);
      setEntidadInfo({ nombre: info?.legal_name ?? undefined, rfc: info?.rfc || undefined });
      if (!id) return;
      const [disponibles, lista] = await Promise.all([
        listarFacturasElegibles({ organizationId: activeOrganization.id, legalEntityId: id }),
        listarCobros({ organizationId: activeOrganization.id, legalEntityId: id, limite: 20 }),
      ]);
      setFacturas(disponibles);
      setCobros(lista);
      setSeleccion((prev) => {
        if (Object.keys(prev).length === 0) return prev;
        const porId = new Map(disponibles.map((f) => [f.id, f]));
        const siguiente: Record<string, number> = {};
        let ajustadas = 0;
        let quitadas = 0;
        for (const [idFactura, monto] of Object.entries(prev)) {
          const actual = porId.get(idFactura);
          if (!actual || actual.saldoCents <= 0) {
            quitadas += 1;
            continue;
          }
          if (monto > actual.saldoCents) {
            siguiente[idFactura] = actual.saldoCents;
            ajustadas += 1;
          } else {
            siguiente[idFactura] = monto;
          }
        }
        if (quitadas > 0 || ajustadas > 0) {
          setAviso(
            `Saldos actualizados en tiempo real: ${quitadas > 0 ? `${quitadas} factura(s) quitada(s) por haberse liquidado` : ""}${quitadas > 0 && ajustadas > 0 ? " y " : ""}${ajustadas > 0 ? `${ajustadas} importe(s) ajustado(s) al nuevo saldo disponible` : ""}.`,
          );
        }
        return siguiente;
      });
      try {
        setMovimientos(
          await listarMovimientosCobrables({
            organizationId: activeOrganization.id,
            legalEntityId: id,
          }),
        );
      } catch {
        setMovimientos([]);
      }
      try {
        const { cuentas, sugeridas } = await cargarCuentasYSeleccion({
          organizationId: activeOrganization.id,
          legalEntityId: id,
        });
        setCuentasPoliza(cuentas);
        setBancoCuenta((prev) => prev || sugeridas.banco || "");
        setClienteCuenta((prev) => prev || sugeridas.clientes || "");
        setAnticipoCuenta((prev) => prev || sugeridas.anticipos || "");
      } catch {
        setCuentasPoliza([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      cargaInicialLista.current = true;
      setCargando(false);
      setActualizandoEnVivo(false);
    }
  }, [activeOrganization?.id, activeLegalEntityId]);

  useEffect(() => void cargar(false), [cargar]);

  useRepRealtimeSync({
    organizationId: activeOrganization?.id,
    legalEntityId: entidad,
    onUpdate: () => {
      setRefreshMasivo((n) => n + 1);
      return cargar(true);
    },
  });

  const elegidas = useMemo(() => facturas.filter((f) => f.id in seleccion), [facturas, seleccion]);
  const validacionAsignacion = useMemo(
    () => validarAsignacionFacturasPpd(elegidas, seleccion),
    [elegidas, seleccion],
  );
  const total = validacionAsignacion.totalCents;
  const cliente = elegidas[0];
  const movimiento = movimientos.find((m) => m.id === movimientoId) ?? null;
  const diferencia = movimiento
    ? calcularDiferenciaCobro({ depositoCents: movimiento.amountCents, aplicadoCents: total })
    : null;
  const montoDepositoCents = (() => {
    try {
      const c = centavosDesdeDecimal(montoDeposito || "0");
      return c > 0 ? c : null;
    } catch {
      return null;
    }
  })();
  const montoValido = montoDepositoCents !== null;
  const validacionMovimiento = validarCobroConMovimiento({
    movimientoCents: movimiento ? movimiento.amountCents : null,
    aplicadoCents: total,
    aceptaAnticipo,
    // La disponibilidad real se descubre al registrar; si falta 0109 el error lo explica.
    anticipoDisponible: true,
  });

  const alternar = (f: FacturaElegible) => {
    setSeleccion((prev) => {
      const copia = { ...prev };
      if (f.id in copia) delete copia[f.id];
      else copia[f.id] = f.saldoCents;
      return copia;
    });
  };

  const sugerirFifo = () => {
    setError(null);
    setAviso(null);
    try {
      if (elegidas.length === 0) {
        throw new Error(
          "Marca al menos una factura del cliente para sugerir la distribución FIFO.",
        );
      }
      const clienteRfc = elegidas[0].clienteRfc;
      if (elegidas.some((f) => f.clienteRfc !== clienteRfc)) {
        throw new Error(
          "La selección mezcla clientes; deja sólo facturas de un cliente para usar FIFO.",
        );
      }
      const monto = centavosDesdeDecimal(montoDeposito || "0", "Monto del depósito");
      if (monto <= 0)
        throw new Error("Captura el monto del depósito para sugerir la distribución.");
      const delCliente = facturas.filter((f) => f.clienteRfc === clienteRfc);
      const asignacion = sugerirAplicacionFifo({ montoCents: monto, facturas: delCliente });
      const aplicado = Object.values(asignacion).reduce((a, b) => a + b, 0);
      setSeleccion(asignacion);
      setAviso(
        aplicado === monto
          ? `Distribución FIFO aplicada: ${dinero(aplicado)} en ${Object.keys(asignacion).length} factura(s).`
          : `Distribución FIFO aplicada por ${dinero(aplicado)}; faltan ${dinero(monto - aplicado)} porque las facturas del cliente no alcanzan.`,
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const crear = async () => {
    if (!activeOrganization?.id || !entidad || !cliente || elegidas.length === 0 || enviando) return;
    setEnviando(true);
    setError(null);
    setAviso(null);
    setCobroCreado(null);
    setAnticipoCreado(null);
    let anticipoId: string | null = null;
    try {
      const checkAsignacion = validarAsignacionFacturasPpd(elegidas, seleccion);
      if (!checkAsignacion.ok) {
        throw new Error(checkAsignacion.errores[0]);
      }
      const validacion = validarCobroConMovimiento({
        movimientoCents: movimiento ? movimiento.amountCents : null,
        aplicadoCents: total,
        aceptaAnticipo,
        anticipoDisponible: true,
      });
      if (!validacion.ok) throw new Error(validacion.errores[0]);
      const aplicaciones: AplicacionPropuesta[] = elegidas.map((f) => ({
        cfdiDocumentId: f.id,
        amountCents: seleccion[f.id] ?? 0,
        previousBalanceCents: f.saldoCents,
        resultingBalanceCents: f.saldoCents - (seleccion[f.id] ?? 0),
        partialityNumber: f.siguienteParcialidad ?? 1,
      }));
      if (movimiento && validacion.diferenciaCents > 0) {
        const anticipo = await registrarAnticipoPendiente({
          organizationId: activeOrganization.id,
          legalEntityId: entidad,
          customerRfc: cliente.clienteRfc,
          customerName: cliente.clienteNombre,
          amountCents: validacion.diferenciaCents,
          bankTransactionId: movimiento.id,
        });
        anticipoId = anticipo.id;
      }
      try {
        const { id } = await crearCobro({
          organizationId: activeOrganization.id,
          legalEntityId: entidad,
          customerRfc: cliente.clienteRfc,
          customerName: cliente.clienteNombre,
          collectionDate: fecha,
          amountCents: total,
          paymentForm: "03",
          reference: referencia || undefined,
          idempotencyKey: `ppd-${Date.now()}`,
          aplicaciones,
          bankTransactionId: movimiento?.id,
        });
        if (anticipoId) await vincularAnticipoACobro(anticipoId, id);
        setCobroCreado(id);
        setPaso(3);
        setAnticipoCreado(
          anticipoId ? { id: anticipoId, amountCents: validacion.diferenciaCents } : null,
        );
        setSeleccion({});
        setAviso(
          `Pago registrado (${decimalDesdeCentavos(total)}).` +
            (validacion.diferenciaCents > 0
              ? ` Diferencia de ${dinero(validacion.diferenciaCents)} registrada como anticipo.`
              : "") +
            " Pendiente de confirmar.",
        );
        setRefreshMasivo((n) => n + 1);
        await queryClient.invalidateQueries({ queryKey: ["rep-followup", activeOrganization.id] });
        await cargar(true);
      } catch (eCrear) {
        if (anticipoId) {
          try {
            await cancelarAnticipo(anticipoId, "Pago no creado");
          } catch {
            /* limpieza best-effort */
          }
        }
        throw eCrear;
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  const confirmar = async (sinBanco: boolean) => {
    if (!activeOrganization?.id || !entidad || !cobroCreado || enviando) return;
    setEnviando(true);
    setError(null);
    try {
      if (sinBanco) {
        const ex = await solicitarExcepcion({
          organizationId: activeOrganization.id,
          legalEntityId: entidad,
          collectionId: cobroCreado,
          exceptionType: "bank_missing",
          reason: "Pago identificado; movimiento bancario pendiente de importar.",
          evidence: { referencia: referencia || "(sin referencia)" },
        });
        await autorizarExcepcion(ex.id, true, "Excepción autorizada desde el flujo de pago");
      }
      const id = cobroCreado;
      await confirmarCobro(id);
      if (anticipoCreado) {
        try {
          await activarAnticipo(anticipoCreado.id);
        } catch (e) {
          setError("Pago confirmado; el anticipo quedó pendiente: " + (e as Error).message);
        }
      }
      setAnticipoCreado(null);
      let avisoPoliza = "";
      try {
        const poliza = await generarPolizaAnticipo({
          organizationId: activeOrganization.id,
          collectionId: id,
          bancoAccountId: bancoCuenta || null,
          clienteAccountId: clienteCuenta || null,
          anticipoAccountId: anticipoCuenta || null,
        });
        avisoPoliza = poliza.creada
          ? " Póliza propuesta generada; apruébala en el detalle del pago."
          : " Póliza pendiente: " + (poliza.motivo ?? "faltan cuentas contables.");
      } catch (e) {
        avisoPoliza = " Pago confirmado; la póliza no se generó: " + (e as Error).message;
      }
      setAviso("Pago confirmado. La conciliación bancaria queda pendiente." + avisoPoliza);
      setCobroCreado(null);
      await queryClient.invalidateQueries({ queryKey: ["rep-followup", activeOrganization.id] });
      await cargar(true);
      navigate(`/cobranza/ppd/${id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  if (cargando) {
    return (
      <div className="space-y-5">
        {!embedded && (
          <Link className="underline" to="/cobranza/ppd?tab=complementos">
            Complementos de pago
          </Link>
        )}
        <p className="font-body-sm text-on-surface-variant" role="status">
          Cargando pagos PPD…
        </p>
      </div>
    );
  }

  return (
    <InvoiceSummaryScope entity={entidad} ids={facturas.map((f) => f.id)}>
      <div className={embedded ? '' : 'mx-auto max-w-[1440px] p-space-md'}>
        {!embedded && (
          <>
            <header className="flex flex-col gap-space-sm border-b border-outline-variant pb-space-md md:flex-row md:items-start md:justify-between">
              <div className="max-w-2xl">
                <p className="font-label-xs uppercase tracking-[0.14em] text-on-surface-variant">
                  Cuentas por cobrar
                </p>
                <h1 className="mt-1 font-headline-sm font-semibold text-on-surface">
                  Pagos PPD y REP
                </h1>
                <p className="mt-1 font-body-sm text-on-surface-variant">
                  Aplica una transferencia a varias facturas PPD del mismo cliente. La confirmación
                  valida saldos en servidor.
                </p>
              </div>
            </header>

            <div className="mt-space-sm">
              <CobranzaTabs />
            </div>
          </>
        )}

        <nav className="mt-space-sm flex flex-wrap items-center gap-2" aria-label="Pasos del pago">
          {[
            { n: 1 as const, label: "Datos del pago" },
            { n: 2 as const, label: "Facturas" },
            { n: 3 as const, label: "Confirmar" },
          ].map((p) => (
            <button
              key={p.n}
              type="button"
              disabled={p.n > paso}
              onClick={() => p.n <= paso && setPaso(p.n)}
              aria-current={paso === p.n ? "step" : undefined}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 font-label-xs font-semibold transition-colors ${paso === p.n ? "border-primary bg-primary/10 text-primary" : paso > p.n ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-outline-variant bg-surface-container-low text-on-surface-variant"}`}
            >
              <span
                className={`grid size-5 place-items-center rounded-full text-[10px] ${paso === p.n ? "bg-primary text-white" : paso > p.n ? "bg-emerald-600 text-white" : "bg-surface-container-high text-on-surface-variant"}`}
              >
                {paso > p.n ? "✓" : p.n}
              </span>
              {p.label}
            </button>
          ))}
        </nav>

        {error && (
          <p
            role="alert"
            className="mt-space-sm rounded-lg border border-rose-700/30 bg-rose-50 px-space-sm py-space-xs font-body-sm text-rose-800"
          >
            {error}
          </p>
        )}
        {aviso && (
          <p
            role="status"
            className="mt-space-sm rounded-lg border border-emerald-700/30 bg-emerald-50 px-space-sm py-space-xs font-body-sm text-emerald-800"
          >
            {aviso}
          </p>
        )}

        {paso === 1 && (
          <section className="mt-space-md rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md shadow-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-space-xs">
              <h2 className="font-label-sm font-semibold text-on-surface">
                Paso 1 · Datos del pago
              </h2>
              <p className="font-label-xs text-on-surface-variant">Paso 1 de 3</p>
            </div>
            <div className="mt-space-sm grid gap-space-sm md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(180px,0.8fr)]">
              <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                Fecha de pago
                <input
                  type="date"
                  value={fecha}
                  onChange={(e) => setFecha(e.target.value)}
                  className={CLASE_INPUT}
                />
              </label>
              <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                Referencia SPEI
                <input
                  value={referencia}
                  onChange={(e) => setReferencia(e.target.value)}
                  placeholder="Folio u operación bancaria"
                  className={CLASE_INPUT}
                />
              </label>
            </div>
            <div className="mt-space-sm flex flex-wrap items-end gap-space-xs">
              <label className="flex w-full max-w-[220px] flex-col gap-1 font-label-xs text-on-surface-variant">
                Monto del depósito
                <input
                  value={montoDeposito}
                  onChange={(e) => setMontoDeposito(e.target.value)}
                  placeholder="0.00"
                  inputMode="decimal"
                  className={CLASE_INPUT}
                />
              </label>
            </div>
            <div className="mt-space-sm grid gap-space-sm md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
              <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                Movimiento bancario (opcional)
                <select
                  value={movimientoId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setMovimientoId(id);
                    const m = movimientos.find((x) => x.id === id);
                    if (m) {
                      setMontoDeposito(decimalDesdeCentavos(m.amountCents));
                      setFecha(m.fecha);
                      setReferencia(m.descripcion);
                    }
                  }}
                  className={CLASE_INPUT}
                >
                  <option value="">Sin movimiento vinculado (excepción si falta banco)</option>
                  {movimientos.map((m) => (
                    <option key={m.id} value={m.id}>
                      {fechaCorta(m.fecha)} · {dinero(m.amountCents)} · {m.descripcion}
                    </option>
                  ))}
                </select>
              </label>
              <div className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                <span>Diferencia contra el depósito</span>
                {!movimiento ? (
                  <p className="font-body-sm text-on-surface-variant">
                    Selecciona un movimiento para validar el depósito.
                  </p>
                ) : diferencia && diferencia.errores.length > 0 ? (
                  <p className="font-body-sm text-rose-800">{diferencia.errores[0]}</p>
                ) : diferencia && diferencia.diferenciaCents > 0 ? (
                  <label className="flex items-start gap-2 font-body-sm text-amber-800">
                    <input
                      type="checkbox"
                      checked={aceptaAnticipo}
                      onChange={(e) => setAceptaAnticipo(e.target.checked)}
                      className="mt-1"
                    />
                    <span>
                      Registrar {dinero(diferencia.diferenciaCents)} como anticipo de cliente
                      (requiere migración 0109).
                    </span>
                  </label>
                ) : (
                  <p className="font-body-sm text-emerald-800">
                    El depósito coincide con lo aplicado.
                  </p>
                )}
              </div>
            </div>
            <div className="mt-space-sm rounded-lg border border-outline-variant bg-surface-container-low p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                Póliza del pago (propuesta)
              </p>
              <p className="mt-1 font-label-xs text-on-surface-variant">
                Al confirmar se prepara la póliza con estas cuentas. El contador la aprueba en el
                detalle del pago; KONTIA no postea sola.
              </p>
              <div className="mt-2 grid gap-space-sm md:grid-cols-3">
                <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                  Cuenta de bancos
                  <select
                    value={bancoCuenta}
                    onChange={(e) => setBancoCuenta(e.target.value)}
                    className={CLASE_INPUT}
                  >
                    <option value="">Selecciona…</option>
                    {cuentasPoliza
                      .filter((c) => c.type === "asset")
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} · {c.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                  Cuenta de clientes
                  <select
                    value={clienteCuenta}
                    onChange={(e) => setClienteCuenta(e.target.value)}
                    className={CLASE_INPUT}
                  >
                    <option value="">Selecciona…</option>
                    {cuentasPoliza
                      .filter((c) => c.type === "asset")
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} · {c.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 font-label-xs text-on-surface-variant">
                  Cuenta de anticipos (pasivo)
                  <select
                    value={anticipoCuenta}
                    onChange={(e) => setAnticipoCuenta(e.target.value)}
                    className={CLASE_INPUT}
                  >
                    <option value="">Selecciona…</option>
                    {cuentasPoliza
                      .filter((c) => c.type === "liability")
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.code} · {c.name}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              {cuentasPoliza.filter((c) => c.type === "liability").length === 0 && (
                <p className="mt-1 font-label-xs text-amber-800">
                  No hay cuentas de pasivo en el catálogo: crea «Anticipos de clientes» para pólizas
                  con diferencia.
                </p>
              )}
            </div>
            <div className="mt-space-sm flex justify-end">
              <Button
                variant="primary"
                disabled={!fecha || !montoValido}
                onClick={() => setPaso(2)}
              >
                Continuar a facturas
              </Button>
            </div>
          </section>
        )}

        {paso === 3 && (
          <>
            <section className="mt-space-md rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md shadow-sm">
              <h2 className="font-label-sm font-semibold text-on-surface">
                Paso 3 · Confirma el pago
              </h2>
              <dl className="mt-space-sm grid gap-space-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Fecha</dt>
                  <dd className="font-label-sm">{fechaCorta(fecha)}</dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Cliente</dt>
                  <dd className="font-label-sm">
                    {cliente ? `${cliente.clienteRfc} · ${cliente.clienteNombre}` : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Facturas aplicadas</dt>
                  <dd className="font-label-sm">{elegidas.length}</dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Total aplicado</dt>
                  <dd className="font-label-sm tabular-nums">{dinero(total)}</dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Depósito</dt>
                  <dd className="font-label-sm tabular-nums">
                    {movimiento ? dinero(movimiento.amountCents) : "Sin movimiento (excepción)"}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Diferencia / anticipo</dt>
                  <dd className="font-label-sm tabular-nums">
                    {diferencia && diferencia.diferenciaCents > 0
                      ? dinero(diferencia.diferenciaCents)
                      : "—"}
                  </dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Referencia</dt>
                  <dd className="font-label-sm">{referencia || "Sin referencia"}</dd>
                </div>
                <div>
                  <dt className="font-label-xs text-on-surface-variant">Conciliación</dt>
                  <dd className="font-label-sm">
                    {movimiento ? "Se vincula al movimiento" : "Excepción bank_missing"}
                  </dd>
                </div>
              </dl>
              <div className="mt-space-md flex flex-wrap items-center justify-between gap-space-xs">
                <Button variant="outline" size="sm" onClick={() => setPaso(2)}>
                  Volver a facturas
                </Button>
                <Button
                  variant="primary"
                  disabled={
                    enviando ||
                    cobroCreado !== null ||
                    !validacionAsignacion.ok ||
                    (movimiento !== null && !validacionMovimiento.ok)
                  }
                  onClick={() => void crear()}
                >
                  {enviando
                    ? "Registrando…"
                    : cobroCreado
                      ? "Pago registrado"
                      : "Registrar pago"}
                </Button>
              </div>
            </section>

            {cobroCreado && (
              <section className="mt-space-md rounded-xl border border-secondary/30 bg-secondary-container/40 p-space-md">
                <div className="flex flex-wrap items-center justify-between gap-space-sm">
                  <div>
                    <div className="flex items-center gap-space-xs">
                      <Badge variant="info">Pago registrado</Badge>
                      <span className="font-label-xs text-on-surface-variant">
                        Pendiente de confirmar
                      </span>
                    </div>
                    <p className="mt-1 font-body-sm text-on-surface">
                      Revisa el resumen antes de confirmar la aplicación.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-space-xs">
                    <Button variant="primary" disabled={enviando} onClick={() => void confirmar(false)}>
                      {enviando ? "Confirmando…" : "Confirmar con banco"}
                    </Button>
                    <Button variant="outline" disabled={enviando} onClick={() => void confirmar(true)}>
                      Solicitar y autorizar excepción sin banco
                    </Button>
                  </div>
                </div>
              </section>
            )}
          </>
        )}

        {paso === 2 && (
          <>
            <section className="mt-space-md rounded-xl border border-outline-variant bg-surface-container-lowest shadow-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-space-xs border-b border-outline-variant px-space-md py-space-sm">
                <div>
                  <h2 className="font-label-sm font-semibold text-on-surface">
                    Paso 2 · Facturas PPD con saldo
                  </h2>
                  <p className="font-label-xs text-on-surface-variant">
                    Selecciona una o varias facturas del mismo cliente para distribuir el pago.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-space-xs">
                  {actualizandoEnVivo && (
                    <span className="font-label-xs text-primary" role="status">
                      Sincronizando saldos…
                    </span>
                  )}
                  <span className="font-label-xs text-on-surface-variant">
                    {facturas.length} factura(s)
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={sugerirFifo}
                    disabled={facturas.length === 0}
                  >
                    Sugerir FIFO
                  </Button>
                </div>
              </div>
              {elegidas.length > 0 && (
                <div
                  className={`flex flex-wrap items-center justify-between gap-2 border-b px-space-md py-2 font-label-xs ${
                    validacionAsignacion.ok
                      ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
                      : "border-rose-200 bg-rose-50 text-rose-900"
                  }`}
                  role={validacionAsignacion.ok ? "status" : "alert"}
                >
                  <span>
                    {validacionAsignacion.ok
                      ? `${elegidas.length} factura(s) válida(s) · Total aplicado: ${dinero(total)}${
                          montoDepositoCents !== null
                            ? ` · ${
                                total === montoDepositoCents
                                  ? "Cuadra con el depósito"
                                  : total < montoDepositoCents
                                    ? `Resta ${dinero(montoDepositoCents - total)} del depósito`
                                    : `Excede el depósito por ${dinero(total - montoDepositoCents)}`
                              }`
                            : ""
                        }`
                      : validacionAsignacion.errores[0]}
                  </span>
                  {validacionAsignacion.clientesMezclados && (
                    <span className="font-semibold">Deja facturas de un solo RFC</span>
                  )}
                </div>
              )}
              <div className="overflow-x-auto">
                <Table className="min-w-[900px]">
                  <colgroup>
                    <col style={{ width: "40px" }} />
                    <col style={{ width: "180px" }} />
                    <col />
                    <col style={{ width: "110px" }} />
                    <col style={{ width: "130px" }} />
                    <col style={{ width: "150px" }} />
                  </colgroup>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10" aria-label="Seleccionar" />
                      <TableHead className="w-[170px]">Concepto / factura</TableHead>
                      <TableHead>Cliente</TableHead>
                      <TableHead className="w-[110px]">Emisión</TableHead>
                      <TableHead className="w-[130px] text-right">Saldo</TableHead>
                      <TableHead className="w-[150px] text-right">Aplicar</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {facturas.map((f) => {
                      const elegida = f.id in seleccion;
                      const errorFactura = validacionAsignacion.erroresPorFactura[f.id];
                      const montoActual = seleccion[f.id] ?? 0;
                      const saldoRestante = f.saldoCents - montoActual;
                      return (
                        <TableRow
                          key={f.id}
                          className={
                            errorFactura
                              ? "bg-rose-50/60"
                              : elegida
                                ? "bg-secondary-container/20"
                                : undefined
                          }
                        >
                          <TableCell>
                            <input
                              type="checkbox"
                              checked={elegida}
                              onChange={() => alternar(f)}
                              aria-label={`Seleccionar factura ${f.uuid}`}
                              className="h-4 w-4 rounded border-outline text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                            />
                          </TableCell>
                          <TableCell>
                            <InvoiceIdentity
                              id={f.id}
                              uuid={f.uuid}
                              date={f.fecha}
                              showDate={false}
                            />
                            {(f.siguienteParcialidad ?? 1) > 1 && (
                              <span className="mt-0.5 inline-block font-label-xs font-medium text-primary">
                                Parcialidad #{f.siguienteParcialidad}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <span className="block font-label-xs font-semibold text-on-surface">
                              {f.clienteRfc}
                            </span>
                            <span
                              className="block truncate font-label-xs text-on-surface-variant"
                              title={f.clienteNombre}
                            >
                              {f.clienteNombre}
                            </span>
                          </TableCell>
                          <TableCell className="tabular-nums text-on-surface-variant">
                            {fechaCorta(f.fecha)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-semibold text-on-surface">
                            {dinero(f.saldoCents)}
                          </TableCell>
                          <TableCell className="text-right">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              value={elegida ? decimalDesdeCentavos(seleccion[f.id]) : ""}
                              disabled={!elegida}
                              aria-invalid={Boolean(errorFactura)}
                              aria-label={`Importe a aplicar a la factura ${f.uuid}`}
                              onChange={(e) => {
                                // Calcular antes de setState: si se lanza dentro del updater,
                                // React lo ejecuta fuera del try y la excepción desmonta la página.
                                try {
                                  const centavos = centavosDesdeDecimal(e.target.value || "0");
                                  setSeleccion((prev) => ({ ...prev, [f.id]: centavos }));
                                  setError(null);
                                } catch (err) {
                                  setError((err as Error).message);
                                }
                              }}
                              className={`h-8 w-32 rounded-lg border px-2 text-right font-body-sm tabular-nums text-on-surface focus-visible:outline-none focus-visible:ring-2 disabled:bg-surface-container-low disabled:text-on-surface-variant/60 ${
                                errorFactura
                                  ? "border-rose-400 bg-rose-50 focus-visible:ring-rose-300"
                                  : "border-outline-variant bg-surface-container-lowest focus-visible:ring-primary/40"
                              }`}
                            />
                            {elegida && (
                              <span
                                className={`mt-0.5 block text-[11px] tabular-nums ${
                                  errorFactura ? "font-medium text-rose-700" : "text-on-surface-variant"
                                }`}
                              >
                                {errorFactura ?? `Resta ${dinero(Math.max(0, saldoRestante))}`}
                              </span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                    {facturas.length === 0 && (
                      <TableRow>
                        <TableCell
                          colSpan={6}
                          className="py-space-lg text-center font-body-sm text-on-surface-variant"
                        >
                          <p>No hay facturas PPD pendientes de pago.</p>
                          <Link
                            to="/reportes/cfdi-emitidos"
                            className="mt-1 inline-block font-label-sm text-primary hover:underline"
                          >
                            Importar CFDI
                          </Link>
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </section>
            <div className="mt-space-sm flex flex-wrap items-center justify-between gap-space-xs">
              <Button variant="outline" size="sm" onClick={() => setPaso(1)}>
                Volver a datos del pago
              </Button>
              <Button
                variant="primary"
                disabled={
                  !validacionAsignacion.ok ||
                  (movimiento !== null && !validacionMovimiento.ok)
                }
                onClick={() => setPaso(3)}
              >
                Continuar a confirmar
              </Button>
            </div>
          </>
        )}

        {activeOrganization?.id && entidad && (
          <div className="mt-space-md">
            <ConfirmacionMasivaCobrosPpdPanel
              organizationId={activeOrganization.id}
              legalEntityId={entidad}
              empresaNombre={entidadInfo.nombre}
              empresaRfc={entidadInfo.rfc}
              cuentasPoliza={{
                bancoAccountId: bancoCuenta || null,
                clienteAccountId: clienteCuenta || null,
                anticipoAccountId: anticipoCuenta || null,
              }}
              refreshTrigger={refreshMasivo}
              onConfirmed={cargar}
            />
          </div>
        )}

        <section className="mt-space-md rounded-xl border border-outline-variant bg-surface-container-lowest shadow-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-space-xs border-b border-outline-variant px-space-md py-space-sm">
            <h2 className="font-label-sm font-semibold text-on-surface">Pagos recientes</h2>
            <span className="font-label-xs text-on-surface-variant">Últimos 20</span>
          </div>
          <ul className="divide-y divide-outline-variant/60">
            {cobros.map((c) => {
              return (
                <li
                  key={c.id}
                  className="grid gap-space-xs px-space-md py-space-sm transition-colors hover:bg-surface-container-low md:grid-cols-[minmax(0,1fr)_auto] md:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-space-xs">
                      <Link
                        className="font-label-sm font-semibold text-primary hover:underline"
                        to={`/cobranza/ppd/${c.id}`}
                      >
                        {c.collectionNumber}
                      </Link>
                      <span className="font-label-xs text-on-surface-variant">
                        {fechaCorta(c.collectionDate)}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-body-sm text-on-surface-variant">
                      {c.customerRfc} · {c.customerName}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-space-xs md:justify-end">
                    <EstadoBadge estado={c.applicationStatus} />
                    <EstadoBadge estado={c.fiscalStatus} prefijo="Fiscal" />
                    <EstadoBadge estado={c.conciliationStatus} prefijo="Conciliación" />
                    <span className="ml-1 min-w-[110px] text-right font-label-sm font-semibold tabular-nums text-on-surface">
                      {dinero(c.amountCents)}
                    </span>
                  </div>
                </li>
              );
            })}
            {cobros.length === 0 && (
              <li className="px-space-md py-space-lg text-center font-body-sm text-on-surface-variant">
                Sin pagos registrados.
              </li>
            )}
          </ul>
        </section>
      </div>
    </InvoiceSummaryScope>
  );
}
