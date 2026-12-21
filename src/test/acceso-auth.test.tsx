import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { moduloDeRuta } from "@/kontia/services/permisos";

const mockGetUser = vi.fn();
const mockFrom = vi.fn();
const mockGetSession = vi.fn();
const mockOnAuthStateChange = vi.fn();
const mockSignOut = vi.fn();
const mockGetAal = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: mockGetUser,
      getSession: mockGetSession,
      onAuthStateChange: mockOnAuthStateChange,
      signOut: mockSignOut,
      mfa: { getAuthenticatorAssuranceLevel: mockGetAal },
    },
    from: mockFrom,
  }),
}));

vi.mock("@/kontia/lib/supabase", () => ({
  supabaseConfig: { url: "https://example.supabase.co", isConfigured: true, missing: [] },
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      mfa: { getAuthenticatorAssuranceLevel: (...args: unknown[]) => mockGetAal(...args) },
    },
    from: (...args: unknown[]) => mockFrom(...args),
  },
  getSupabase: () => ({
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      mfa: { getAuthenticatorAssuranceLevel: (...args: unknown[]) => mockGetAal(...args) },
    },
    from: (...args: unknown[]) => mockFrom(...args),
  }),
}));

vi.mock("@/kontia/services/permisos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/permisos")>();
  return {
    ...actual,
    cargarPermisosMiembro: vi.fn(async () => []),
    cargarPermisosEntidad: vi.fn(async () => []),
  };
});

import { AuthProvider, useAuth } from "@/kontia/contexts/AuthContext";
import { ProtectedRoute } from "@/kontia/components/ProtectedRoute";
import {
  manejarPeticionReglasDeducibilidad,
  reiniciarReglasDeducibilidadParaTests,
} from "@/kontia/server/deducibilidadReglasApi";

function makeChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    maybeSingle: async () => result,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  return chain;
}

describe("Controles de acceso y autenticación", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    reiniciarReglasDeducibilidadParaTests();
    vi.clearAllMocks();
    mockSignOut.mockResolvedValue({ error: null });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    mockFrom.mockImplementation(() => makeChain({ data: [], error: null }));
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it("clasifica /clientes/:entityId/configuracion dentro del módulo configuracion", () => {
    expect(moduloDeRuta("/clientes/ent-123/configuracion")).toBe("configuracion");
    expect(moduloDeRuta("/clientes/ent-123/configuracion?tab=deducibilidad")).toBe("configuracion");
    expect(moduloDeRuta("/clientes/nuevo")).toBe("cobranza");
  });

  it("exige autenticación (401) antes de validar payload en POST de reglas de deducibilidad", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_test";

    const res = await manejarPeticionReglasDeducibilidad(
      new Request("http://localhost/api/sat/deducibilidad-reglas/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: "org-1",
          legalEntityId: "ent-1",
          reglas: [
            {
              nombre: "Inválida",
              criterioTipo: "rfc_emisor",
              criterioValor: "MAL",
              accion: "NO_DEDUCTIBLE",
            },
          ],
        }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("bloquea escritura (403) si la membresía no tiene rol válido o tiene can_edit=false para la empresa", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_PUBLISHABLE_KEY"] = "sb_publishable_test";
    mockGetUser.mockResolvedValue({ data: { user: { id: "usr-1" } }, error: null });

    // Caso 1: membresía con role null/vacío (fail-closed)
    mockFrom.mockImplementation((table: string) => {
      if (table === "memberships") {
        return makeChain({ data: { id: "mem-1", role: "" }, error: null });
      }
      return makeChain({ data: null, error: null });
    });

    const resSinRol = await manejarPeticionReglasDeducibilidad(
      new Request("http://localhost/api/sat/deducibilidad-reglas/config", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-valido",
        },
        body: JSON.stringify({ organizationId: "org-1", legalEntityId: "ent-1", reglas: [] }),
      }),
    );
    expect(resSinRol.status).toBe(403);

    // Caso 2: rol válido pero permiso explícito can_edit: false sobre la empresa cliente
    mockFrom.mockImplementation((table: string) => {
      if (table === "memberships") {
        return makeChain({ data: { id: "mem-1", role: "accountant" }, error: null });
      }
      if (table === "membership_entity_permissions") {
        return makeChain({ data: { can_view: true, can_edit: false }, error: null });
      }
      if (table === "legal_entities") {
        return makeChain({ data: { id: "ent-1" }, error: null });
      }
      return makeChain({ data: null, error: null });
    });

    const resEntidadSoloLectura = await manejarPeticionReglasDeducibilidad(
      new Request("http://localhost/api/sat/deducibilidad-reglas/config", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token-valido",
        },
        body: JSON.stringify({ organizationId: "org-1", legalEntityId: "ent-1", reglas: [] }),
      }),
    );
    expect(resEntidadSoloLectura.status).toBe(403);
  });

  it("redirige a /mfa cuando la sesión está en AAL1 con factor verificado y limpia mfaRequired al cerrar sesión", async () => {
    mockGetSession.mockResolvedValue({
      data: {
        session: {
          user: { id: "usr-mfa", email: "user@despacho.mx", app_metadata: {} },
        },
      },
    });
    mockGetAal.mockResolvedValue({
      data: { currentLevel: "aal1", nextLevel: "aal2" },
      error: null,
    });
    mockFrom.mockImplementation((table: string) => {
      if (table === "memberships") {
        return makeChain({
          data: [
            {
              id: "mem-1",
              organization_id: "org-1",
              user_id: "usr-mfa",
              role: "owner",
              status: "active",
              created_at: "2026-01-01T00:00:00Z",
              organization: {
                id: "org-1",
                name: "Despacho",
                plan_tier: "pro",
                created_at: "2026-01-01T00:00:00Z",
              },
            },
          ],
          error: null,
        });
      }
      return makeChain({ data: [], error: null });
    });

    let signOutFn: (() => Promise<void>) | null = null;
    let mfaFlag = false;

    function MfaScreen() {
      const auth = useAuth();
      signOutFn = auth.signOut;
      mfaFlag = auth.mfaRequired;
      return <div>Pantalla MFA</div>;
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <AuthProvider>
          <Routes>
            <Route path="/mfa" element={<MfaScreen />} />
            <Route element={<ProtectedRoute />}>
              <Route path="/" element={<div>Workspace protegido</div>} />
            </Route>
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );

    await screen.findByText("Pantalla MFA");
    expect(mockGetAal).toHaveBeenCalledTimes(1);
    expect(mfaFlag).toBe(true);

    await act(async () => {
      await signOutFn?.();
    });

    await waitFor(() => {
      expect(mfaFlag).toBe(false);
    });
  });
});
