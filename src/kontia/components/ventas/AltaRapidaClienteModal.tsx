/**
 * KONTIA — Modal de Alta Rápida de Cliente en Despachos y Ventas
 * ---------------------------------------------------------------------------
 * Permite dar de alta a un nuevo cliente/despacho en la base de datos en un
 * solo paso: guarda `admin_clients`, activa su suscripción en
 * `admin_subscriptions` (opcional) y genera el primer cobro SPEI con su
 * referencia única lista para compartir por WhatsApp, correo o portapapeles.
 */
import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Mail,
  MessageCircle,
  UserPlus,
  X,
} from "lucide-react";
import { PLANS } from "@/kontia/lib/plans";
import {
  SPEI_TRANSFER_PROVIDER,
  cargarDatosBancariosCobro,
  obtenerDatosBancariosCobroRemoto,
  type DatosBancariosCobro,
} from "@/kontia/services/billingProvider";
import {
  altaCompletaCliente,
  calcularDescuento,
  cargarCatalogoOficial,
  hoyIso,
  money,
  type AltaCompletaClienteResultado,
  type Cliente,
  type Plan,
  type TipoDescuento,
} from "@/kontia/services/panelVentasService";

const inputCls =
  "w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm outline-none focus:border-secondary";
const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-40";
const btnSecondary =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-outline-variant px-3 py-2 text-sm font-medium hover:bg-surface-container-low disabled:opacity-40";

const REGEX_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

export interface AltaRapidaClienteModalProps {
  open: boolean;
  onClose: () => void;
  planes: Plan[];
  clientesExistentes: Cliente[];
  onSaved: () => Promise<void>;
  onNotify: (msg: string) => void;
  onGoToCobranza?: () => void;
}

export function AltaRapidaClienteModal({
  open,
  onClose,
  planes,
  clientesExistentes,
  onSaved,
  onNotify,
  onGoToCobranza,
}: AltaRapidaClienteModalProps) {
  const planesActivos = useMemo(() => planes.filter((p) => p.active), [planes]);

  const [displayName, setDisplayName] = useState("");
  const [legalName, setLegalName] = useState("");
  const [rfc, setRfc] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");

  const [activarSuscripcion, setActivarSuscripcion] = useState(true);
  const [planId, setPlanId] = useState<string>("");
  const [price, setPrice] = useState<string>("");
  const [billingDay, setBillingDay] = useState<string>(() => String(new Date().getDate()));
  const [startDate, setStartDate] = useState<string>(() => hoyIso());
  const [discountType, setDiscountType] = useState<TipoDescuento>("none");
  const [discountValue, setDiscountValue] = useState<string>("");
  const [generarPrimerCargo, setGenerarPrimerCargo] = useState(true);

  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<AltaCompletaClienteResultado | null>(null);
  const [datosBanco, setDatosBanco] = useState<DatosBancariosCobro | null>(() =>
    cargarDatosBancariosCobro(),
  );

  useEffect(() => {
    if (!open) return;
    let activo = true;
    void obtenerDatosBancariosCobroRemoto().then((res) => {
      if (activo && res.datos) setDatosBanco(res.datos);
    });
    return () => {
      activo = false;
    };
  }, [open]);

  const planSeleccionado = useMemo(
    () => planesActivos.find((p) => p.id === planId) ?? null,
    [planesActivos, planId],
  );

  const rfcLimpio = rfc.trim().toUpperCase();
  const rfcInvalido = rfcLimpio.length > 0 && !REGEX_RFC.test(rfcLimpio);

  const posibleDuplicado = useMemo(() => {
    const nombreNorm = displayName.trim().toLowerCase();
    return (
      clientesExistentes.find((c) => {
        if (rfcLimpio && c.rfc && c.rfc.trim().toUpperCase() === rfcLimpio) return true;
        if (nombreNorm && c.displayName.trim().toLowerCase() === nombreNorm) return true;
        return false;
      }) ?? null
    );
  }, [clientesExistentes, displayName, rfcLimpio]);

  const subtotalCents = Math.round((Number(price) || 0) * 100);
  const descuentoInfo = useMemo(() => {
    const rawVal =
      discountType === "fixed"
        ? Math.round((Number(discountValue) || 0) * 100)
        : Number(discountValue) || 0;
    return calcularDescuento(subtotalCents, discountType, rawVal);
  }, [subtotalCents, discountType, discountValue]);

  if (!open) return null;

  const limpiarFormulario = () => {
    setDisplayName("");
    setLegalName("");
    setRfc("");
    setEmail("");
    setPhone("");
    setNotes("");
    setPlanId("");
    setPrice("");
    setBillingDay(String(new Date().getDate()));
    setStartDate(hoyIso());
    setDiscountType("none");
    setDiscountValue("");
    setGenerarPrimerCargo(true);
    setError(null);
    setResultado(null);
  };

  const cerrar = () => {
    setError(null);
    setResultado(null);
    onClose();
  };

  const elegirPlan = (id: string) => {
    setPlanId(id);
    const p = planesActivos.find((x) => x.id === id);
    if (p) {
      setPrice(String(p.monthlyPriceCents / 100));
    }
  };

  const cargarPlanesOficiales = async () => {
    setGuardando(true);
    setError(null);
    try {
      await cargarCatalogoOficial(planes, PLANS);
      await onSaved();
      onNotify("Catálogo oficial de planes cargado.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar los planes.");
    } finally {
      setGuardando(false);
    }
  };

  const guardar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      setError("Escribe el nombre del cliente o despacho.");
      return;
    }
    if (rfcInvalido) {
      setError("El RFC no tiene un formato válido (12 o 13 caracteres).");
      return;
    }
    if (activarSuscripcion && planId && (!Number.isFinite(subtotalCents) || subtotalCents < 0)) {
      setError("Ingresa un precio mensual válido.");
      return;
    }

    setGuardando(true);
    setError(null);
    try {
      const rawDiscount =
        discountType === "fixed"
          ? Math.round((Number(discountValue) || 0) * 100)
          : Number(discountValue) || 0;

      const res = await altaCompletaCliente({
        displayName: displayName.trim(),
        ...(legalName.trim() ? { legalName: legalName.trim() } : {}),
        ...(rfcLimpio ? { rfc: rfcLimpio } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(activarSuscripcion && planId
          ? {
              planId,
              monthlyPriceCents: subtotalCents,
              billingDay: Number(billingDay) || 1,
              startDate,
              discountType,
              discountValue: rawDiscount,
              generarPrimerCargo,
            }
          : {}),
      });

      await onSaved();
      setResultado(res);
      onNotify(
        res.suscripcion
          ? `Cliente «${res.cliente.displayName}» dado de alta con suscripción activa.`
          : `Cliente «${res.cliente.displayName}» guardado en la base de datos.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el cliente.");
    } finally {
      setGuardando(false);
    }
  };

  const instruccionPrimerCargo = resultado?.primerCargo
    ? SPEI_TRANSFER_PROVIDER.createPaymentInstruction({
        cargo: resultado.primerCargo,
        cliente: resultado.cliente,
        saldoCents: Math.max(
          0,
          resultado.primerCargo.totalCents - resultado.primerCargo.paidCents,
        ),
        datosBanco,
        etapa: "ficha",
      })
    : null;

  const copiarFicha = async () => {
    if (!instruccionPrimerCargo) return;
    try {
      await navigator.clipboard.writeText(instruccionPrimerCargo.mensaje);
      onNotify(`Ficha SPEI copiada (${instruccionPrimerCargo.referencia}).`);
    } catch {
      setError("No se pudo copiar al portapapeles.");
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="alta-rapida-titulo"
      className="fixed inset-0 z-[130] flex items-center justify-center bg-black/45 p-4 lg:pl-[264px]"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-surface-container-lowest p-5 shadow-2xl border border-outline-variant">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <UserPlus size={20} className="text-secondary shrink-0" aria-hidden="true" />
            <div>
              <h2 id="alta-rapida-titulo" className="text-lg font-bold">
                Alta rápida de cliente
              </h2>
              <p className="text-xs text-on-surface-variant">
                Guarda el despacho en la base de datos, activa su plan y genera su primera
                referencia SPEI en un solo paso.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={cerrar}
            aria-label="Cerrar"
            className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-low"
          >
            <X size={18} />
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800"
          >
            {error}
          </p>
        )}

        {resultado ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 space-y-1">
              <div className="flex items-center gap-2 text-emerald-900 font-semibold text-sm">
                <CheckCircle2 size={18} />
                Cliente guardado en la base de datos
              </div>
              <p className="text-sm text-emerald-950 font-medium">
                {resultado.cliente.displayName}
                {resultado.cliente.rfc ? ` · ${resultado.cliente.rfc}` : ""}
              </p>
              {resultado.suscripcion ? (
                <p className="text-xs text-emerald-900">
                  Suscripción activa: {planSeleccionado?.name ?? "Plan"} · día{" "}
                  {resultado.suscripcion.billingDay} ·{" "}
                  {money(resultado.primerCargo?.totalCents ?? resultado.suscripcion.monthlyPriceCents)}
                  /mes.
                </p>
              ) : (
                <p className="text-xs text-emerald-900">
                  Registrado sin suscripción recurrente (puedes activarla después).
                </p>
              )}
            </div>

            {resultado.primerCargo && instruccionPrimerCargo && (
              <div className="rounded-xl border border-outline-variant bg-surface-container-low p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs uppercase tracking-wide text-on-surface-variant font-semibold">
                      Primera mensualidad lista para cobro SPEI
                    </p>
                    <p className="font-mono text-sm font-bold">
                      {instruccionPrimerCargo.referencia}
                    </p>
                  </div>
                  <p className="text-lg font-bold tabular-nums">
                    {money(resultado.primerCargo.totalCents)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnPrimary} onClick={() => void copiarFicha()}>
                    <Copy size={14} />
                    Copiar ficha SPEI
                  </button>
                  {instruccionPrimerCargo.whatsappUrl && (
                    <a
                      href={instruccionPrimerCargo.whatsappUrl}
                      target="_blank"
                      rel="noreferrer"
                      className={btnSecondary}
                    >
                      <MessageCircle size={14} />
                      Enviar por WhatsApp
                    </a>
                  )}
                  {instruccionPrimerCargo.mailtoUrl && (
                    <a href={instruccionPrimerCargo.mailtoUrl} className={btnSecondary}>
                      <Mail size={14} />
                      Enviar por correo
                    </a>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-outline-variant">
              <button type="button" className={btnSecondary} onClick={limpiarFormulario}>
                Dar de alta otro cliente
              </button>
              {onGoToCobranza && (
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => {
                    onGoToCobranza();
                    cerrar();
                  }}
                >
                  Ir a Cobranza SPEI
                </button>
              )}
              <button type="button" className={btnPrimary} onClick={cerrar}>
                Listo
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void guardar(e)} className="mt-4 space-y-4">
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-on-surface-variant">
                1. Datos del cliente / despacho
              </p>
              <div className="grid gap-2 md:grid-cols-2">
                <input
                  className={inputCls + " md:col-span-2"}
                  placeholder="Nombre del cliente o despacho *"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                  autoFocus
                />
                <input
                  className={inputCls}
                  placeholder="Razón social (opcional)"
                  value={legalName}
                  onChange={(e) => setLegalName(e.target.value)}
                />
                <input
                  className={inputCls + (rfcInvalido ? " border-red-400" : "")}
                  placeholder="RFC (opcional)"
                  value={rfc}
                  onChange={(e) => setRfc(e.target.value.toUpperCase())}
                  maxLength={13}
                />
                <input
                  className={inputCls}
                  type="email"
                  placeholder="Correo electrónico (para fichas SPEI)"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <input
                  className={inputCls}
                  placeholder="WhatsApp / Teléfono (10 dígitos)"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                />
              </div>

              {posibleDuplicado && (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>
                    Ya existe un cliente parecido: <strong>{posibleDuplicado.displayName}</strong>
                    {posibleDuplicado.rfc ? ` (${posibleDuplicado.rfc})` : ""}. Verifica antes de
                    duplicarlo.
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-xl border border-outline-variant bg-surface-container-low p-3.5">
              <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span className="text-xs font-semibold uppercase tracking-wide text-on-surface-variant">
                  2. Plan y cobro recurrente
                </span>
                <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                  <input
                    type="checkbox"
                    checked={activarSuscripcion}
                    onChange={(e) => setActivarSuscripcion(e.target.checked)}
                  />
                  Activar suscripción ahora
                </span>
              </label>

              {activarSuscripcion && (
                <div className="pt-1 space-y-2">
                  {planesActivos.length === 0 ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-outline-variant bg-surface-container-lowest p-3 text-xs">
                      <span className="text-on-surface-variant">
                        No hay planes activos todavía en la base de datos.
                      </span>
                      <button
                        type="button"
                        className={btnSecondary}
                        disabled={guardando}
                        onClick={() => void cargarPlanesOficiales()}
                      >
                        Cargar planes oficiales
                      </button>
                    </div>
                  ) : (
                    <div className="grid gap-2 md:grid-cols-2">
                      <select
                        aria-label="Plan"
                        className={inputCls}
                        value={planId}
                        onChange={(e) => elegirPlan(e.target.value)}
                      >
                        <option value="">Selecciona un plan…</option>
                        {planesActivos.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} · {money(p.monthlyPriceCents)}/mes
                          </option>
                        ))}
                      </select>
                      <input
                        className={inputCls}
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Precio mensual MXN"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                      />
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-on-surface-variant">Día de cobro</span>
                        <input
                          className={inputCls}
                          type="number"
                          min="1"
                          max="31"
                          value={billingDay}
                          onChange={(e) => setBillingDay(e.target.value)}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-[11px] text-on-surface-variant">
                          Fecha de inicio
                        </span>
                        <input
                          className={inputCls}
                          type="date"
                          value={startDate}
                          onChange={(e) => setStartDate(e.target.value)}
                        />
                      </label>
                      <select
                        aria-label="Tipo de descuento"
                        className={inputCls}
                        value={discountType}
                        onChange={(e) => setDiscountType(e.target.value as TipoDescuento)}
                      >
                        <option value="none">Sin descuento</option>
                        <option value="percent">Descuento %</option>
                        <option value="fixed">Descuento $</option>
                      </select>
                      <input
                        className={inputCls}
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder={discountType === "percent" ? "% descuento" : "$ descuento"}
                        disabled={discountType === "none"}
                        value={discountValue}
                        onChange={(e) => setDiscountValue(e.target.value)}
                      />
                    </div>
                  )}

                  {planId && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={generarPrimerCargo}
                          onChange={(e) => setGenerarPrimerCargo(e.target.checked)}
                        />
                        Generar primera mensualidad y referencia SPEI ahora
                      </label>
                      <span className="font-semibold tabular-nums">
                        Mensualidad final: {money(descuentoInfo.totalCents)}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <textarea
              rows={2}
              className={inputCls}
              placeholder="Notas internas (opcional)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />

            <div className="flex justify-end gap-2 pt-2 border-t border-outline-variant">
              <button type="button" className={btnSecondary} onClick={cerrar}>
                Cancelar
              </button>
              <button
                type="submit"
                className={btnPrimary}
                disabled={guardando || !displayName.trim() || rfcInvalido}
              >
                <UserPlus size={15} />
                {guardando ? "Guardando…" : "Guardar cliente"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
