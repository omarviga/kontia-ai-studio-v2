/**
 * KONTIA — Panel de Cobranza SPEI y Ciclo Automatizado de Suscripciones
 * ---------------------------------------------------------------------------
 * Permite operar cobranza recurrente B2B sin pasarela de pagos:
 *   1. Configurar datos bancarios propios de cobro (CLABE, banco, beneficiario).
 *   2. Ejecutar el ciclo mensual (generar mes actual, anticipar mes siguiente,
 *      refrescar vencimientos, exportar CSV para facturación CFDI).
 *   3. Pegar o subir abonos bancarios (CSV/TSV/pipe) para empatarlos contra
 *      mensualidades abiertas y registrar los pagos SPEI en lote.
 *   4. Atender la cola de cobranza (por vencer, gracia, mora, pausa sugerida)
 *      con ficha SPEI lista para copiar, WhatsApp o correo.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  Landmark,
  Mail,
  MessageCircle,
  PauseCircle,
  RefreshCw,
  Upload,
} from "lucide-react";
import {
  SPEI_TRANSFER_PROVIDER,
  borrarDatosBancariosCobroRemoto,
  cargarDatosBancariosCobro,
  esClabeMexicanaValida,
  guardarDatosBancariosCobroRemoto,
  listBillingProviders,
  obtenerDatosBancariosCobroRemoto,
  type DatosBancariosCobro,
} from "@/kontia/services/billingProvider";
import {
  evaluarColaCobranza,
  exportarCargosCsv,
  mesSiguienteIso,
  parsearAbonosCobranza,
  proponerConciliacionesSpei,
  type PropuestaMatchSpei,
} from "@/kontia/services/cobranzaSpeiService";
import {
  actualizarSuscripcion,
  crearPago,
  fecha,
  generarCargos,
  generarCargosPeriodo,
  hoyIso,
  money,
  refrescarEstados,
  sincronizarSuscripcionOrganizacion,
  type Cargo,
  type Cliente,
  type Suscripcion,
} from "@/kontia/services/panelVentasService";

const input =
  "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm outline-none focus:border-secondary";
const btnPrimary =
  "inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-on-primary disabled:opacity-40";
const btnSecondary =
  "inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-xs font-medium hover:bg-surface-container-low disabled:opacity-40";
const card = "rounded-xl border border-outline-variant bg-surface-container-lowest p-4";

const ETAPA_BADGE: Record<string, string> = {
  por_vencer: "bg-sky-100 text-sky-800",
  periodo_gracia: "bg-amber-100 text-amber-800",
  mora_aviso: "bg-orange-100 text-orange-800",
  suspension: "bg-red-100 text-red-800",
};

const CONFIANZA_BADGE: Record<PropuestaMatchSpei["confianza"], string> = {
  alta: "bg-emerald-100 text-emerald-800",
  media: "bg-amber-100 text-amber-800",
  baja: "bg-orange-100 text-orange-800",
  sin_match: "bg-slate-100 text-slate-600",
};

export interface CobranzaSpeiPanelProps {
  cargos: Cargo[];
  clientes: Cliente[];
  suscripciones: Suscripcion[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  onOpenCobro: (cargo: Cargo) => void;
}

export function CobranzaSpeiPanel({
  cargos,
  clientes,
  suscripciones,
  onRefresh,
  onNotify,
  onError,
  onOpenCobro,
}: CobranzaSpeiPanelProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [datosBanco, setDatosBanco] = useState<DatosBancariosCobro | null>(() =>
    cargarDatosBancariosCobro(),
  );
  const [origenBanco, setOrigenBanco] = useState<"supabase" | "local" | "default">(() =>
    cargarDatosBancariosCobro() ? "local" : "default",
  );
  const [editBanco, setEditBanco] = useState(false);
  const [bancoForm, setBancoForm] = useState<DatosBancariosCobro>(() => ({
    beneficiario: datosBanco?.beneficiario ?? "",
    banco: datosBanco?.banco ?? "",
    clabe: datosBanco?.clabe ?? "",
    correoComprobantes: datosBanco?.correoComprobantes ?? "",
  }));

  useEffect(() => {
    let activo = true;
    void obtenerDatosBancariosCobroRemoto().then((res) => {
      if (!activo) return;
      if (res.datos) {
        setDatosBanco(res.datos);
      }
      setOrigenBanco(res.origen);
    });
    return () => {
      activo = false;
    };
  }, []);

  const [extractoTexto, setExtractoTexto] = useState("");
  const [propuestas, setPropuestas] = useState<PropuestaMatchSpei[]>([]);
  const [erroresParseo, setErroresParseo] = useState<string[]>([]);
  const [ocupado, setOcupado] = useState(false);
  const [filtroEtapa, setFiltroEtapa] = useState<
    "todas" | "por_vencer" | "periodo_gracia" | "mora_aviso" | "suspension"
  >("todas");

  const providers = useMemo(() => listBillingProviders(), []);
  const cola = useMemo(
    () => evaluarColaCobranza({ cargos, clientes, suscripciones }),
    [cargos, clientes, suscripciones],
  );
  const colaFiltrada = useMemo(
    () => (filtroEtapa === "todas" ? cola : cola.filter((i) => i.etapa === filtroEtapa)),
    [cola, filtroEtapa],
  );

  const cargosAbiertos = useMemo(
    () => cargos.filter((c) => c.status !== "paid" && c.status !== "cancelled"),
    [cargos],
  );

  const guardarBanco = async () => {
    const clabeLimpia = bancoForm.clabe.replace(/\s+/g, "");
    if (clabeLimpia && !esClabeMexicanaValida(clabeLimpia)) {
      onError("La CLABE de cobro debe tener exactamente 18 dígitos numéricos.");
      return;
    }
    const limpio: DatosBancariosCobro = {
      beneficiario: bancoForm.beneficiario.trim(),
      banco: bancoForm.banco.trim(),
      clabe: clabeLimpia,
      ...(bancoForm.correoComprobantes?.trim()
        ? { correoComprobantes: bancoForm.correoComprobantes.trim() }
        : {}),
    };
    const { persistidoEnBd } = await guardarDatosBancariosCobroRemoto(limpio);
    setDatosBanco(limpio);
    setOrigenBanco(persistidoEnBd ? "supabase" : "local");
    setEditBanco(false);
    onNotify(
      persistidoEnBd
        ? "Datos bancarios SPEI guardados en base de datos."
        : "Datos bancarios guardados en este navegador (respaldo local).",
    );
  };

  const borrarBanco = async () => {
    await borrarDatosBancariosCobroRemoto();
    setDatosBanco(null);
    setOrigenBanco("default");
    setBancoForm({ beneficiario: "", banco: "", clabe: "", correoComprobantes: "" });
    setEditBanco(false);
    onNotify("Datos bancarios eliminados.");
  };

  const ejecutarAccionCiclo = async (fn: () => Promise<string>) => {
    setOcupado(true);
    try {
      const msg = await fn();
      await onRefresh();
      onNotify(msg);
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo ejecutar la acción de cobranza.");
    } finally {
      setOcupado(false);
    }
  };

  const analizarExtracto = (texto: string) => {
    const { abonos, errores } = parsearAbonosCobranza(texto);
    setErroresParseo(errores);
    if (abonos.length === 0) {
      setPropuestas([]);
      if (errores.length === 0) {
        onError("No se detectaron depósitos válidos en el texto o archivo.");
      }
      return;
    }
    const matches = proponerConciliacionesSpei({ abonos, cargos, clientes });
    setPropuestas(matches);
  };

  const cargarArchivo = async (file: File) => {
    const texto = await file.text();
    setExtractoTexto(texto);
    analizarExtracto(texto);
  };

  const cambiarCargoPropuesta = (index: number, chargeId: string) => {
    setPropuestas((prev) =>
      prev.map((p, i) => {
        if (i !== index) return p;
        const cargo = cargosAbiertos.find((c) => c.id === chargeId) ?? null;
        const cliente = cargo ? (clientes.find((c) => c.id === cargo.clientId) ?? null) : null;
        return {
          ...p,
          chargeId: cargo ? cargo.id : null,
          cargo,
          cliente,
          confianza: cargo ? "media" : "sin_match",
          motivo: cargo ? "Asignado manualmente." : "Sin asignar.",
          seleccionado: Boolean(cargo),
        };
      }),
    );
  };

  const toggleSeleccion = (index: number) => {
    setPropuestas((prev) =>
      prev.map((p, i) => (i === index ? { ...p, seleccionado: !p.seleccionado } : p)),
    );
  };

  const aplicarConciliaciones = async () => {
    const seleccionadas = propuestas.filter((p) => p.seleccionado && p.chargeId);
    if (seleccionadas.length === 0) {
      onError("Selecciona al menos una transferencia emparejada para registrar el pago.");
      return;
    }
    setOcupado(true);
    try {
      let aplicados = 0;
      let totalCents = 0;
      for (const p of seleccionadas) {
        const cargoActual = cargos.find((c) => c.id === p.chargeId);
        if (!cargoActual) continue;
        const saldo = Math.max(0, cargoActual.totalCents - cargoActual.paidCents);
        const montoAplicar = Math.min(p.abono.montoCents, saldo);
        if (montoAplicar <= 0) continue;
        const refPago = p.abono.referencia || p.referenciaEsperada || "";
        await crearPago({
          chargeId: p.chargeId!,
          amountCents: montoAplicar,
          paymentDate: p.abono.fecha,
          method: "transfer",
          ...(refPago ? { reference: refPago } : {}),
          notes: p.abono.descripcion ? `SPEI conciliado: ${p.abono.descripcion}` : "SPEI conciliado",
        });
        aplicados += 1;
        totalCents += montoAplicar;
      }
      await onRefresh();
      setPropuestas([]);
      setExtractoTexto("");
      if (fileRef.current) fileRef.current.value = "";
      onNotify(`Se registraron ${aplicados} pago(s) por transferencia (${money(totalCents)}).`);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Error al aplicar pagos conciliados.");
    } finally {
      setOcupado(false);
    }
  };

  const copiarFicha = async (
    cargo: Cargo,
    cliente: Cliente | null,
    saldoCents: number,
    etapa: "ficha" | "por_vencer" | "periodo_gracia" | "mora_aviso" | "suspension",
  ) => {
    const instr = SPEI_TRANSFER_PROVIDER.createPaymentInstruction({
      cargo,
      cliente,
      saldoCents,
      datosBanco,
      etapa,
    });
    try {
      await navigator.clipboard.writeText(instr.mensaje);
      onNotify(`Ficha SPEI copiada (${instr.referencia}).`);
    } catch {
      onError("No se pudo copiar al portapapeles; revisa permisos del navegador.");
    }
  };

  const descargarCsv = () => {
    const csv = exportarCargosCsv(cargos, clientes);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `cargos-kontia-${hoyIso().slice(0, 7)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify("CSV de mensualidades descargado para facturación/conciliación.");
  };

  const pausarSuscripcion = async (sub: Suscripcion, nombre: string) => {
    await ejecutarAccionCiclo(async () => {
      await actualizarSuscripcion(sub.id, { status: "paused" });
      await sincronizarSuscripcionOrganizacion({
        clientId: sub.clientId,
        subscriptionStatus: "suspended",
      });
      return `Suscripción de ${nombre} pausada por falta de pago.`;
    });
  };

  const resumenSeleccion = propuestas.filter((p) => p.seleccionado && p.chargeId);
  const montoSeleccion = resumenSeleccion.reduce((a, p) => {
    const saldo = p.cargo ? Math.max(0, p.cargo.totalCents - p.cargo.paidCents) : p.abono.montoCents;
    return a + Math.min(p.abono.montoCents, saldo);
  }, 0);

  return (
    <section className="space-y-4">
      {/* Canal activo + arquitectura preparada para pasarela */}
      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <div className={card}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <Landmark size={18} className="text-secondary mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="font-semibold">Canal de cobro activo: Transferencia SPEI</h2>
                <p className="text-xs text-on-surface-variant">
                  {providers[0]?.descripcion} Arquitectura lista para conectar una pasarela externa
                  en el futuro sin cambiar tus mensualidades ni tu historial.
                </p>
              </div>
            </div>
            <button
              type="button"
              className={btnSecondary}
              onClick={() => {
                setBancoForm({
                  beneficiario: datosBanco?.beneficiario ?? "",
                  banco: datosBanco?.banco ?? "",
                  clabe: datosBanco?.clabe ?? "",
                  correoComprobantes: datosBanco?.correoComprobantes ?? "",
                });
                setEditBanco((v) => !v);
              }}
            >
              {editBanco ? "Cerrar" : datosBanco ? "Editar CLABE" : "Configurar CLABE"}
            </button>
          </div>

          {!editBanco && datosBanco && (
            <div className="mt-3 space-y-1.5">
              <div className="rounded-lg bg-surface-container-low p-3 text-xs grid gap-1 md:grid-cols-2">
                <span>
                  <strong>Beneficiario:</strong> {datosBanco.beneficiario || "—"}
                </span>
                <span>
                  <strong>Banco:</strong> {datosBanco.banco || "—"}
                </span>
                <span className="font-mono">
                  <strong>CLABE:</strong> {datosBanco.clabe || "—"}
                </span>
                <span>
                  <strong>Comprobantes:</strong> {datosBanco.correoComprobantes || "—"}
                </span>
              </div>
              <p className="text-[11px] text-on-surface-variant">
                {origenBanco === "supabase"
                  ? "Sincronizado en base de datos (admin_billing_settings)."
                  : "Guardado en respaldo local del navegador."}
              </p>
            </div>
          )}

          {!editBanco && !datosBanco && (
            <p className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
              Aún no configuras tu cuenta bancaria de cobro. Agrégala para que las fichas SPEI y
              recordatorios por WhatsApp/correo incluyan tu CLABE automáticamente.
            </p>
          )}

          {editBanco && (
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <input
                className={input}
                placeholder="Beneficiario / Razón social"
                value={bancoForm.beneficiario}
                onChange={(e) => setBancoForm((f) => ({ ...f, beneficiario: e.target.value }))}
              />
              <input
                className={input}
                placeholder="Banco (ej. BBVA, Banorte, Santander)"
                value={bancoForm.banco}
                onChange={(e) => setBancoForm((f) => ({ ...f, banco: e.target.value }))}
              />
              <input
                className={input}
                placeholder="CLABE interbancaria (18 dígitos)"
                value={bancoForm.clabe}
                onChange={(e) => setBancoForm((f) => ({ ...f, clabe: e.target.value }))}
              />
              <input
                className={input}
                placeholder="Correo para comprobantes (opcional)"
                value={bancoForm.correoComprobantes ?? ""}
                onChange={(e) =>
                  setBancoForm((f) => ({ ...f, correoComprobantes: e.target.value }))
                }
              />
              <div className="flex flex-wrap gap-2 md:col-span-2">
                <button type="button" className={btnPrimary} onClick={() => void guardarBanco()}>
                  Guardar datos de cobro
                </button>
                {datosBanco && (
                  <button type="button" className={btnSecondary} onClick={() => void borrarBanco()}>
                    Limpiar
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Acciones de ciclo automatizado */}
        <div className={card + " space-y-3"}>
          <h2 className="font-semibold">Ciclo automático de mensualidades</h2>
          <p className="text-xs text-on-surface-variant">
            Genera cargos sin duplicados para tus suscripciones activas, actualiza vencimientos o
            exporta el listado para facturar CFDI.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btnPrimary}
              disabled={ocupado}
              onClick={() =>
                void ejecutarAccionCiclo(async () => {
                  const n = await generarCargos();
                  return n === 0
                    ? "Al corriente: no hubo mensualidades nuevas por generar este mes."
                    : `Se generaron ${n} mensualidad(es) del mes actual.`;
                })
              }
            >
              <RefreshCw size={13} className={ocupado ? "animate-spin" : ""} />
              Generar mes actual
            </button>
            <button
              type="button"
              className={btnSecondary}
              disabled={ocupado}
              onClick={() =>
                void ejecutarAccionCiclo(async () => {
                  const sig = mesSiguienteIso();
                  const n = await generarCargosPeriodo(sig);
                  return n === 0
                    ? `No hubo mensualidades nuevas para ${sig.slice(0, 7)}.`
                    : `Se anticiparon ${n} mensualidad(es) de ${sig.slice(0, 7)}.`;
                })
              }
            >
              Anticipar mes siguiente
            </button>
            <button
              type="button"
              className={btnSecondary}
              disabled={ocupado}
              onClick={() =>
                void ejecutarAccionCiclo(async () => {
                  const n = await refrescarEstados();
                  return `Estados actualizados (${n} mensualidad(es) revisadas).`;
                })
              }
            >
              Refrescar estados
            </button>
            <button
              type="button"
              className={btnSecondary}
              disabled={cargos.length === 0}
              onClick={descargarCsv}
            >
              <Download size={13} />
              Exportar CSV (CFDI)
            </button>
          </div>
        </div>
      </div>

      {/* Conciliación rápida de transferencias SPEI */}
      <div className={card + " space-y-3"}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-semibold">Conciliar transferencias SPEI en lote</h2>
            <p className="text-xs text-on-surface-variant">
              Sube un CSV/TSV de depósitos de tu banco o pega líneas con formato{" "}
              <code>fecha, monto, concepto</code>. El sistema detecta la referencia{" "}
              <code>KNT-YYYYMM-XXXXXX</code>, el RFC o el nombre del despacho y prepara los pagos.
            </p>
          </div>
          <label className={btnSecondary + " cursor-pointer"}>
            <Upload size={13} />
            Subir CSV/TSV
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.tsv,.txt,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void cargarArchivo(f);
              }}
            />
          </label>
        </div>

        <textarea
          rows={3}
          className={input + " font-mono text-xs"}
          placeholder={
            "Ejemplo:\n2026-12-15, 990.00, SPEI KNT-202612-A1B2C3 DESPACHO PEREZ\n2026-12-16, 1690.00, TRANSF RECIBIDA RFC ABC010101AA1"
          }
          value={extractoTexto}
          onChange={(e) => setExtractoTexto(e.target.value)}
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={btnSecondary}
            disabled={!extractoTexto.trim() || ocupado}
            onClick={() => analizarExtracto(extractoTexto)}
          >
            Analizar depósitos
          </button>
          {propuestas.length > 0 && (
            <button
              type="button"
              className={btnPrimary}
              disabled={resumenSeleccion.length === 0 || ocupado}
              onClick={() => void aplicarConciliaciones()}
            >
              <CheckCircle2 size={13} />
              Registrar {resumenSeleccion.length} pago(s) ({money(montoSeleccion)})
            </button>
          )}
        </div>

        {erroresParseo.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900 space-y-0.5">
            {erroresParseo.slice(0, 5).map((err, i) => (
              <p key={i}>{err}</p>
            ))}
          </div>
        )}

        {propuestas.length > 0 && (
          <div className="overflow-x-auto rounded-lg border border-outline-variant">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-container-high uppercase text-on-surface-variant">
                <tr>
                  <th className="p-2">Usar</th>
                  <th className="p-2">Fecha</th>
                  <th className="p-2 text-right">Importe</th>
                  <th className="p-2">Depósito bancario</th>
                  <th className="p-2">Mensualidad asignada</th>
                  <th className="p-2">Confianza</th>
                </tr>
              </thead>
              <tbody>
                {propuestas.map((p, idx) => (
                  <tr key={p.abono.id} className="border-t border-outline-variant/60">
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={p.seleccionado}
                        disabled={!p.chargeId}
                        onChange={() => toggleSeleccion(idx)}
                      />
                    </td>
                    <td className="p-2 tabular-nums whitespace-nowrap">{fecha(p.abono.fecha)}</td>
                    <td className="p-2 text-right font-semibold tabular-nums">
                      {money(p.abono.montoCents)}
                    </td>
                    <td className="p-2 max-w-[260px]">
                      <p className="truncate font-medium">{p.abono.descripcion || "Sin concepto"}</p>
                      {p.abono.referencia && (
                        <p className="font-mono text-[11px] text-on-surface-variant">
                          Ref: {p.abono.referencia}
                        </p>
                      )}
                    </td>
                    <td className="p-2">
                      <select
                        className="w-full rounded border border-outline-variant bg-surface-container-lowest px-2 py-1 text-xs"
                        value={p.chargeId ?? ""}
                        onChange={(e) => cambiarCargoPropuesta(idx, e.target.value)}
                      >
                        <option value="">— Sin asignar —</option>
                        {cargosAbiertos.map((c) => {
                          const cli = clientes.find((x) => x.id === c.clientId);
                          const saldo = Math.max(0, c.totalCents - c.paidCents);
                          return (
                            <option key={c.id} value={c.id}>
                              {cli?.displayName ?? "Despacho"} · {c.period.slice(0, 7)} ·{" "}
                              {money(saldo)}
                            </option>
                          );
                        })}
                      </select>
                      <p className="mt-0.5 text-[11px] text-on-surface-variant">{p.motivo}</p>
                    </td>
                    <td className="p-2">
                      <span
                        className={
                          "inline-block rounded-full px-2 py-0.5 font-semibold " +
                          CONFIANZA_BADGE[p.confianza]
                        }
                      >
                        {p.confianza === "sin_match" ? "Sin match" : p.confianza}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Cola de seguimiento, recordatorios y pausas por mora */}
      <div className={card + " space-y-3"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">Cola de cobranza y recordatorios</h2>
            <p className="text-xs text-on-surface-variant">
              Mensualidades próximas a vencer (7 días) o con atraso. Envía la ficha SPEI en un clic
              o pausa suscripciones con más de 15 días de mora.
            </p>
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ["todas", "Todas"],
                ["por_vencer", "Por vencer"],
                ["periodo_gracia", "Gracia (1–5 d.)"],
                ["mora_aviso", "Mora (6–14 d.)"],
                ["suspension", "Pausa (15+ d.)"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFiltroEtapa(id)}
                className={
                  filtroEtapa === id
                    ? "rounded-full bg-primary px-3 py-1 text-xs font-semibold text-on-primary"
                    : "rounded-full border border-outline-variant px-3 py-1 text-xs"
                }
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-outline-variant/60">
          {colaFiltrada.map((item) => {
            const instr = SPEI_TRANSFER_PROVIDER.createPaymentInstruction({
              cargo: item.cargo,
              cliente: item.cliente,
              saldoCents: item.saldoCents,
              datosBanco,
              etapa: item.etapa,
            });
            return (
              <div
                key={item.cargo.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">
                      {item.cliente?.displayName ?? "Despacho"}
                    </span>
                    <span
                      className={
                        "rounded-full px-2 py-0.5 text-[11px] font-semibold " +
                        (ETAPA_BADGE[item.etapa] ?? "bg-slate-100 text-slate-700")
                      }
                    >
                      {item.etiqueta}
                    </span>
                    {item.calificaSuspensionContrato && (
                      <span className="rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                        Cláusula 12 · Suspensión aplicable
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-on-surface-variant">
                      {item.referencia}
                    </span>
                  </div>
                  <p className="text-xs text-on-surface-variant mt-0.5">
                    {item.cargo.concept} · vence {fecha(item.cargo.dueDate)} · saldo{" "}
                    <strong className="text-on-surface">{money(item.saldoCents)}</strong>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() =>
                      void copiarFicha(item.cargo, item.cliente, item.saldoCents, item.etapa)
                    }
                    title="Copiar mensaje con referencia SPEI"
                  >
                    <Copy size={12} />
                    Copiar ficha
                  </button>
                  {instr.whatsappUrl && (
                    <a
                      href={instr.whatsappUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={btnSecondary}
                    >
                      <MessageCircle size={12} />
                      WhatsApp
                    </a>
                  )}
                  {instr.mailtoUrl && (
                    <a href={instr.mailtoUrl} className={btnSecondary}>
                      <Mail size={12} />
                      Correo
                    </a>
                  )}
                  <button
                    type="button"
                    className={btnPrimary}
                    onClick={() => onOpenCobro(item.cargo)}
                  >
                    Cobrar
                  </button>
                  {item.etapa === "suspension" &&
                    item.suscripcion &&
                    item.suscripcion.status === "active" && (
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                        disabled={ocupado}
                        onClick={() =>
                          void pausarSuscripcion(
                            item.suscripcion!,
                            item.cliente?.displayName ?? "Despacho",
                          )
                        }
                      >
                        <PauseCircle size={12} />
                        Pausar
                      </button>
                    )}
                </div>
              </div>
            );
          })}
          {colaFiltrada.length === 0 && (
            <p className="py-5 text-center text-sm text-on-surface-variant">
              Sin mensualidades por vencer o vencidas en este filtro.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
