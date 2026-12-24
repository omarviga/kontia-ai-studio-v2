import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SatOnboardingGate } from "@/kontia/components/SatOnboardingGate";

const authState = vi.hoisted(() => ({
  loading: false,
  isKontiaAdmin: false,
  activeOrganization: { id: "org-1", name: "Comercio Demo" } as {
    id: string;
    name: string;
  } | null,
  membershipsError: null as string | null,
  signOut: vi.fn(),
}));

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => authState,
}));

function renderGate() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/panel" element={<div>Consola comercial</div>} />
          <Route element={<SatOnboardingGate />}>
            <Route
              path="/"
              element={
                <div>
                  <p>Pulso de negocio</p>
                  <h1>Inicio</h1>
                </div>
              }
            />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Entrada post-login a Pulso de negocio", () => {
  beforeEach(() => {
    authState.loading = false;
    authState.isKontiaAdmin = false;
    authState.activeOrganization = { id: "org-1", name: "Comercio Demo" };
    authState.membershipsError = null;
    authState.signOut.mockReset();
  });

  it("permite entrar directo al tablero sin mostrar el muro de conexión SAT", () => {
    renderGate();

    expect(screen.getByText("Pulso de negocio")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Inicio" })).toBeInTheDocument();
    expect(screen.queryByText(/Conecta el SAT o explora con datos de prueba/i)).toBeNull();
  });

  it("muestra estado de carga mientras se resuelve la sesión", () => {
    authState.loading = true;
    renderGate();

    expect(screen.getByRole("status")).toHaveTextContent(/Cargando tu acceso/i);
  });

  it("bloquea si el usuario aún no tiene organización asignada", () => {
    authState.activeOrganization = null;
    renderGate();

    expect(
      screen.getByRole("heading", {
        name: /Tu acceso necesita una organización asignada/i,
      }),
    ).toBeInTheDocument();
  });

  it("redirige a /panel si es kontia_admin sin organización asignada", () => {
    authState.activeOrganization = null;
    authState.isKontiaAdmin = true;
    renderGate();

    expect(screen.getByText("Consola comercial")).toBeInTheDocument();
  });
});
