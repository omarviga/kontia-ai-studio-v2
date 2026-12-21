import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FacturaDrawer } from "@/kontia/components/facturas/FacturaDrawer";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";
import {
  agruparSugeridosParaConfirmacionMasiva,
  type CandidatoConfirmacionMasiva,
} from "@/kontia/services/contabilidad/confirmacionMasiva";
import { evaluarEscudoFiscalPuro } from "@/kontia/services/fiscal/escudoFiscalDrawer";
import { clasificarConcepto, type NormalizedConcept } from "@/kontia/services/motorClasificacion";
import type { SatGroup } from "@/kontia/services/satGroupingCatalog";
import { evaluar69B } from "@/kontia/shared69b/listas69b";
import BandejaInteligentePage from "@/kontia/pages/BandejaInteligentePage";

const SAT_GROUPS: SatGroup[] = [
  {
    code: "601.55",
    name: "Papelería y artículos de oficina",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.72",
    name: "Fletes y acarreos",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "602.56",
    name: "Fletes y acarreos de venta",
    level: 2,
    parentCode: "602",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "601.56",
    name: "Mantenimiento y conservación",
    level: 2,
    parentCode: "601",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
  {
    code: "160.01",
    name: "Otros activos fijos",
    level: 2,
    parentCode: "160",
    isPostable: true,
    nature: "deudora",
    releaseVersion: "2026-01",
  },
];

const mockState = vi.hoisted(() => ({
  rfc69b: "EFOS010101AAA",
  repCount: 0,
  clasificarMode: "shadow" as "shadow" | "suggested",
}));

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-1", email: "contador@despacho.mx" },
    activeOrganization: { id: "org-1", name: "Despacho Fiscal" },
    activeLegalEntity: {
      id: "ent-1",
      rfc: "EKU9003173C9",
      legal_name: "Escuela Kemper Urgate SA de CV",
    },
    activeRole: "owner",
  }),
}));

vi.mock("@/kontia/lib/supabase", () => {
  const from = vi.fn((table: string) => {
    if (table === "sat_listas_69b") {
      return {
        select: () => ({
          in: async (_col: string, rfcs: string[]) => ({
            data: rfcs.includes(mockState.rfc69b)
              ? [
                  {
                    rfc: mockState.rfc69b,
                    nombre_contribuyente: "Facturera Simulada SA",
                    lista_type: "definitivo",
                    fecha_publicacion: "2026-06-15",
                    oficio_global: "500-05-2026-100",
                  },
                ]
              : [],
            error: null,
          }),
        }),
      };
    }
    if (table === "payment_complement_documents") {
      const chain = {
        eq: async () => ({ count: mockState.repCount, error: null }),
        in: async () => ({ data: [], error: null }),
      };
      return {
        select: () => chain,
      };
    }
    return {
      select: () => ({
        eq: () => ({
          order: async () => ({ data: [], error: null }),
        }),
        in: async () => ({ data: [], error: null }),
      }),
    };
  });

  const sb = {
    from,
    auth: {
      getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }),
    },
  };
  return {
    supabase: sb,
    getSupabase: () => sb,
  };
});

vi.mock("@/kontia/services/contabilidad/clasificacionCfdi", () => ({
  clasificarCfdi: vi.fn(async () => {
    const satGroup = SAT_GROUPS[0]!;
    if (mockState.clasificarMode === "shadow") {
      return {
        classification: {
          status: "review" as const,
          confidence: 0.6,
          satGroup,
          businessContext: "gasto_general" as const,
          targetSubmodule: "gastos" as const,
          suggestionOrigin: "seed_catalog" as const,
          isShadow: true,
          hierarchy: { segment: "14", family: "1411", class: "141115" },
          ambiguousCandidates: [],
          reasons: ["Modo sombra: sugerencia orientativa del catálogo semilla SAT."],
          rulesApplied: [],
        },
        concepts: [
          {
            numero: 1,
            code: "14111500",
            status: "review",
            confidence: 0.6,
            satGroup: satGroup.code,
            satGroupName: satGroup.name,
            businessContext: "gasto_general" as const,
            targetSubmodule: "gastos" as const,
            isShadow: true,
          },
        ],
      };
    }
    return {
      classification: {
        status: "suggested" as const,
        confidence: 0.9,
        satGroup,
        businessContext: "gasto_general" as const,
        targetSubmodule: "gastos" as const,
        suggestionOrigin: "supplier_rule" as const,
        isShadow: false,
        hierarchy: { segment: "14", family: "1411", class: "141115" },
        ambiguousCandidates: [],
        reasons: ["Regla firme de proveedor."],
        rulesApplied: [],
      },
      concepts: [],
    };
  }),
  cargarSatGroups: vi.fn(async () => SAT_GROUPS),
  confirmarClasificacion: vi.fn(async () => ({
    aplicado: true,
    aprendida: true,
    detalle: "regla guardada",
  })),
  rechazarClasificacion: vi.fn(async () => undefined),
}));

vi.mock("@/kontia/services/bandejaInteligente/bandejaDfnService", () => ({
  listarDfnResumen: vi.fn(async () => []),
  cargarDfnDetalle: vi.fn(async () => null),
  chequearViaticoDeDfn: vi.fn(() => ({
    deducible: 0,
    exceso: 0,
    bloqueado: false,
    revision: false,
    motivos: [],
  })),
}));

function crearCfdiPrueba(overrides: Partial<CfdiUnificado> = {}): CfdiUnificado {
  return {
    uuid: "11111111-1111-4111-8111-111111111111",
    id: "cfdi-1",
    cfdiType: "I",
    origen: "xml",
    tieneXml: true,
    xmlHash: "hash-1",
    cancelado: false,
    sustituidoPor: null,
    fecha: "2026-12-10T10:00:00",
    emisor: { rfc: "EFOS010101AAA", nombre: "Facturera Simulada SA" },
    receptor: { rfc: "EKU9003173C9", nombre: "Escuela Kemper" },
    moneda: "MXN",
    tipoCambio: 1,
    subtotal: 3000,
    total: 3480,
    impuestos: {
      trasladados: { iva: 480, ieps: 0 },
      retenidos: { isr: 0, iva: 0 },
    },
    conceptos: [
      {
        numero: 1,
        claveProdServ: "14111500",
        descripcion: "Material de oficina",
        importe: 3000,
        iva: 480,
        descuento: 0,
        contable: { cuentaId: null, deducible: null, contabilizado: false },
        fiscal: { naturaleza: "bien", estado: "ok", retenciones: [], conHallazgo: false },
      },
    ],
    estadoCierre: {
      uuid: "11111111-1111-4111-8111-111111111111",
      operativo: "clasificado",
      contable: "sin_poliza",
      fiscal: "pendiente_validacion",
    },
    hallazgosFiscales: [],
    emisorRegimen: "601",
    receptorRegimen: "601",
    paymentMethod: "PPD",
    paymentForm: "01",
    ...overrides,
  };
}

function crearCandidatoBase(
  overrides: Partial<CandidatoConfirmacionMasiva> = {},
): CandidatoConfirmacionMasiva {
  return {
    id: "doc-1",
    uuid: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    direccion: "recibida",
    counterpartyRfc: "PROV010101AAA",
    counterpartyName: "Proveedor Cumplido SA",
    issueDate: "2026-12-01",
    total: 1500,
    currency: "MXN",
    cfdiType: "I",
    paymentForm: "03",
    paymentMethod: "PUE",
    cancelado: false,
    yaConfirmado: false,
    clasesDistintasCount: 1,
    status: "suggested",
    confidence: 0.9,
    suggestionOrigin: "supplier_rule",
    isShadow: false,
    satGroupingCode: "601.55",
    satGroupName: "Papelería y artículos de oficina",
    businessContext: "gasto_general",
    targetSubmodule: "gastos",
    riesgo69b: null,
    ppdSinRep: false,
    ...overrides,
  };
}

describe("Paso 2 — Catálogo semilla modo sombra, escudo fiscal y confirmación masiva", () => {
  beforeEach(() => {
    mockState.rfc69b = "EFOS010101AAA";
    mockState.repCount = 0;
    mockState.clasificarMode = "shadow";
  });

  it("ejecuta catálogo semilla en modo sombra (review, isShadow=true, <=60%) y corrige códigos Anexo 24", () => {
    const concepto = (partial: Partial<NormalizedConcept>): NormalizedConcept => ({
      productServiceCode: "78102200",
      description: "Concepto",
      unitPrice: 1000,
      lineTotal: 1000,
      cfdiUse: "G03",
      paymentForm: "03",
      paymentMethod: "PUE",
      objetoImp: "02",
      ivaAmount: 160,
      direccion: "recibida",
      issuerRfc: "PROV010101AAA",
      ...partial,
    });

    const ctx = {
      tenantId: "t1",
      clientRfc: "EKU9003173C9",
      defaultBusinessContext: "gasto_general" as const,
      activoFijoThreshold: 10000,
      satGroups: SAT_GROUPS,
      rules: [],
    };

    const fletes = clasificarConcepto(
      concepto({
        productServiceCode: "78102200",
        description: "Flete nacional de carga",
      }),
      ctx,
    );
    expect(fletes.status).toBe("review");
    expect(fletes.isShadow).toBe(true);
    expect(fletes.confidence).toBeLessThanOrEqual(0.6);
    expect(fletes.satGroup?.code).toBe("601.72");

    const mant = clasificarConcepto(
      concepto({
        productServiceCode: "72101500",
        description: "Mantenimiento preventivo de oficina",
      }),
      ctx,
    );
    expect(mant.status).toBe("review");
    expect(mant.isShadow).toBe(true);
    expect(mant.satGroup?.code).toBe("601.56");
  });

  it("muestra modo sombra y exige validación humana antes de confirmar en FacturaDrawer", async () => {
    render(
      <FacturaDrawer
        cfdi={crearCfdiPrueba({
          emisor: { rfc: "NORM010101AAA", nombre: "Papelera Normal SA" },
          paymentForm: "03",
          paymentMethod: "PUE",
          total: 1200,
        })}
        direccion="recibida"
        onClose={() => {}}
      />,
    );

    expect(await screen.findByText(/Modo sombra · Arranque en frío/i)).toBeInTheDocument();
    const aceptarBtn = screen.getByRole("button", { name: /^Aceptar$/i });
    expect(aceptarBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Aplicar sugerencia sombra/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^Aceptar$/i })).toBeEnabled();
    });
  });

  it("evalúa escudo fiscal: efectivo > $2,000, 69-B (sin falsos positivos por desvirtuado) y PPD sin REP", () => {
    const conAlertas = evaluarEscudoFiscalPuro({
      cfdiType: "I",
      direccion: "recibida",
      paymentForm: "01",
      paymentMethod: "PPD",
      total: 2500,
      moneda: "MXN",
      emisorRfc: "EFOS010101AAA",
      estado69b: evaluar69B("EFOS010101AAA", [
        {
          rfc: "EFOS010101AAA",
          nombre: "Simulada",
          situacion: "definitivo",
          situacionOriginal: "Definitivo",
          fechaPublicacion: "2026-01-01",
          oficio: "500-01",
        },
      ]),
      repCount: 0,
    });
    expect(conAlertas.tieneCriticos).toBe(true);
    expect(conAlertas.bloqueadoParaLote).toBe(true);
    expect(conAlertas.alertas.map((a) => a.codigo)).toEqual([
      "EFECTIVO_MAYOR_2000",
      "LISTA_69B_DEFINITIVO",
      "PPD_SIN_REP",
    ]);

    const sinFalsoPositivo = evaluarEscudoFiscalPuro({
      cfdiType: "I",
      direccion: "recibida",
      paymentForm: "01",
      paymentMethod: "PPD",
      total: 2000,
      moneda: "MXN",
      emisorRfc: "DESV010101BBB",
      estado69b: evaluar69B("DESV010101BBB", [
        {
          rfc: "DESV010101BBB",
          nombre: "Desvirtuada SA",
          situacion: "desvirtuado",
          situacionOriginal: "Desvirtuado",
          fechaPublicacion: "2026-02-01",
          oficio: "500-02",
        },
      ]),
      repCount: 1,
    });
    expect(sinFalsoPositivo.alertas).toHaveLength(0);
    expect(sinFalsoPositivo.bloqueadoParaLote).toBe(false);
  });

  it("muestra las 3 alertas del escudo fiscal dentro de FacturaDrawer antes de confirmar", async () => {
    render(<FacturaDrawer cfdi={crearCfdiPrueba()} direccion="recibida" onClose={() => {}} />);

    const escudo = await screen.findByLabelText(/Escudo fiscal preventivo/i);
    expect(escudo).toHaveTextContent(/3 alerta\(s\)/i);
    expect(escudo).toHaveTextContent(/Pago en efectivo mayor a \$2,000/i);
    expect(escudo).toHaveTextContent(/69-B DEFINITIVO/i);
    expect(escudo).toHaveTextContent(/Factura PPD sin Complemento de Pago \(REP\) vinculado/i);
  });

  it("agrupa sugeridos similares firmes y bloquea modo sombra, mixtos, <85%, cancelados, 69-B y efectivo > $2,000", () => {
    const res = agruparSugeridosParaConfirmacionMasiva([
      crearCandidatoBase({ id: "ok-1", uuid: "uuid-ok-1" }),
      crearCandidatoBase({ id: "ok-2", uuid: "uuid-ok-2", total: 1800 }),
      crearCandidatoBase({ id: "uni-1", uuid: "uuid-uni-1", counterpartyRfc: "OTRO010101BBB" }),
      crearCandidatoBase({
        id: "blk-shadow",
        uuid: "uuid-blk-shadow",
        status: "review",
        confidence: 0.6,
        isShadow: true,
        suggestionOrigin: "seed_catalog",
      }),
      crearCandidatoBase({ id: "blk-mixto", uuid: "uuid-blk-mixto", clasesDistintasCount: 2 }),
      crearCandidatoBase({ id: "blk-conf", uuid: "uuid-blk-conf", confidence: 0.8 }),
      crearCandidatoBase({ id: "blk-cancel", uuid: "uuid-blk-cancel", cancelado: true }),
      crearCandidatoBase({ id: "blk-69b", uuid: "uuid-blk-69b", riesgo69b: "definitivo" }),
      crearCandidatoBase({
        id: "blk-cash",
        uuid: "uuid-blk-cash",
        paymentForm: "01",
        total: 2500,
      }),
    ]);

    expect(res.gruposSimilares).toHaveLength(1);
    expect(res.gruposSimilares[0]?.count).toBe(2);
    expect(res.gruposSimilares[0]?.totalMonto).toBe(3300);
    expect(res.gruposUnitarios).toHaveLength(1);
    expect(res.totalElegibles).toBe(3);
    expect(res.totalBloqueados).toBe(6);
  });

  it("muestra estado real vacío sin inyectar XML demo en BandejaInteligentePage", async () => {
    const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <BandejaInteligentePage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(/Todavía no hay documentos fiscales proyectados para esta empresa/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Reiniciar demo/i)).not.toBeInTheDocument();
  });
});
