/**
 * KONTIA — Adaptador agnóstico de cobros y suscripciones (SPEI-first)
 * ---------------------------------------------------------------------------
 * Define una interfaz única (`BillingProvider`) para que hoy el flujo opere
 * al 100% con transferencias SPEI (referencia única + conciliación directa +
 * recordatorios) y, si en el futuro se conecta Stripe, Mercado Pago o Conekta,
 * baste registrar otro proveedor sin reescribir el panel de ventas ni la BD.
 */
import { LEGAL_CONFIG } from "@/kontia/lib/legalConfig";
import { getSupabase } from "@/kontia/lib/supabase";
import { money, fecha, type Cargo, type Cliente } from "@/kontia/services/panelVentasService";

export type BillingProviderId = "spei_transfer" | "external_gateway";

export interface DatosBancariosCobro {
  beneficiario: string;
  banco: string;
  clabe: string;
  correoComprobantes?: string | undefined;
}

export interface InstruccionPago {
  providerId: BillingProviderId;
  mode: "manual_reconcile" | "webhook_gateway";
  referencia: string;
  amountCents: number;
  dueDate: string;
  concept: string;
  mensaje: string;
  whatsappUrl: string | null;
  mailtoUrl: string | null;
  /** Solo presente si en el futuro se conecta una pasarela con checkout alojado. */
  checkoutUrl?: string | undefined;
}

export interface BillingProvider {
  id: BillingProviderId;
  label: string;
  mode: "manual_reconcile" | "webhook_gateway";
  descripcion: string;
  activo: boolean;
  createPaymentInstruction: (params: {
    cargo: Cargo;
    cliente: Cliente | null;
    saldoCents: number;
    datosBanco?: DatosBancariosCobro | null | undefined;
    etapa?: EtapaRecordatorio | undefined;
  }) => InstruccionPago;
}

export type EtapaRecordatorio =
  | "ficha"
  | "por_vencer"
  | "periodo_gracia"
  | "mora_aviso"
  | "suspension";

const STORAGE_KEY_DATOS_COBRO = "kontia.ventas.datos_bancarios_cobro.v1";

/** Valida CLABE mexicana de 18 dígitos numéricos. */
export function esClabeMexicanaValida(clabe: string): boolean {
  return /^\d{18}$/.test(clabe.trim());
}

/**
 * Genera una referencia SPEI única, corta y determinista para un cargo.
 * Ejemplo: `KNT-202612-A1B2C3`
 *
 * Permite identificar cada transferencia bancaria sin depender de nuevas
 * columnas en la base de datos.
 */
export function generarReferenciaSpei(cargo: Pick<Cargo, "id" | "period">): string {
  const periodo = (cargo.period || "").slice(0, 7).replace(/[^0-9]/g, "");
  const prefijoPeriodo = periodo.length === 6 ? periodo : "000000";
  const sufijoId = (cargo.id || "")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 6)
    .toUpperCase()
    .padEnd(6, "0");
  return `KNT-${prefijoPeriodo}-${sufijoId}`;
}

export function cargarDatosBancariosCobro(): DatosBancariosCobro | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY_DATOS_COBRO);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DatosBancariosCobro>;
    const beneficiario = String(parsed.beneficiario ?? "").trim();
    const banco = String(parsed.banco ?? "").trim();
    const clabe = String(parsed.clabe ?? "").replace(/\s+/g, "");
    const correoComprobantes = String(parsed.correoComprobantes ?? "").trim();
    if (!beneficiario && !banco && !clabe) return null;
    return {
      beneficiario,
      banco,
      clabe,
      ...(correoComprobantes ? { correoComprobantes } : {}),
    };
  } catch {
    return null;
  }
}

export function guardarDatosBancariosCobro(datos: DatosBancariosCobro): void {
  if (typeof localStorage === "undefined") return;
  const limpio: DatosBancariosCobro = {
    beneficiario: datos.beneficiario.trim(),
    banco: datos.banco.trim(),
    clabe: datos.clabe.replace(/\s+/g, ""),
    ...(datos.correoComprobantes?.trim()
      ? { correoComprobantes: datos.correoComprobantes.trim() }
      : {}),
  };
  localStorage.setItem(STORAGE_KEY_DATOS_COBRO, JSON.stringify(limpio));
}

export function limpiarDatosBancariosCobro(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(STORAGE_KEY_DATOS_COBRO);
}

export interface ResultadoDatosBancariosRemotos {
  datos: DatosBancariosCobro | null;
  origen: "supabase" | "local" | "default";
}

function sanitizarDatosBanco(raw: Partial<DatosBancariosCobro>): DatosBancariosCobro | null {
  const beneficiario = String(raw.beneficiario ?? "").trim();
  const banco = String(raw.banco ?? "").trim();
  const clabe = String(raw.clabe ?? "").replace(/\s+/g, "");
  const correoComprobantes = String(raw.correoComprobantes ?? "").trim();
  if (!beneficiario && !banco && !clabe) return null;
  return {
    beneficiario,
    banco,
    clabe,
    ...(correoComprobantes ? { correoComprobantes } : {}),
  };
}

/**
 * Carga la cuenta SPEI de KONTIA desde Supabase (`admin_billing_settings`).
 * Si la tabla aún no existe o no hay sesión activa, conserva el respaldo local
 * sin interrumpir el panel comercial.
 */
export async function obtenerDatosBancariosCobroRemoto(): Promise<ResultadoDatosBancariosRemotos> {
  const local = cargarDatosBancariosCobro();
  try {
    const sb = getSupabase();
    const { data, error } = await sb
      .from("admin_billing_settings")
      .select("beneficiario, banco, clabe, correo_comprobantes")
      .eq("id", "default")
      .maybeSingle();

    if (!error && data) {
      const parsed = sanitizarDatosBanco({
        beneficiario: data.beneficiario ?? LEGAL_CONFIG.razonSocial,
        banco: data.banco ?? "",
        clabe: data.clabe ?? "",
        correoComprobantes: data.correo_comprobantes ?? LEGAL_CONFIG.correoLegal,
      });
      if (parsed) {
        guardarDatosBancariosCobro(parsed);
        return { datos: parsed, origen: "supabase" };
      }
      return { datos: null, origen: "supabase" };
    }
  } catch {
    // Fallback al almacenamiento local si la tabla aún no está creada o en entorno de pruebas.
  }

  return {
    datos: local,
    origen: local ? "local" : "default",
  };
}

export async function guardarDatosBancariosCobroRemoto(
  datos: DatosBancariosCobro,
): Promise<{ persistidoEnBd: boolean }> {
  const limpio: DatosBancariosCobro = {
    beneficiario: (
      datos.beneficiario ||
      LEGAL_CONFIG.razonSocial ||
      "PROTEUS DIGITAL MEDIA, S.A.S."
    ).trim(),
    banco: datos.banco.trim(),
    clabe: datos.clabe.replace(/\s+/g, ""),
    ...(datos.correoComprobantes?.trim()
      ? { correoComprobantes: datos.correoComprobantes.trim() }
      : {}),
  };
  guardarDatosBancariosCobro(limpio);

  try {
    const sb = getSupabase();
    const { error } = await sb.from("admin_billing_settings").upsert(
      {
        id: "default",
        beneficiario: limpio.beneficiario,
        banco: limpio.banco,
        clabe: limpio.clabe,
        correo_comprobantes: limpio.correoComprobantes ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" },
    );
    if (!error) {
      return { persistidoEnBd: true };
    }
  } catch {
    // Fallback local si falta migración SQL en Supabase.
  }
  return { persistidoEnBd: false };
}

export async function borrarDatosBancariosCobroRemoto(): Promise<{ persistidoEnBd: boolean }> {
  limpiarDatosBancariosCobro();
  try {
    const sb = getSupabase();
    const { error } = await sb.from("admin_billing_settings").delete().eq("id", "default");
    if (!error) {
      return { persistidoEnBd: true };
    }
  } catch {
    // Fallback local.
  }
  return { persistidoEnBd: false };
}

function normalizarTelefonoMx(phone: string | null | undefined): string | null {
  const digitos = (phone ?? "").replace(/\D/g, "");
  if (digitos.length < 10) return null;
  if (digitos.length === 10) return `52${digitos}`;
  return digitos;
}

export function construirMensajeCobro(params: {
  cargo: Cargo;
  cliente: Cliente | null;
  saldoCents: number;
  referencia: string;
  datosBanco?: DatosBancariosCobro | null | undefined;
  etapa?: EtapaRecordatorio | undefined;
}): string {
  const etapa = params.etapa ?? "ficha";
  const nombre = params.cliente?.displayName ?? "Despacho";
  const montoTxt = money(params.saldoCents);
  const venceTxt = fecha(params.cargo.dueDate);
  const periodoTxt = params.cargo.period.slice(0, 7);

  let encabezado: string;
  switch (etapa) {
    case "por_vencer":
      encabezado = `Hola, ${nombre}. Te recordamos que tu mensualidad de KONTIA (${periodoTxt}) está próxima a vencer el ${venceTxt}.`;
      break;
    case "periodo_gracia":
      encabezado = `Hola, ${nombre}. Notamos pendiente el pago de tu mensualidad de KONTIA (${periodoTxt}) con vencimiento el ${venceTxt}.`;
      break;
    case "mora_aviso":
      encabezado = `Hola, ${nombre}. Tu mensualidad de KONTIA (${periodoTxt}) presenta atraso desde el ${venceTxt}. Te agradecemos confirmarnos la fecha de transferencia.`;
      break;
    case "suspension":
      encabezado = `Hola, ${nombre}. Tu suscripción de KONTIA (${periodoTxt}) venció el ${venceTxt} y requiere regularización para evitar pausa del servicio.`;
      break;
    default:
      encabezado = `Hola, ${nombre}. Te compartimos los datos para realizar el pago por transferencia SPEI de tu mensualidad de KONTIA (${periodoTxt}).`;
      break;
  }

  const lineas: string[] = [
    encabezado,
    "",
    `Concepto: ${params.cargo.concept}`,
    `Importe pendiente: ${montoTxt}`,
    `Fecha límite: ${venceTxt}`,
    `Referencia SPEI: ${params.referencia}`,
  ];

  if (params.datosBanco && (params.datosBanco.clabe || params.datosBanco.banco)) {
    lineas.push("");
    if (params.datosBanco.beneficiario) {
      lineas.push(`Beneficiario: ${params.datosBanco.beneficiario}`);
    }
    if (params.datosBanco.banco) {
      lineas.push(`Banco: ${params.datosBanco.banco}`);
    }
    if (params.datosBanco.clabe) {
      lineas.push(`CLABE: ${params.datosBanco.clabe}`);
    }
    if (params.datosBanco.correoComprobantes) {
      lineas.push(`Envía tu comprobante a: ${params.datosBanco.correoComprobantes}`);
    }
  }

  lineas.push(
    "",
    "Incluye la referencia en el concepto de la transferencia para conciliar tu pago de inmediato. ¡Gracias!",
  );

  return lineas.join("\n");
}

function construirAsuntoCorreo(cargo: Cargo, etapa: EtapaRecordatorio, referencia: string): string {
  const periodo = cargo.period.slice(0, 7);
  switch (etapa) {
    case "por_vencer":
      return `Recordatorio de pago KONTIA ${periodo} — Ref. ${referencia}`;
    case "periodo_gracia":
      return `Pago pendiente KONTIA ${periodo} — Ref. ${referencia}`;
    case "mora_aviso":
      return `Aviso de vencimiento KONTIA ${periodo} — Ref. ${referencia}`;
    case "suspension":
      return `Regularización de suscripción KONTIA ${periodo} — Ref. ${referencia}`;
    default:
      return `Ficha de pago SPEI KONTIA ${periodo} — Ref. ${referencia}`;
  }
}

export const SPEI_TRANSFER_PROVIDER: BillingProvider = {
  id: "spei_transfer",
  label: "Transferencia SPEI",
  mode: "manual_reconcile",
  descripcion:
    "Referencia única por mensualidad, ficha de pago por WhatsApp/correo y conciliación contra extracto bancario.",
  activo: true,
  createPaymentInstruction({ cargo, cliente, saldoCents, datosBanco, etapa }) {
    const referencia = generarReferenciaSpei(cargo);
    const etapaEfectiva: EtapaRecordatorio = etapa ?? "ficha";
    const mensaje = construirMensajeCobro({
      cargo,
      cliente,
      saldoCents,
      referencia,
      datosBanco,
      etapa: etapaEfectiva,
    });
    const tel = normalizarTelefonoMx(cliente?.phone);
    const whatsappUrl = tel ? `https://wa.me/${tel}?text=${encodeURIComponent(mensaje)}` : null;
    const email = (cliente?.email ?? "").trim();
    const mailtoUrl = email
      ? `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(
          construirAsuntoCorreo(cargo, etapaEfectiva, referencia),
        )}&body=${encodeURIComponent(mensaje)}`
      : null;

    return {
      providerId: "spei_transfer",
      mode: "manual_reconcile",
      referencia,
      amountCents: saldoCents,
      dueDate: cargo.dueDate,
      concept: cargo.concept,
      mensaje,
      whatsappUrl,
      mailtoUrl,
    };
  },
};

const PROVIDERS: BillingProvider[] = [SPEI_TRANSFER_PROVIDER];

export function listBillingProviders(): BillingProvider[] {
  return [...PROVIDERS];
}

export function getBillingProvider(id: BillingProviderId = "spei_transfer"): BillingProvider {
  return PROVIDERS.find((p) => p.id === id) ?? SPEI_TRANSFER_PROVIDER;
}
