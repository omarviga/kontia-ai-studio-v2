import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import {
  cargarRecibosNominaPorPeriodo,
  type ReciboNominaExportable,
} from "@/kontia/services/nominaExportService";
import * as nominaExportService from "@/kontia/services/nominaExportService";
import { NominaRecibosExportPanel } from "@/kontia/components/nomina/NominaRecibosExportPanel";

function makeDfnRow(idx: number, fecha: string, cancelado = false) {
  const id = `dfn-nov-${idx}`;
  return {
    id,
    uuid_cfdi: `${String(idx).padStart(8, "0")}-3333-4333-8333-000000000001`,
    document_type: "NOMINA",
    cfdi_type: "N",
    issue_date: `${fecha}T12:00:00Z`,
    subtotal: 5000,
    discount: 450,
    taxes_withheld: 450,
    total: 4550,
    workflow_status: "APPROVED",
    fiscal_document_parties: [
      {
        role: "RECEIVER",
        rfc: `PEPJ800101${String(idx % 999).padStart(3, "0")}`,
        business_name: `EMP ${idx}`,
      },
    ],
    sat_metadata: { sat_status: cancelado ? "CANCELADO" : "VIGENTE", cancelled: cancelado },
    document_complements: { payload: {} },
  };
}

function makeRecibo(
  idx: number,
  periodo: string,
  fechaPago: string,
  cancelado = false,
): ReciboNominaExportable {
  return {
    id: `rec-${periodo}-${idx}`,
    uuid: `${String(idx).padStart(8, "0")}-4444-4444-8444-000000000001`,
    periodo,
    fechaPago,
    periodicidad: "Quincenal",
    numEmpleado: String(idx),
    nombre: `TRABAJADOR ${idx}`,
    rfc: `TRAB800101${String(idx % 999).padStart(3, "0")}`,
    departamento: "",
    puesto: "",
    percepciones: 5000,
    gravado: 5000,
    exento: 0,
    deducciones: 450,
    isrRetenido: 450,
    imssObrero: 0,
    infonavit: 0,
    otrosPagos: 0,
    neto: 4550,
    estatusSat: cancelado ? "CANCELADO" : "VIGENTE",
    origen: "cfdi_dfn",
  };
}

function buildFakeSupabaseNomina(rows: Array<ReturnType<typeof makeDfnRow>>) {
  const rangesLlamados: Array<[number, number]> = [];
  const filtrosFecha: Array<{ op: string; col: string; val: string }> = [];

  const sb = {
    from() {
      return {
        select(cols: string, opts?: { count?: string; head?: boolean }) {
          let filtered = [...rows];
          const isInnerCancel = cols.includes("sat_metadata!inner");
          const chain = {
            eq(col: string, val: unknown) {
              if (col === "sat_metadata.cancelled" && val === true) {
                filtered = filtered.filter((r) => r.sat_metadata.cancelled === true);
              }
              return chain;
            },
            neq() {
              return chain;
            },
            gte(col: string, val: string) {
              filtrosFecha.push({ op: "gte", col, val });
              filtered = filtered.filter((r) => r.issue_date.slice(0, 10) >= val);
              return chain;
            },
            lt(col: string, val: string) {
              filtrosFecha.push({ op: "lt", col, val });
              filtered = filtered.filter((r) => r.issue_date.slice(0, 10) < val);
              return chain;
            },
            order() {
              return chain;
            },
            range(from: number, to: number) {
              rangesLlamados.push([from, to]);
              return Promise.resolve({
                data: filtered.slice(from, to + 1),
                count: opts?.count === "exact" ? filtered.length : undefined,
                error: null,
              });
            },
            then(resolve: (v: unknown) => unknown) {
              if (isInnerCancel) {
                filtered = filtered.filter((r) => r.sat_metadata.cancelled === true);
              }
              return Promise.resolve({
                data: opts?.head ? null : filtered,
                count: filtered.length,
                error: null,
              }).then(resolve);
            },
          };
          return chain;
        },
      };
    },
  };

  return {
    sb: sb as unknown as NonNullable<
      Parameters<typeof cargarRecibosNominaPorPeriodo>[0]["supabase"]
    >,
    rangesLlamados,
    filtrosFecha,
  };
}

describe("Optimización de filtrado por fechas y totales reales en recepción de nómina", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("pagina todas las hojas de 200 filas del periodo filtrado y devuelve conteos reales del servidor", async () => {
    const dic50 = Array.from({ length: 50 }, (_, i) => makeDfnRow(i + 1, "2026-12-05", i < 2));
    const nov257 = Array.from({ length: 257 }, (_, i) => makeDfnRow(1000 + i, "2026-11-15", i < 5));

    const { sb, rangesLlamados, filtrosFecha } = buildFakeSupabaseNomina([...dic50, ...nov257]);

    const res = await cargarRecibosNominaPorPeriodo({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      desde: "2026-11-01",
      hasta: "2026-11-30",
      cargarTodo: true,
      supabase: sb,
    });

    expect(res.origenPrincipal).toBe("cfdi_dfn");
    expect(res.truncado).toBe(false);
    expect(res.recibos).toHaveLength(257);
    expect(res.totalServidor).toBe(257);
    expect(res.conteos).toEqual({ total: 257, vigentes: 252, cancelados: 5 });

    // Confirmar paginación en lotes de 200 (0-199 y 200-399).
    expect(rangesLlamados).toEqual([
      [0, 199],
      [200, 399],
    ]);

    // Confirmar filtro server-side con límite superior exclusivo (2026-12-01).
    expect(filtrosFecha).toContainEqual({ op: "gte", col: "issue_date", val: "2026-11-01" });
    expect(filtrosFecha).toContainEqual({ op: "lt", col: "issue_date", val: "2026-12-01" });
  });

  it("NominaRecibosExportPanel recarga periodo completo al filtrar 01/11–30/11 y actualiza totales reales en pestañas", async () => {
    const dic50 = Array.from({ length: 50 }, (_, i) =>
      makeRecibo(i + 1, "2026-12", "2026-12-05", i < 2),
    );
    const nov257 = Array.from({ length: 257 }, (_, i) =>
      makeRecibo(1000 + i, "2026-11", "2026-11-15", i < 5),
    );

    const spy = vi
      .spyOn(nominaExportService, "cargarRecibosNominaPorPeriodo")
      .mockImplementation(async (opts) => {
        if (opts.desde === "2026-11-01" && opts.hasta === "2026-11-30") {
          return {
            recibos: nov257,
            origenPrincipal: "cfdi_dfn",
            totalServidor: 257,
            truncado: false,
            conteos: { total: 257, vigentes: 252, cancelados: 5 },
          };
        }
        return {
          recibos: dic50,
          origenPrincipal: "cfdi_dfn",
          totalServidor: 50,
          truncado: false,
          conteos: { total: 50, vigentes: 48, cancelados: 2 },
        };
      });

    render(
      <MemoryRouter>
        <NominaRecibosExportPanel
          organizationId="org-1"
          legalEntityId="ent-1"
          empresaNombre="EMPRESA DEMO"
          empresaRfc="HRA811221Q94"
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole("tab", { name: /Todos\s*50/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Vigentes\s*48/i })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: /Cancelados\s*2/i })).toBeInTheDocument();
    });

    // Filtrar rango 01/11 a 30/11 → recarga completa desde servidor
    fireEvent.change(screen.getByLabelText(/^Desde$/i), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText(/^Hasta$/i), { target: { value: "2026-11-30" } });

    await waitFor(() => {
      expect(screen.getByText(/257 de 257 recibos · 2026-11/i)).toBeInTheDocument();
    });

    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        legalEntityId: "ent-1",
        desde: "2026-11-01",
        hasta: "2026-11-30",
        cargarTodo: true,
      }),
    );

    expect(screen.getByRole("tab", { name: /Todos\s*257/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Vigentes\s*252/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Cancelados\s*5/i })).toBeInTheDocument();

    // Cambiar a la pestaña Cancelados muestra solo 5 de 257
    fireEvent.click(screen.getByRole("tab", { name: /Cancelados\s*5/i }));
    expect(screen.getByText(/5 de 257 recibos · 2026-11/i)).toBeInTheDocument();

    // Rango inválido (desde > hasta) muestra error sin llamar al servidor
    const llamadasPrevias = spy.mock.calls.length;
    fireEvent.change(screen.getByLabelText(/^Desde$/i), { target: { value: "2026-12-15" } });
    await waitFor(() => {
      expect(screen.getByText(/no puede ser posterior a «Hasta»/i)).toBeInTheDocument();
    });
    expect(spy).toHaveBeenCalledTimes(llamadasPrevias);
  });
});
