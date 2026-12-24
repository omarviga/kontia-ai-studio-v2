/**
 * KONTIA — Motor de cobranza SPEI y ciclo de suscripciones
 * ---------------------------------------------------------------------------
 * 1. Parsea abonos bancarios pegados o cargados en CSV/TSV/pipe.
 * 2. Empareja automáticamente depósitos SPEI contra mensualidades abiertas
 *    (`admin_charges`) por referencia única (`KNT-YYYYMM-XXXXXX`), importe +
 *    RFC/nombre del despacho, o importe exacto único.
 * 3. Evalúa la etapa de cobranza (por vencer, gracia, mora, pausa sugerida)
 *    sin requerir nuevas columnas en Supabase.
 * 4. Exporta CSV limpio de cargos para facturación CFDI de tus clientes.
 */
import { evaluarReglaSuspensionImpago } from "@/kontia/lib/subscriptionPolicy";
import {
  generarReferenciaSpei,
  type EtapaRecordatorio,
} from "@/kontia/services/billingProvider";
import {
  hoyIso,
  type Cargo,
  type Cliente,
  type Suscripcion,
} from "@/kontia/services/panelVentasService";

export interface AbonoBancarioCobranza {
  id: string;
  fecha: string;
  montoCents: number;
  descripcion: string;
  referencia: string;
}

export type ConfianzaMatchSpei = "alta" | "media" | "baja";

export interface PropuestaMatchSpei {
  abono: AbonoBancarioCobranza;
  chargeId: string | null;
  cargo: Cargo | null;
  cliente: Cliente | null;
  referenciaEsperada: string | null;
  confianza: ConfianzaMatchSpei | "sin_match";
  motivo: string;
  seleccionado: boolean;
}

export interface ItemColaCobranza {
  cargo: Cargo;
  cliente: Cliente | null;
  suscripcion: Suscripcion | null;
  saldoCents: number;
  diasDiferencia: number;
  etapa: Exclude<EtapaRecordatorio, "ficha">;
  referencia: string;
  etiqueta: string;
  cargosVencidosCliente: number;
  mesesConsecutivosVencidos: number;
  calificaSuspensionContrato: boolean;
}

function normalizarTexto(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parsearMontoACentavos(raw: string): number {
  const limpio = raw.replace(/[$\sMXNmxn]/g, "").replace(/,/g, "");
  if (!limpio) return Number.NaN;
  const num = Number.parseFloat(limpio);
  if (!Number.isFinite(num) || num <= 0) return Number.NaN;
  return Math.round(num * 100);
}

function parsearFechaIso(raw: string, fallback: string): string {
  const t = raw.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(t);
  if (dmyMatch) {
    const d = dmyMatch[1]!.padStart(2, "0");
    const m = dmyMatch[2]!.padStart(2, "0");
    return `${dmyMatch[3]}-${m}-${d}`;
  }
  return fallback;
}

function dividirLinea(linea: string, sep: string): string[] {
  const out: string[] = [];
  let actual = "";
  let enComillas = false;
  for (let i = 0; i < linea.length; i += 1) {
    const ch = linea[i]!;
    if (ch === '"') {
      if (enComillas && linea[i + 1] === '"') {
        actual += '"';
        i += 1;
      } else {
        enComillas = !enComillas;
      }
      continue;
    }
    if (ch === sep && !enComillas) {
      out.push(actual.trim());
      actual = "";
      continue;
    }
    actual += ch;
  }
  out.push(actual.trim());
  return out;
}

function detectarSeparador(linea: string): string {
  const candidatos = ["\t", ";", "|", ","];
  let mejor = ",";
  let max = 0;
  for (const sep of candidatos) {
    const count = linea.split(sep).length - 1;
    if (count > max) {
      max = count;
      mejor = sep;
    }
  }
  return mejor;
}

function indiceColumna(headers: string[], alias: string[]): number {
  const norm = headers.map((h) => normalizarTexto(h).replace(/[\s-]/g, ""));
  return norm.findIndex((h) => alias.some((a) => h === a || h.includes(a)));
}

/**
 * Parsea líneas de abonos bancarios desde CSV, TSV o pipe.
 * Acepta archivos con encabezados (Fecha, Concepto/Descripción, Abono/Monto/Importe, Referencia)
 * o líneas simples pegadas: `2026-12-15, 990.00, SPEI KNT-202612-A1B2C3 Despacho Perez`.
 */
export function parsearAbonosCobranza(contenido: string): {
  abonos: AbonoBancarioCobranza[];
  errores: string[];
} {
  const hoy = hoyIso();
  const lineas = contenido
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lineas.length === 0) {
    return { abonos: [], errores: [] };
  }

  const sep = detectarSeparador(lineas[0]!);
  const primera = dividirLinea(lineas[0]!, sep);
  const idxFecha = indiceColumna(primera, ["FECHA", "DATE", "OPERACION"]);
  const idxAbono = indiceColumna(primera, ["ABONO", "DEPOSITO", "CREDIT"]);
  const idxMonto = indiceColumna(primera, ["MONTO", "IMPORTE", "AMOUNT", "CANTIDAD", "TOTAL"]);
  const idxDesc = indiceColumna(primera, ["DESCRIPCION", "CONCEPTO", "DETALLE", "ORDENANTE"]);
  const idxRef = indiceColumna(primera, ["REFERENCIA", "REF", "RASTREO", "CLAVE"]);

  const tieneEncabezado = idxFecha >= 0 || idxAbono >= 0 || idxMonto >= 0 || idxDesc >= 0;
  const inicio = tieneEncabezado ? 1 : 0;

  const abonos: AbonoBancarioCobranza[] = [];
  const errores: string[] = [];

  for (let i = inicio; i < lineas.length; i += 1) {
    const fila = dividirLinea(lineas[i]!, sep);
    const numLinea = i + 1;

    if (tieneEncabezado) {
      const fechaRaw = idxFecha >= 0 ? (fila[idxFecha] ?? "") : hoy;
      const colMonto = idxAbono >= 0 ? idxAbono : idxMonto;
      const montoRaw = colMonto >= 0 ? (fila[colMonto] ?? "") : "";
      if (!montoRaw || /^0(\.0+)?$/.test(montoRaw.replace(/[$,\s]/g, ""))) {
        // Fila de cargo o sin abono: se omite silenciosamente.
        continue;
      }
      const montoCents = parsearMontoACentavos(montoRaw);
      if (!Number.isFinite(montoCents)) {
        errores.push(`Línea ${numLinea}: monto inválido «${montoRaw}».`);
        continue;
      }
      const descripcion = idxDesc >= 0 ? (fila[idxDesc] ?? "") : "";
      const refRaw = idxRef >= 0 ? (fila[idxRef] ?? "") : "";
      const matchRef = /KNT-\d{6}-[A-Z0-9]{6}/i.exec(`${descripcion} ${refRaw}`);
      abonos.push({
        id: `abono-${numLinea}`,
        fecha: parsearFechaIso(fechaRaw, hoy),
        montoCents,
        descripcion,
        referencia: refRaw || (matchRef ? matchRef[0].toUpperCase() : ""),
      });
    } else {
      // Formato libre: fecha | monto | descripcion [| referencia]
      const fechaRaw = fila[0] ?? hoy;
      const montoRaw = fila[1] ?? "";
      const montoCents = parsearMontoACentavos(montoRaw);
      if (!Number.isFinite(montoCents)) {
        errores.push(
          `Línea ${numLinea}: se esperaba «fecha, monto, concepto» (recibido «${lineas[i]!.slice(0, 60)}»).`,
        );
        continue;
      }
      const descripcion = fila[2] ?? "";
      const refRaw = fila[3] ?? "";
      const matchRef = /KNT-\d{6}-[A-Z0-9]{6}/i.exec(`${descripcion} ${refRaw}`);
      abonos.push({
        id: `abono-${numLinea}`,
        fecha: parsearFechaIso(fechaRaw, hoy),
        montoCents,
        descripcion,
        referencia: refRaw || (matchRef ? matchRef[0].toUpperCase() : ""),
      });
    }
  }

  return { abonos, errores };
}

function tokensSignificativos(nombre: string | null | undefined): string[] {
  const stop = new Set(["DESPACHO", "CONTABLE", "CONTADORES", "SA", "DE", "CV", "SC", "SRL", "LA", "EL", "LOS", "Y"]);
  return normalizarTexto(nombre)
    .split(" ")
    .filter((t) => t.length >= 4 && !stop.has(t));
}

/**
 * Propone emparejamientos entre abonos bancarios y mensualidades abiertas.
 * Nunca asigna el mismo cargo a dos abonos distintos en el mismo lote.
 */
export function proponerConciliacionesSpei(params: {
  abonos: readonly AbonoBancarioCobranza[];
  cargos: readonly Cargo[];
  clientes: readonly Cliente[];
}): PropuestaMatchSpei[] {
  const abiertos = params.cargos.filter(
    (c) => c.status !== "paid" && c.status !== "cancelled" && c.totalCents > c.paidCents,
  );
  const clienteMap = new Map(params.clientes.map((c) => [c.id, c]));
  const usados = new Set<string>();

  return params.abonos.map((abono) => {
    const texto = normalizarTexto(`${abono.descripcion} ${abono.referencia}`);
    const refEnTexto = /KNT-\d{6}-[A-Z0-9]{6}/.exec(texto)?.[0] ?? null;

    // 1. Referencia SPEI exacta
    if (refEnTexto) {
      const porRef = abiertos.find(
        (c) => !usados.has(c.id) && generarReferenciaSpei(c) === refEnTexto,
      );
      if (porRef) {
        usados.add(porRef.id);
        const saldo = Math.max(0, porRef.totalCents - porRef.paidCents);
        const exacto = abono.montoCents === saldo;
        return {
          abono,
          chargeId: porRef.id,
          cargo: porRef,
          cliente: clienteMap.get(porRef.clientId) ?? null,
          referenciaEsperada: refEnTexto,
          confianza: exacto ? "alta" : "media",
          motivo: exacto
            ? `Referencia ${refEnTexto} e importe exacto.`
            : `Referencia ${refEnTexto} encontrada (importe distinto al saldo: pago parcial/abono).`,
          seleccionado: exacto,
        };
      }
    }

    // 2. Importe exacto + RFC o nombre del despacho
    const candidatosExactos = abiertos.filter(
      (c) => !usados.has(c.id) && Math.max(0, c.totalCents - c.paidCents) === abono.montoCents,
    );

    const porIdentidad = candidatosExactos.find((c) => {
      const cli = clienteMap.get(c.clientId);
      if (!cli) return false;
      const rfc = normalizarTexto(cli.rfc);
      if (rfc && rfc.length >= 10 && texto.includes(rfc)) return true;
      const tokens = [
        ...tokensSignificativos(cli.displayName),
        ...tokensSignificativos(cli.legalName),
      ];
      return tokens.some((t) => texto.includes(t));
    });

    if (porIdentidad) {
      usados.add(porIdentidad.id);
      return {
        abono,
        chargeId: porIdentidad.id,
        cargo: porIdentidad,
        cliente: clienteMap.get(porIdentidad.clientId) ?? null,
        referenciaEsperada: generarReferenciaSpei(porIdentidad),
        confianza: "alta",
        motivo: "Importe exacto y coincidencia con nombre/RFC del despacho.",
        seleccionado: true,
      };
    }

    // 3. Importe exacto único (sin nombre/ref) -> media, no auto-marcar si quieres revisión
    if (candidatosExactos.length === 1) {
      const unico = candidatosExactos[0]!;
      usados.add(unico.id);
      return {
        abono,
        chargeId: unico.id,
        cargo: unico,
        cliente: clienteMap.get(unico.clientId) ?? null,
        referenciaEsperada: generarReferenciaSpei(unico),
        confianza: "media",
        motivo: "Única mensualidad abierta con este importe exacto (confirma antes de aplicar).",
        seleccionado: false,
      };
    }

    if (candidatosExactos.length > 1) {
      return {
        abono,
        chargeId: null,
        cargo: null,
        cliente: null,
        referenciaEsperada: null,
        confianza: "baja",
        motivo: `${candidatosExactos.length} mensualidades coinciden con este importe; elige manualmente.`,
        seleccionado: false,
      };
    }

    return {
      abono,
      chargeId: null,
      cargo: null,
      cliente: null,
      referenciaEsperada: null,
      confianza: "sin_match",
      motivo: "Sin mensualidad abierta coincidente.",
      seleccionado: false,
    };
  });
}

function diasEntreIso(desdeIso: string, hastaIso: string): number {
  const [y1, m1, d1] = desdeIso.slice(0, 10).split("-").map(Number);
  const [y2, m2, d2] = hastaIso.slice(0, 10).split("-").map(Number);
  if (!y1 || !m1 || !d1 || !y2 || !m2 || !d2) return 0;
  const ms1 = Date.UTC(y1, m1 - 1, d1);
  const ms2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((ms2 - ms1) / 86_400_000);
}

/**
 * Clasifica cada mensualidad abierta en su etapa operativa de cobranza:
 *   - `por_vencer`: vence hoy o dentro de los próximos 7 días.
 *   - `periodo_gracia`: 1–5 días de atraso.
 *   - `mora_aviso`: 6–14 días de atraso.
 *   - `suspension`: 15+ días de atraso (candidata a pausar suscripción).
 */
export function evaluarColaCobranza(params: {
  cargos: readonly Cargo[];
  clientes: readonly Cliente[];
  suscripciones: readonly Suscripcion[];
  hoy?: string | undefined;
}): ItemColaCobranza[] {
  const hoy = params.hoy ?? hoyIso();
  const clienteMap = new Map(params.clientes.map((c) => [c.id, c]));
  const subMap = new Map(params.suscripciones.map((s) => [s.id, s]));

  const moraPorCliente = new Map<string, ReturnType<typeof evaluarReglaSuspensionImpago>>();
  for (const cargo of params.cargos) {
    if (!moraPorCliente.has(cargo.clientId)) {
      const delCliente = params.cargos.filter((c) => c.clientId === cargo.clientId);
      moraPorCliente.set(cargo.clientId, evaluarReglaSuspensionImpago(delCliente, hoy));
    }
  }

  const items: ItemColaCobranza[] = [];

  for (const cargo of params.cargos) {
    if (cargo.status === "paid" || cargo.status === "cancelled") continue;
    const saldoCents = Math.max(0, cargo.totalCents - cargo.paidCents);
    if (saldoCents <= 0) continue;

    // diasAtraso > 0 significa ya vencido; <= 0 significa por vencer
    const diasAtraso = diasEntreIso(cargo.dueDate, hoy);
    if (diasAtraso < -7) continue;

    const mora = moraPorCliente.get(cargo.clientId) ?? {
      cargosVencidos: 0,
      mesesConsecutivosVencidos: 0,
      saldoVencidoCents: 0,
      calificaSuspensionContrato: false,
    };

    let etapa: Exclude<EtapaRecordatorio, "ficha">;
    let etiqueta: string;
    if (diasAtraso <= 0) {
      etapa = "por_vencer";
      etiqueta = diasAtraso === 0 ? "Vence hoy" : `Vence en ${Math.abs(diasAtraso)} d.`;
    } else if (diasAtraso <= 5) {
      etapa = "periodo_gracia";
      etiqueta = `Gracia (${diasAtraso} d. atraso)`;
    } else if (diasAtraso <= 14) {
      etapa = "mora_aviso";
      etiqueta = `Mora (${diasAtraso} d. atraso)`;
    } else {
      etapa = "suspension";
      etiqueta = mora.calificaSuspensionContrato
        ? `2+ meses vencidos (${diasAtraso} d.)`
        : `Pausa sugerida (${diasAtraso} d. atraso)`;
    }

    items.push({
      cargo,
      cliente: clienteMap.get(cargo.clientId) ?? null,
      suscripcion: cargo.subscriptionId ? (subMap.get(cargo.subscriptionId) ?? null) : null,
      saldoCents,
      diasDiferencia: diasAtraso,
      etapa,
      referencia: generarReferenciaSpei(cargo),
      etiqueta,
      cargosVencidosCliente: mora.cargosVencidos,
      mesesConsecutivosVencidos: mora.mesesConsecutivosVencidos,
      calificaSuspensionContrato: mora.calificaSuspensionContrato,
    });
  }

  return items.sort((a, b) => b.diasDiferencia - a.diasDiferencia);
}

/** Calcula el primer día del mes siguiente en formato `YYYY-MM-01`. */
export function mesSiguienteIso(baseIso = hoyIso()): string {
  const [y, m] = baseIso.slice(0, 7).split("-").map(Number);
  if (!y || !m) return `${baseIso.slice(0, 7)}-01`;
  const sig = new Date(Date.UTC(y, m, 1));
  return sig.toISOString().slice(0, 10);
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Genera CSV listo para emitir tus facturas CFDI o conciliar en Excel. */
export function exportarCargosCsv(cargos: readonly Cargo[], clientes: readonly Cliente[]): string {
  const clienteMap = new Map(clientes.map((c) => [c.id, c]));
  const header = [
    "REFERENCIA_SPEI",
    "PERIODO",
    "VENCE",
    "DESPACHO",
    "RAZON_SOCIAL",
    "RFC",
    "EMAIL",
    "CONCEPTO",
    "SUBTOTAL_MXN",
    "DESCUENTO_MXN",
    "TOTAL_MXN",
    "PAGADO_MXN",
    "SALDO_MXN",
    "ESTADO",
  ].join(",");

  const rows = cargos.map((c) => {
    const cli = clienteMap.get(c.clientId);
    const saldo = Math.max(0, c.totalCents - c.paidCents);
    return [
      generarReferenciaSpei(c),
      c.period.slice(0, 7),
      c.dueDate,
      cli?.displayName ?? "",
      cli?.legalName ?? "",
      cli?.rfc ?? "",
      cli?.email ?? "",
      c.concept,
      (c.subtotalCents / 100).toFixed(2),
      (c.discountCents / 100).toFixed(2),
      (c.totalCents / 100).toFixed(2),
      (c.paidCents / 100).toFixed(2),
      (saldo / 100).toFixed(2),
      c.status,
    ]
      .map(csvCell)
      .join(",");
  });

  return [header, ...rows].join("\r\n");
}
