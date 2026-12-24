import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SPEI_TRANSFER_PROVIDER,
  esClabeMexicanaValida,
  generarReferenciaSpei,
} from "@/kontia/services/billingProvider";
import {
  evaluarColaCobranza,
  exportarCargosCsv,
  mesSiguienteIso,
  parsearAbonosCobranza,
  proponerConciliacionesSpei,
} from "@/kontia/services/cobranzaSpeiService";
import type { Cargo, Cliente, Suscripcion } from "@/kontia/services/panelVentasService";

const mockCrearPago = vi.fn();
const mockActualizarSuscripcion = vi.fn();
const mockGenerarCargos = vi.fn();
const mockGenerarCargosPeriodo = vi.fn();
const mockRefrescarEstados = vi.fn();

vi.mock("@/kontia/services/panelVentasService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/panelVentasService")>();
  return {
    ...actual,
    crearPago: (...args: unknown[]) => mockCrearPago(...args),
    actualizarSuscripcion: (...args: unknown[]) => mockActualizarSuscripcion(...args),
    generarCargos: (...args: unknown[]) => mockGenerarCargos(...args),
    generarCargosPeriodo: (...args: unknown[]) => mockGenerarCargosPeriodo(...args),
    refrescarEstados: (...args: unknown[]) => mockRefrescarEstados(...args),
  };
});

import { CobranzaSpeiPanel } from "@/kontia/components/ventas/CobranzaSpeiPanel";

const CLIENTES: Cliente[] = [
  {
    id: "cli-1",
    displayName: "Despacho López y Asociados",
    legalName: "LOPEZ CONTADORES SC",
    rfc: "LCO120304AB1",
    email: "pagos@lopezsc.mx",
    phone: "4171234567",
    notes: null,
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "cli-2",
    displayName: "Despacho Martínez",
    legalName: null,
    rfc: "MAR900101XY9",
    email: "contacto@martinez.mx",
    phone: null,
    notes: null,
    status: "active",
    createdAt: "2026-01-01T00:00:00Z",
  },
];

const CARGOS: Cargo[] = [
  {
    id: "abcdef12-3456-7890-aaaa-bbbbbbbbbbbb",
    clientId: "cli-1",
    subscriptionId: "sub-1",
    planId: "plan-1",
    period: "2026-12-01",
    concept: "Plan Despacho",
    planName: "Despacho",
    subtotalCents: 99000,
    discountType: "none",
    discountValue: 0,
    discountCents: 0,
    totalCents: 99000,
    paidCents: 0,
    dueDate: "2026-12-26",
    status: "pending",
    notes: null,
    createdAt: "2026-12-01T00:00:00Z",
  },
  {
    id: "99988877-6655-4433-2211-000000000000",
    clientId: "cli-2",
    subscriptionId: "sub-2",
    planId: "plan-2",
    period: "2026-11-01",
    concept: "Plan Despacho Pro",
    planName: "Despacho Pro",
    subtotalCents: 169000,
    discountType: "none",
    discountValue: 0,
    discountCents: 0,
    totalCents: 169000,
    paidCents: 0,
    dueDate: "2026-12-01",
    status: "overdue",
    notes: null,
    createdAt: "2026-11-01T00:00:00Z",
  },
];

const SUSCRIPCIONES: Suscripcion[] = [
  {
    id: "sub-1",
    clientId: "cli-1",
    planId: "plan-1",
    monthlyPriceCents: 99000,
    billingDay: 26,
    startDate: "2026-01-01",
    status: "active",
    discountType: "none",
    discountValue: 0,
  },
  {
    id: "sub-2",
    clientId: "cli-2",
    planId: "plan-2",
    monthlyPriceCents: 169000,
    billingDay: 1,
    startDate: "2026-01-01",
    status: "active",
    discountType: "none",
    discountValue: 0,
  },
];

describe("billingProvider (SPEI-first)", () => {
  it("genera referencias deterministas y ficha SPEI con WhatsApp y correo", () => {
    const ref = generarReferenciaSpei(CARGOS[0]!);
    expect(ref).toBe("KNT-202612-ABCDEF");
    expect(esClabeMexicanaValida("012180001234567890")).toBe(true);
    expect(esClabeMexicanaValida("12345")).toBe(false);

    const instr = SPEI_TRANSFER_PROVIDER.createPaymentInstruction({
      cargo: CARGOS[0]!,
      cliente: CLIENTES[0]!,
      saldoCents: 99000,
      datosBanco: {
        beneficiario: "KONTIA SA",
        banco: "BBVA",
        clabe: "012180001234567890",
      },
      etapa: "por_vencer",
    });

    expect(instr.referencia).toBe("KNT-202612-ABCDEF");
    expect(instr.mensaje).toContain("012180001234567890");
    expect(instr.mensaje).toContain("KNT-202612-ABCDEF");
    expect(instr.whatsappUrl).toContain("https://wa.me/524171234567");
    expect(instr.mailtoUrl).toContain("mailto:pagos%40lopezsc.mx");
  });
});

describe("cobranzaSpeiService", () => {
  it("parsea depósitos CSV/texto libre, empareja por referencia y RFC y omite cargos en cero", () => {
    const csv = [
      "Fecha,Concepto,Abono,Referencia",
      "2026-12-20,SPEI PAGO MENSUALIDAD,990.00,KNT-202612-ABCDEF",
      "2026-12-21,TRANSF MAR900101XY9,1690.00,",
      "2026-12-21,COMISION BANCARIA,0.00,",
    ].join("\n");

    const { abonos, errores } = parsearAbonosCobranza(csv);
    expect(errores).toHaveLength(0);
    expect(abonos).toHaveLength(2);

    const matches = proponerConciliacionesSpei({
      abonos,
      cargos: CARGOS,
      clientes: CLIENTES,
    });
    expect(matches[0]?.confianza).toBe("alta");
    expect(matches[0]?.chargeId).toBe(CARGOS[0]!.id);
    expect(matches[0]?.seleccionado).toBe(true);
    expect(matches[1]?.confianza).toBe("alta");
    expect(matches[1]?.chargeId).toBe(CARGOS[1]!.id);
    expect(matches[1]?.seleccionado).toBe(true);
  });

  it("clasifica correctamente la cola de cobranza y exporta CSV con referencia SPEI", () => {
    const cola = evaluarColaCobranza({
      cargos: CARGOS,
      clientes: CLIENTES,
      suscripciones: SUSCRIPCIONES,
      hoy: "2026-12-24",
    });

    expect(cola.map((i) => [i.cargo.id, i.etapa])).toEqual([
      [CARGOS[1]!.id, "suspension"],
      [CARGOS[0]!.id, "por_vencer"],
    ]);

    expect(mesSiguienteIso("2026-12-24")).toBe("2027-01-01");
    const csv = exportarCargosCsv(CARGOS, CLIENTES);
    expect(csv).toContain("REFERENCIA_SPEI");
    expect(csv).toContain("KNT-202612-ABCDEF");
    expect(csv).toContain("LCO120304AB1");
  });
});

describe("CobranzaSpeiPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it("analiza transferencias pegadas y registra pagos SPEI conciliados", async () => {
    mockCrearPago.mockResolvedValue(undefined);
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    const onNotify = vi.fn();
    const onError = vi.fn();
    const onOpenCobro = vi.fn();

    render(
      <CobranzaSpeiPanel
        cargos={CARGOS}
        clientes={CLIENTES}
        suscripciones={SUSCRIPCIONES}
        onRefresh={onRefresh}
        onNotify={onNotify}
        onError={onError}
        onOpenCobro={onOpenCobro}
      />,
    );

    const textarea = screen.getByPlaceholderText(/SPEI KNT-202612-A1B2C3/i);
    fireEvent.change(textarea, {
      target: {
        value: "2026-12-24, 990.00, SPEI KNT-202612-ABCDEF DESPACHO LOPEZ",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: /Analizar depósitos/i }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Registrar 1 pago\(s\)/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /Registrar 1 pago\(s\)/i }));

    await waitFor(() => {
      expect(mockCrearPago).toHaveBeenCalledWith(
        expect.objectContaining({
          chargeId: CARGOS[0]!.id,
          amountCents: 99000,
          method: "transfer",
          reference: "KNT-202612-ABCDEF",
        }),
      );
      expect(onRefresh).toHaveBeenCalledTimes(1);
    });
  });
});
