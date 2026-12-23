import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  calcularProyeccionLiquidez30_60_90,
  type BucketsCartera,
  type CarteraLiquidezCargada,
} from "@/kontia/services/contabilidad/proyeccionLiquidezService";

const cargarCarteraMock = vi.fn<() => Promise<CarteraLiquidezCargada>>();

vi.mock("@/kontia/services/contabilidad/proyeccionLiquidezService", async () => {
  const actual = await vi.importActual<
    typeof import("@/kontia/services/contabilidad/proyeccionLiquidezService")
  >("@/kontia/services/contabilidad/proyeccionLiquidezService");
  return {
    ...actual,
    cargarCarteraProyeccionLiquidez: () => cargarCarteraMock(),
  };
});

import { ProyeccionLiquidezPanel } from "@/kontia/components/contabilidad/ProyeccionLiquidezPanel";

const CXC_DEMO: BucketsCartera = {
  "0_30": 100000,
  "31_60": 50000,
  "61_90": 20000,
  "90_plus": 10000,
};

const CXP_DEMO: BucketsCartera = {
  "0_30": 60000,
  "31_60": 30000,
  "61_90": 10000,
  "90_plus": 0,
};

describe("calcularProyeccionLiquidez30_60_90 — motor analítico", () => {
  it("concilia exacto peso por peso entre saldo inicial, tramos, acumulado y buckets", () => {
    for (const escenario of ["conservador", "base", "optimista"] as const) {
      const res = calcularProyeccionLiquidez30_60_90({
        saldoInicial: 150000,
        cxcBuckets: CXC_DEMO,
        cxpBuckets: CXP_DEMO,
        egresoOperativoMensual: 20000,
        escenario,
      });

      const [h30, h60, h90] = res.horizontes;
      expect(h30.saldoFinal).toBeCloseTo(
        res.saldoInicial + h30.entradasTramo - h30.salidasTramo - h30.recurrenteTramo,
        2,
      );
      expect(h60.saldoInicialTramo).toBeCloseTo(h30.saldoFinal, 2);
      expect(h90.saldoInicialTramo).toBeCloseTo(h60.saldoFinal, 2);
      expect(h90.entradasAcumuladas).toBeCloseTo(
        h30.entradasTramo + h60.entradasTramo + h90.entradasTramo,
        2,
      );
      expect(h90.saldoFinal).toBeCloseTo(
        res.saldoInicial +
          h90.entradasAcumuladas -
          h90.salidasAcumuladas -
          h90.recurrenteAcumulado,
        2,
      );

      for (const b of res.trazabilidadCxc) {
        expect(b.total90 + b.remanentePost90).toBeCloseTo(b.saldoTotal, 2);
      }
      for (const b of res.trazabilidadCxp) {
        expect(b.total90 + b.remanentePost90).toBeCloseTo(b.saldoTotal, 2);
      }
    }
  });

  it("ordena el saldo proyectado entre conservador ≤ base ≤ optimista a 30 días", () => {
    const res = calcularProyeccionLiquidez30_60_90({
      saldoInicial: 100000,
      cxcBuckets: CXC_DEMO,
      cxpBuckets: CXP_DEMO,
    });
    expect(res.comparativoEscenarios.conservador.saldo30).toBeLessThanOrEqual(
      res.comparativoEscenarios.base.saldo30,
    );
    expect(res.comparativoEscenarios.base.saldo30).toBeLessThanOrEqual(
      res.comparativoEscenarios.optimista.saldo30,
    );
  });

  it("detecta brecha de efectivo y horizonte crítico cuando el saldo cae bajo cero", () => {
    const res = calcularProyeccionLiquidez30_60_90({
      saldoInicial: 10000,
      cxcBuckets: { "0_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0 },
      cxpBuckets: { "0_30": 50000, "31_60": 0, "61_90": 0, "90_plus": 0 },
      egresoOperativoMensual: 25000,
      escenario: "base",
    });

    expect(res.nivelGlobal).toBe("riesgo");
    expect(res.horizonteCritico).toBe(30);
    expect(res.brechaEfectivo).toBeGreaterThan(0);
    expect(res.horizontes[2].saldoFinal).toBeLessThan(0);
  });
});

describe("ProyeccionLiquidezPanel", () => {
  beforeEach(() => {
    cargarCarteraMock.mockReset();
  });

  it("muestra horizontes 30/60/90, cambia escenarios, fuente de saldo y abre trazabilidad", async () => {
    cargarCarteraMock.mockResolvedValue({
      corte: "2026-12-22",
      cxc: { total: 180000, pendientes: 5, buckets: CXC_DEMO },
      cxp: { total: 100000, pendientes: 3, buckets: CXP_DEMO },
      diasPromedioCobro: 28,
      facturasAnalizadas: 8,
      pagosVinculados: 2,
    });

    render(
      <ProyeccionLiquidezPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        rfcPropio="AAA010101AAA"
        saldoContable={120000}
        saldoBancarioConciliado={95000}
        corte="2026-12-22"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/8 CFDI PPD analizados/i)).toBeInTheDocument();
    });

    expect(screen.getByText("Horizonte 30 días")).toBeInTheDocument();
    expect(screen.getByText("Horizonte 60 días")).toBeInTheDocument();
    expect(screen.getByText("Horizonte 90 días")).toBeInTheDocument();
    expect(screen.getByText("Comparativo de escenarios")).toBeInTheDocument();

    // Cambiar a escenario Conservador
    fireEvent.click(screen.getByRole("tab", { name: "Conservador" }));
    expect(screen.getByText(/Cobranza más lenta con pagos prioritarios/i)).toBeInTheDocument();

    // Cambiar fuente de saldo inicial a Bancario conciliado
    fireEvent.change(screen.getByLabelText("Fuente de saldo inicial"), {
      target: { value: "bancario" },
    });

    // Ingresar egreso operativo recurrente mensual
    fireEvent.change(screen.getByLabelText("Egreso operativo recurrente mensual"), {
      target: { value: "30000" },
    });

    // Cambiar tabla a vista Por tramo
    fireEvent.click(screen.getByRole("button", { name: "Por tramo" }));
    expect(screen.getByText("Días 1–30")).toBeInTheDocument();
    expect(screen.getByText("Días 31–60")).toBeInTheDocument();
    expect(screen.getByText("Días 61–90")).toBeInTheDocument();

    // Expandir trazabilidad de cartera por antigüedad
    fireEvent.click(
      screen.getByRole("button", {
        name: /Ver trazabilidad de cartera por antigüedad/i,
      }),
    );
    expect(screen.getByText("CxC por antigüedad (PPD)")).toBeInTheDocument();
    expect(screen.getByText("CxP por antigüedad (PPD)")).toBeInTheDocument();
  });

  it("muestra aviso amigable cuando no hay facturas PPD pendientes", async () => {
    cargarCarteraMock.mockResolvedValue({
      corte: "2026-12-22",
      cxc: {
        total: 0,
        pendientes: 0,
        buckets: { "0_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0 },
      },
      cxp: {
        total: 0,
        pendientes: 0,
        buckets: { "0_30": 0, "31_60": 0, "61_90": 0, "90_plus": 0 },
      },
      diasPromedioCobro: null,
      facturasAnalizadas: 0,
      pagosVinculados: 0,
    });

    render(
      <ProyeccionLiquidezPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        rfcPropio="AAA010101AAA"
        saldoContable={50000}
        saldoBancarioConciliado={null}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Sin facturas PPD pendientes/i)).toBeInTheDocument();
    });
  });
});
