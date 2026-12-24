import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlujoDiarioBar } from "@/kontia/components/layout/FlujoDiarioBar";
import {
  buscarEntidadesPorTexto,
  buscarModulosYSubmodulos,
  resolverPasoActivo,
} from "@/kontia/lib/navegacionOperativa";
import CentroOperacionesPage from "@/kontia/pages/CentroOperacionesPage";
import TableroHubPage from "@/kontia/pages/TableroHubPage";

const mockNavigate = vi.fn();
const mockSetActiveLegalEntity = vi.fn();
const mockCargarCentroOperaciones = vi.fn();
const mockEntitiesState = vi.hoisted(() => ({
  entities: [
    { id: "ent-1", rfc: "HRA811221Q94", legal_name: "Herramientas del Norte SA" },
    { id: "ent-2", rfc: "COM990101AB1", legal_name: "Comercializadora Bajío SC" },
  ],
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => ({
    activeOrganization: { id: "org-despacho", name: "Despacho Contable MX" },
    activeLegalEntityId: "ent-1",
    setActiveLegalEntity: mockSetActiveLegalEntity,
    activeRole: "accountant",
    user: { id: "usr-1", email: "contador@despacho.mx" },
    canView: () => true,
    canAccessEntity: () => true,
  }),
}));

vi.mock("@/kontia/hooks/useActiveEntity", async () => {
  const actual = await vi.importActual<typeof import("@/kontia/hooks/useActiveEntity")>(
    "@/kontia/hooks/useActiveEntity",
  );
  return {
    ...actual,
    useActiveEntity: () => ({
      entities: mockEntitiesState.entities,
      entityId: mockEntitiesState.entities[0]?.id ?? null,
      setEntityId: vi.fn(),
      cargando: false,
      error: null,
    }),
  };
});

vi.mock("@/kontia/services/contabilidad/centroOperacionesService", async () => {
  const actual = await vi.importActual<
    typeof import("@/kontia/services/contabilidad/centroOperacionesService")
  >("@/kontia/services/contabilidad/centroOperacionesService");
  return {
    ...actual,
    cargarCentroOperaciones: (...args: unknown[]) => mockCargarCentroOperaciones(...args),
  };
});

vi.mock("@/kontia/pages/DashboardPage", () => ({
  DashboardPage: () => <div data-testid="mock-dashboard">Resumen individual</div>,
}));

vi.mock("@/kontia/pages/InteligenciaPage", () => ({
  default: () => <div data-testid="mock-inteligencia">Inteligencia financiera</div>,
}));

describe("Navegación operativa y flujo multiempresa del despacho", () => {
  beforeEach(() => {
    mockNavigate.mockReset();
    mockSetActiveLegalEntity.mockReset();
    mockCargarCentroOperaciones.mockReset();
    mockEntitiesState.entities = [
      { id: "ent-1", rfc: "HRA811221Q94", legal_name: "Herramientas del Norte SA" },
      { id: "ent-2", rfc: "COM990101AB1", legal_name: "Comercializadora Bajío SC" },
    ];
  });

  it("buscarModulosYSubmodulos encuentra submódulos profundos (DIOT, Paquete SAT) y respeta rol contable", () => {
    const menu = [{ to: "/facturas", label: "Facturas y CFDI", aliases: ["xml"] }];

    const conPermiso = buscarModulosYSubmodulos("diot", menu, true);
    expect(conPermiso.some((m) => m.to === "/declaraciones")).toBe(true);

    const paquete = buscarModulosYSubmodulos("paquete mensual", menu, true);
    expect(paquete.some((m) => m.to === "/contabilidad/cierre?tab=paquete")).toBe(true);

    const sinPermisoContable = buscarModulosYSubmodulos("paquete mensual", menu, false);
    expect(sinPermisoContable).toHaveLength(0);
  });

  it("buscarEntidadesPorTexto localiza clientes por RFC o razón social sin importar acentos", () => {
    expect(buscarEntidadesPorTexto("bajio", mockEntitiesState.entities)).toHaveLength(1);
    expect(buscarEntidadesPorTexto("HRA811221", mockEntitiesState.entities)[0]?.id).toBe("ent-1");
  });

  it("resolverPasoActivo identifica los 4 pasos del ciclo mensual", () => {
    expect(resolverPasoActivo("/facturas")).toBe("comprobantes");
    expect(resolverPasoActivo("/conciliacion")).toBe("conciliacion");
    expect(resolverPasoActivo("/declaraciones")).toBe("impuestos");
    expect(resolverPasoActivo("/contabilidad/cierre")).toBe("cierre");
    expect(resolverPasoActivo("/configuracion/empresas")).toBeNull();
  });

  it("FlujoDiarioBar muestra los 4 pasos, RFC activo y acceso rápido multiempresa", () => {
    render(
      <MemoryRouter initialEntries={["/conciliacion"]}>
        <FlujoDiarioBar
          entidadActiva={{
            id: "ent-1",
            rfc: "HRA811221Q94",
            legal_name: "Herramientas del Norte SA",
          }}
          totalEmpresas={4}
        />
      </MemoryRouter>,
    );

    expect(screen.getByText("Comprobantes y bancos")).toBeInTheDocument();
    expect(screen.getByText("Conciliar")).toBeInTheDocument();
    expect(screen.getByText("Impuestos y DIOT")).toBeInTheDocument();
    expect(screen.getByText("Cierre y Paquete SAT")).toBeInTheDocument();
    expect(screen.getByText("HRA811221Q94")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Clientes \(4\)/i })).toHaveAttribute(
      "href",
      "/?tab=empresas",
    );
  });

  it("FlujoDiarioBar se oculta en pantallas de configuración", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/configuracion/empresas"]}>
        <FlujoDiarioBar
          entidadActiva={{
            id: "ent-1",
            rfc: "HRA811221Q94",
            legal_name: "Herramientas del Norte SA",
          }}
          totalEmpresas={2}
        />
      </MemoryRouter>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("CentroOperacionesPage filtra por RFC/estado y sincroniza la empresa activa al pulsar un acceso en 1 clic", async () => {
    mockCargarCentroOperaciones.mockResolvedValue({
      total: 2,
      alCorriente: 1,
      conPendientes: 1,
      avance: 50,
      empresas: [
        {
          entityId: "ent-1",
          nombre: "Herramientas del Norte SA",
          rfc: "HRA811221Q94",
          cfdiTotal: 45,
          cfdiSinClasificar: 3,
          polizasBorrador: 2,
          polizasContabilizadas: 40,
          bancoPendiente: 6,
          obligacionesPendientes: 1,
        },
        {
          entityId: "ent-2",
          nombre: "Comercializadora Bajío SC",
          rfc: "COM990101AB1",
          cfdiTotal: 12,
          cfdiSinClasificar: 0,
          polizasBorrador: 0,
          polizasContabilizadas: 12,
          bancoPendiente: 0,
          obligacionesPendientes: 0,
        },
      ],
    });

    render(
      <MemoryRouter>
        <CentroOperacionesPage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText("HRA811221Q94")).toBeInTheDocument());

    // Filtro por estado: "Al corriente" deja solo Comercializadora Bajío SC
    fireEvent.click(screen.getByRole("button", { name: "Al corriente" }));
    expect(screen.queryByText("HRA811221Q94")).toBeNull();
    expect(screen.getByText("COM990101AB1")).toBeInTheDocument();

    // Regresar a Todas y filtrar por RFC
    fireEvent.click(screen.getByRole("button", { name: "Todas" }));
    fireEvent.change(screen.getByLabelText("Filtrar empresas por nombre o RFC"), {
      target: { value: "HRA811" },
    });
    expect(screen.getByText("HRA811221Q94")).toBeInTheDocument();
    expect(screen.queryByText("COM990101AB1")).toBeNull();

    // Botón directo "Paquete SAT" sincroniza la entidad activa y navega en 1 clic
    fireEvent.click(screen.getByRole("button", { name: "Paquete SAT" }));
    expect(mockSetActiveLegalEntity).toHaveBeenCalledWith("ent-1");
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.stringMatching(/^\/contabilidad\/cierre\?tab=paquete&entidad=ent-1&mes=/),
    );
  });

  it("TableroHubPage inicia en vista Por empresa cuando el despacho tiene múltiples RFCs y en Resumen si es una sola empresa", async () => {
    mockCargarCentroOperaciones.mockResolvedValue({
      total: 2,
      alCorriente: 2,
      conPendientes: 0,
      avance: 100,
      empresas: [],
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<TableroHubPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("tab", { name: /Por empresa \(2\)/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    unmount();

    mockEntitiesState.entities = [
      { id: "ent-1", rfc: "HRA811221Q94", legal_name: "Herramientas del Norte SA" },
    ];
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<TableroHubPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByRole("tab", { name: "Resumen" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("mock-dashboard")).toBeInTheDocument();
  });
});
