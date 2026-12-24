import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import {
  clasificarErrorPortal,
  construirVistaPortal,
  esOrigenDesarrollo,
  generarTokenPortal,
  guardarOrigenPublicoPortal,
  hashTokenPortal,
  leerOrigenPublicoPortal,
  normalizarOrigenPublicoPortal,
  normalizarPayloadPortal,
  tiempoRestanteEtiqueta,
  urlMailtoPortal,
  urlWhatsAppPortal,
  type PortalPayload,
} from "@/kontia/services/portalCompartido";

const rpcMock = vi.fn();

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({ rpc: (...args: unknown[]) => rpcMock(...args) }),
}));

import PortalPublicoPage from "@/kontia/pages/PortalPublicoPage";
import { PortalCompartidoPanel } from "@/kontia/components/PortalCompartidoPanel";

function crearPayloadRaw(override: Record<string, unknown> = {}) {
  return {
    version: 1,
    empresa: { nombre: "COMERCIALIZADORA DEMO SA DE CV" },
    corte: "2026-12-22",
    periodo: "2026-11",
    bancos: { saldo: 250000, cuentas: 2 },
    cxc: {
      total: 100000,
      facturas: 4,
      vencidas: 1,
      monto_vencido: 25000,
      buckets: { "0_30": 75000, "31_60": 25000, "61_90": 0, "90_plus": 0 },
    },
    cxp: { total: 40000, facturas: 2 },
    ventas: 300000,
    compras: 180000,
    resultado: 120000,
    serie: [
      { mes: "2026-10", entradas: 200000, salidas: 120000, neto: 80000 },
      { mes: "2026-11", entradas: 300000, salidas: 180000, neto: 120000 },
    ],
    impuestos: { iva: 19200, isr: 14500, periodo: "2026-11", fuente: "obligaciones" },
    // Campo extra que NUNCA debe pasar la lista blanca
    rfc_secreto: "XAXX010101000",
    ...override,
  };
}

describe("portalCompartido — seguridad y utilidades", () => {
  it("genera token base64url de 43 chars y su hash SHA-256 hex de 64 chars", async () => {
    const token = generarTokenPortal();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hash = await hashTokenPortal(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    await expect(hashTokenPortal("corto")).rejects.toThrow(/formato esperado/i);
  });

  it("descarta campos no permitidos mediante lista blanca", () => {
    const limpio = normalizarPayloadPortal(crearPayloadRaw()) as PortalPayload &
      Record<string, unknown>;
    expect(limpio["rfc_secreto"]).toBeUndefined();
    expect(limpio.resultado).toBe(120000);
    expect(limpio.bancos.saldo).toBe(250000);
  });

  it("formatea tiempo restante en horas, días o expirado", () => {
    const ahora = "2026-12-22T12:00:00Z";
    expect(tiempoRestanteEtiqueta("2026-12-22T18:00:00Z", ahora)).toBe("Expira en 6 h");
    expect(tiempoRestanteEtiqueta("2026-12-23T18:00:00Z", ahora)).toBe("Expira en 2 días");
    expect(tiempoRestanteEtiqueta("2026-12-21T12:00:00Z", ahora)).toBe("Expirado");
  });

  it("detecta orígenes de vista previa / desarrollo", () => {
    expect(esOrigenDesarrollo("https://ais-dev-abc.us-west1.run.app/portal/x")).toBe(true);
    expect(esOrigenDesarrollo("http://localhost:3000/portal/x")).toBe(true);
    expect(esOrigenDesarrollo("https://ais-pre-abc.us-west1.run.app/portal/x")).toBe(false);
    expect(esOrigenDesarrollo("https://app.kontia.mx/portal/x")).toBe(false);
  });

  it("clasifica errores de enlace de forma amigable", () => {
    expect(clasificarErrorPortal(new Error("Este enlace fue revocado.")).tipo).toBe("revocado");
    expect(clasificarErrorPortal(new Error("Este enlace expiró.")).tipo).toBe("expirado");
    expect(clasificarErrorPortal(new Error("Enlace inválido.")).tipo).toBe("invalido");
    expect(clasificarErrorPortal(new Error("Failed to fetch")).tipo).toBe("red");
  });

  it("calcula vista ejecutiva con resultado, margen %, liquidez y totales 6m", () => {
    const payload = normalizarPayloadPortal(crearPayloadRaw());
    const vista = construirVistaPortal(payload);
    expect(vista.tarjetas.resultado).toBe(120000);
    expect(vista.tarjetas.margen.margenPct).toBe(40);
    expect(vista.tarjetas.flujo.nivel).toBe("holgado");
    expect(vista.totalesSerie).toEqual({
      ingresos: 500000,
      gastos: 300000,
      neto: 200000,
      tieneMovimientos: true,
    });
  });

  it("construye enlaces de compartir para WhatsApp y correo", () => {
    const wa = urlWhatsAppPortal({
      empresa: "Demo SA",
      url: "https://app.kontia.mx/portal/abc",
    });
    expect(wa).toContain("https://wa.me/?text=");
    expect(wa).toContain(encodeURIComponent("https://app.kontia.mx/portal/abc"));

    const mail = urlMailtoPortal({
      empresa: "Demo SA",
      url: "https://app.kontia.mx/portal/abc",
    });
    expect(mail).toContain("mailto:?subject=");
    expect(mail).toContain(encodeURIComponent("https://app.kontia.mx/portal/abc"));
  });

  it("valida y persiste el dominio público personalizado solo para http/https", () => {
    localStorage.clear();
    expect(normalizarOrigenPublicoPortal("https://app.kontia.mx/ruta/extra/")).toBe(
      "https://app.kontia.mx",
    );
    expect(normalizarOrigenPublicoPortal("javascript:alert(1)")).toBeNull();
    expect(normalizarOrigenPublicoPortal("app.kontia.mx")).toBeNull();

    expect(guardarOrigenPublicoPortal("org-url", "https://portal.cliente.mx/tablero")).toBe(
      "https://portal.cliente.mx",
    );
    expect(leerOrigenPublicoPortal("org-url")).toBe("https://portal.cliente.mx");
    expect(() => guardarOrigenPublicoPortal("org-url", "data:text/html,hi")).toThrow(/URL válida/i);
    expect(guardarOrigenPublicoPortal("org-url", "")).toBeNull();
    expect(leerOrigenPublicoPortal("org-url")).toBeNull();
  });
});

describe("PortalPublicoPage", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it("muestra KPIs ejecutivos, semáforo de liquidez, tabla de antigüedad y meta de privacidad", async () => {
    const token = generarTokenPortal();
    rpcMock.mockResolvedValue({ data: crearPayloadRaw(), error: null });

    render(
      <MemoryRouter initialEntries={[`/portal/${token}`]}>
        <Routes>
          <Route path="/portal/:token" element={<PortalPublicoPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Liquidez holgada")).toBeInTheDocument();
    });

    expect(screen.getByText("Saldo en bancos")).toBeInTheDocument();
    expect(screen.getByText("Resultado del período")).toBeInTheDocument();
    expect(screen.getByText(/Margen operativo 40%/i)).toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: /Desglose de antigüedad de cartera/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Imprimir o guardar/i })).toBeInTheDocument();
    expect(document.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe(
      "no-referrer",
    );
    expect(document.querySelector('meta[name="robots"]')?.getAttribute("content")).toContain(
      "noindex",
    );
  });

  it("oculta Imprimir / PDF y muestra mensaje claro cuando el enlace fue revocado", async () => {
    const token = generarTokenPortal();
    rpcMock.mockResolvedValue({
      data: null,
      error: { message: "Este enlace fue revocado." },
    });

    render(
      <MemoryRouter initialEntries={[`/portal/${token}`]}>
        <Routes>
          <Route path="/portal/:token" element={<PortalPublicoPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText("Este enlace fue revocado")).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: /Imprimir o guardar/i })).toBeNull();
  });

  it("muestra estado vacío cuando no hay movimientos bancarios en los últimos 6 meses", async () => {
    const token = generarTokenPortal();
    rpcMock.mockResolvedValue({
      data: crearPayloadRaw({ serie: [] }),
      error: null,
    });

    render(
      <MemoryRouter initialEntries={[`/portal/${token}`]}>
        <Routes>
          <Route path="/portal/:token" element={<PortalPublicoPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Aún no hay movimientos bancarios registrados en los últimos 6 meses/i),
      ).toBeInTheDocument();
    });
  });
});

describe("PortalCompartidoPanel", () => {
  beforeEach(() => {
    rpcMock.mockReset();
  });

  it("lista enlaces activos, permite elegir vigencia, generar con WhatsApp/correo y revocar", async () => {
    const futuro = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const pasado = new Date(Date.now() - 2 * 86_400_000).toISOString();

    rpcMock.mockImplementation(async (fn: string, args: Record<string, unknown>) => {
      if (fn === "list_shared_dashboards") {
        return {
          data: [
            {
              id: "link-activo-1",
              created_at: "2026-12-20T12:00:00Z",
              expires_at: futuro,
              revoked_at: null,
              last_viewed_at: null,
            },
            {
              id: "link-viejo-1",
              created_at: "2026-12-01T12:00:00Z",
              expires_at: pasado,
              revoked_at: null,
              last_viewed_at: "2026-12-02T15:00:00Z",
            },
          ],
          error: null,
        };
      }
      if (fn === "create_shared_dashboard") {
        return {
          data: {
            id: "link-nuevo-2",
            expires_at: new Date(Date.now() + Number(args["p_dias"]) * 86_400_000).toISOString(),
            dias: args["p_dias"],
          },
          error: null,
        };
      }
      if (fn === "revoke_shared_dashboard") {
        return { data: null, error: null };
      }
      return { data: null, error: null };
    });

    render(
      <PortalCompartidoPanel
        organizationId="org-1"
        legalEntityId="ent-1"
        empresaNombre="Empresa Demo"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/Enlaces activos \(1\)/i)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Vigencia del enlace"), {
      target: { value: "15" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Generar enlace" }));

    await waitFor(() => {
      expect(screen.getByText("Nuevo enlace activo")).toBeInTheDocument();
    });
    expect(rpcMock).toHaveBeenCalledWith(
      "create_shared_dashboard",
      expect.objectContaining({ p_dias: 15 }),
    );
    expect(screen.getByRole("link", { name: /WhatsApp/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Correo/i })).toBeInTheDocument();
    expect(
      screen.getByText(/Este enlace apunta a un entorno de vista previa/i),
    ).toBeInTheDocument();

    // Expandir historial
    fireEvent.click(screen.getByRole("button", { name: /Ver enlaces expirados o revocados/i }));
    expect(screen.getByText("Expirado")).toBeInTheDocument();

    // Revocar enlace desde la lista
    const botonesRevocar = screen.getAllByRole("button", { name: "Revocar" });
    const primero = botonesRevocar[0];
    if (!primero) throw new Error("Falta botón Revocar");
    fireEvent.click(primero);
    await waitFor(() => {
      expect(rpcMock).toHaveBeenCalledWith("revoke_shared_dashboard", { p_id: "link-nuevo-2" });
    });
  });

  it("permite configurar un dominio público personalizado y lo usa al generar enlaces", async () => {
    localStorage.clear();
    rpcMock.mockImplementation(async (fn: string) => {
      if (fn === "list_shared_dashboards") return { data: [], error: null };
      if (fn === "create_shared_dashboard") {
        return {
          data: {
            id: "link-prod-1",
            expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
            dias: 7,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    render(
      <PortalCompartidoPanel
        organizationId="org-custom"
        legalEntityId="ent-1"
        empresaNombre="Empresa Prod"
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/No hay enlaces activos/i)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Configurar dominio" }));
    const input = screen.getByLabelText("Dominio público para enlaces del portal");

    // Rechaza esquema inseguro
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar dominio" }));
    expect(screen.getByRole("alert")).toHaveTextContent(/URL válida/i);

    // Guarda dominio HTTPS válido
    fireEvent.change(input, { target: { value: "https://portal.kontia.mx/subruta" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar dominio" }));
    expect(screen.getByText("Personalizado")).toBeInTheDocument();
    expect(screen.getByText("https://portal.kontia.mx")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Generar enlace" }));
    await waitFor(() => {
      expect(screen.getByText("Nuevo enlace activo")).toBeInTheDocument();
    });

    const enlaceInput = screen.getByLabelText("Enlace del portal del dueño") as HTMLInputElement;
    expect(enlaceInput.value.startsWith("https://portal.kontia.mx/portal/")).toBe(true);
    expect(
      screen.queryByText(/Este enlace apunta a un entorno de vista previa/i),
    ).not.toBeInTheDocument();
  });
});
