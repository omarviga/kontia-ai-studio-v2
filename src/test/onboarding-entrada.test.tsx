import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  entities: [] as Array<{ id: string; rfc: string; legal_name: string }>,
  cfdiCount: 0,
  confirmedCount: 0,
  accountsCount: 0,
  defaultsCount: 0,
  downloadRequests: [
    {
      id: "req-1",
      direction: "received",
      date_from: "2026-12-01",
      date_to: "2026-12-14",
      status: "completed",
      plan_code: "pyme",
      created_at: "2026-12-14T10:00:00Z",
    },
    {
      id: "req-2",
      direction: "issued",
      date_from: "2026-12-01",
      date_to: "2026-12-14",
      status: "running",
      plan_code: "pyme",
      created_at: "2026-12-14T10:01:00Z",
    },
  ],
}));

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", email: "despacho@ejemplo.mx" },
    activeOrganization: { id: "org-1", name: "Despacho Ejemplo" },
    activeLegalEntity: state.entities[0]
      ? {
          id: state.entities[0].id,
          rfc: state.entities[0].rfc,
          legal_name: state.entities[0].legal_name,
        }
      : null,
    activeRole: "owner",
  }),
}));

vi.mock("@/kontia/services/satOnboarding", () => ({
  loadSatSetup: vi.fn(async () => ({
    needs_setup: false,
    demo_mode: false,
    window: {
      configured: true,
      plan_code: "pyme",
      plan_name: "Plan PyME",
      date_from: "2026-01-01",
      date_to: "2026-12-14",
    },
    entities: state.entities.map((e) => ({
      id: e.id,
      rfc: e.rfc,
      name: e.legal_name,
      credentials: [{ id: "cred-1", type: "fiel" as const, stored: true }],
    })),
  })),
  prepareSatDownload: vi.fn(),
  saveSatCredential: vi.fn(),
  fileToBase64: vi.fn(),
}));

vi.mock("@/kontia/services/contabilidad/aperturaService", () => ({
  buscarAperturaExistente: vi.fn(async () => null),
}));

vi.mock("@/kontia/services/contabilidad/capaDatosCfdi", () => ({
  cargarCfdisUnificados: vi.fn(async () => ({ items: [], total: 0 })),
}));

vi.mock("@/kontia/lib/supabase", () => {
  const makeQuery = (table: string) => {
    const filters: Record<string, unknown> = {};
    const builder: Record<string, unknown> = {
      select: (_cols?: string, _opts?: unknown) => builder,
      eq: (col: string, val: unknown) => {
        filters[col] = val;
        return builder;
      },
      order: () => builder,
      limit: () => builder,
      then: (resolve: (val: unknown) => void) => {
        if (table === "legal_entities") {
          resolve({ data: state.entities, error: null });
          return;
        }
        if (table === "chart_of_accounts") {
          resolve({ count: state.accountsCount, error: null });
          return;
        }
        if (table === "cuenta_por_defecto") {
          resolve({ count: state.defaultsCount, error: null });
          return;
        }
        if (table === "cfdi_documents") {
          const isConfirmed = filters["classification_status"] === "confirmed";
          resolve({
            count: isConfirmed ? state.confirmedCount : state.cfdiCount,
            error: null,
          });
          return;
        }
        if (table === "sat_initial_download_requests") {
          resolve({ data: state.downloadRequests, error: null });
          return;
        }
        resolve({ data: [], count: 0, error: null });
      },
    };
    return builder;
  };

  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "create_onboarding_entity") {
      const nuevo = {
        id: `ent-${state.entities.length + 1}`,
        rfc: String(args["p_rfc"]),
        legal_name: String(args["p_name"]),
      };
      state.entities = [nuevo, ...state.entities];
      return { data: nuevo.id, error: null };
    }
    if (fn === "sat_download_window") {
      return {
        data: {
          configured: true,
          plan_code: "pyme",
          plan_name: "Plan PyME",
          date_from: "2026-01-01",
          date_to: "2026-12-14",
        },
        error: null,
      };
    }
    if (fn === "sat_ultima_descarga") {
      return { data: "2026-12-10", error: null };
    }
    if (fn === "preparar_descarga") {
      return {
        data: {
          desde: args["p_desde"],
          hasta: args["p_hasta"],
          requests: [
            { id: "r1", direction: "issued", status: "awaiting_worker" },
            { id: "r2", direction: "received", status: "awaiting_worker" },
          ],
        },
        error: null,
      };
    }
    return { data: null, error: null };
  });

  const sb = { from: makeQuery, rpc };
  return {
    getSupabase: () => sb,
    supabase: sb,
    supabaseConfig: { url: "https://example.supabase.co" },
    SUPABASE_PUBLISHABLE_KEY: "anon",
  };
});

import OnboardingPage from "@/kontia/pages/OnboardingPage";
import FacturasPage from "@/kontia/pages/FacturasPage";
import { DescargaSatPanel } from "@/kontia/components/facturas/DescargaSatPanel";
import { resumirProgresoDescarga } from "@/kontia/services/contabilidad/descargaSatService";
import { ingerirXmls } from "@/kontia/services/bandejaInteligente/ingestion";
import {
  XMLS_DEMO_INICIALES,
  crearContextoDemoClasificacion,
} from "@/kontia/services/bandejaInteligente/demoClasificacionData";

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Paso 1: Que entrar sea fácil", () => {
  beforeEach(() => {
    localStorage.clear();
    state.entities = [];
    state.cfdiCount = 0;
    state.confirmedCount = 0;
    state.accountsCount = 0;
    state.defaultsCount = 0;
  });

  it("completa el onboarding de punta a punta desde empresa nueva hasta primer CFDI clasificado", async () => {
    const view = renderWithProviders(<OnboardingPage />);

    await waitFor(() => {
      expect(screen.getByText(/0 de 3 hitos completados/i)).toBeTruthy();
    });

    // Alta rápida directa de la empresa nueva
    fireEvent.change(screen.getByLabelText(/RFC \*/i), {
      target: { value: "EKU9003173C9" },
    });
    fireEvent.change(screen.getByLabelText(/Razón social \*/i), {
      target: { value: "Despacho Prueba SA de CV" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Crear empresa y activar/i }));

    await waitFor(() => {
      expect(screen.getByText(/1 de 3 hitos completados/i)).toBeTruthy();
    });
    expect(localStorage.getItem("kontia:activeEntity:org-1")).toBe("ent-1");

    // Simula que el usuario sube su primer CFDI y confirma su clasificación
    state.cfdiCount = 1;
    state.confirmedCount = 1;
    fireEvent.click(screen.getByRole("button", { name: /Actualizar/i }));

    await waitFor(() => {
      expect(screen.getByText(/Ya clasificaste tu primer CFDI/i)).toBeTruthy();
    });
    view.unmount();
  });

  it("muestra período efectivo y progreso en vivo en la descarga SAT", async () => {
    const resumen = resumirProgresoDescarga([
      {
        id: "1",
        direction: "received",
        dateFrom: "2026-12-01",
        dateTo: "2026-12-14",
        status: "completed",
        planCode: "pyme",
        createdAt: "2026-12-14T10:00:00Z",
      },
      {
        id: "2",
        direction: "issued",
        dateFrom: "2026-12-01",
        dateTo: "2026-12-14",
        status: "running",
        planCode: "pyme",
        createdAt: "2026-12-14T10:01:00Z",
      },
    ]);
    expect(resumen.porcentaje).toBe(75);
    expect(resumen.estadoGeneral).toBe("en_proceso");

    renderWithProviders(<DescargaSatPanel organizationId="org-1" legalEntityId="ent-1" />);

    await waitFor(() => {
      expect(screen.getByText(/2026-12-11 → 2026-12-14/i)).toBeTruthy();
    });
    expect(
      screen.getByRole("progressbar", { name: /Progreso de descargas del SAT/i }),
    ).toBeTruthy();
    expect(screen.getByText(/Descargando del SAT…/i)).toBeTruthy();
    expect(screen.getByText(/^Completada$/)).toBeTruthy();
  });

  it("hace obvia la subida manual de XML/ZIP cuando no hay comprobantes en Facturas", async () => {
    state.entities = [{ id: "ent-1", rfc: "EKU9003173C9", legal_name: "Empresa Demo SA" }];
    renderWithProviders(<FacturasPage />);

    await waitFor(() => {
      expect(screen.getByText(/Arrastra aquí tus XML del SAT o un archivo \.ZIP/i)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: /Ocultar importador/i })).toBeTruthy();
  });

  it("siembra reglas reales en el lote demo para clasificar desde el primer minuto", () => {
    const { job, documentos } = ingerirXmls(XMLS_DEMO_INICIALES, {
      tenantId: "demo",
      clasificacion: crearContextoDemoClasificacion(),
    });

    expect(job.failedCount).toBe(0);
    expect(documentos).toHaveLength(5);

    const papeleria = documentos.find((d) => d.uuid.endsWith("0001"))!;
    expect(papeleria.classification.summary.status).toBe("suggested");
    expect(papeleria.classification.summary.satGroupingCode).toBe("601.55");

    const viatico = documentos.find((d) => d.uuid.endsWith("0002"))!;
    expect(viatico.classification.summary.status).toBe("suggested");
    expect(viatico.classification.summary.satGroupingCode).toBe("601.49");

    const genericaPorMemoria = documentos.find((d) => d.uuid.endsWith("0004"))!;
    expect(genericaPorMemoria.classification.summary.status).toBe("suggested");
    expect(genericaPorMemoria.classification.summary.satGroupingCode).toBe("601.55");

    const ingresoEmitido = documentos.find((d) => d.uuid.endsWith("0005"))!;
    expect(ingresoEmitido.classification.summary.status).toBe("suggested");
    expect(ingresoEmitido.classification.summary.satGroupingCode).toBe("401.02");
  });
});
