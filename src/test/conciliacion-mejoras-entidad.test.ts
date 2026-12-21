import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_ENTITY_EVENT,
  cargarEmpresasYActiva,
  escribirEmpresaActiva,
  leerEmpresaActiva,
} from "@/kontia/hooks/useActiveEntity";
import { getActiveLegalEntityId, setActiveLegalEntityIdGlobal } from "@/kontia/lib/activeEntity";
import {
  notificarActualizacionBancos,
  useBankRealtimeSync,
} from "@/kontia/hooks/useBankRealtimeSync";
import {
  clasificarMovimientosSinSoporte,
  generarCsvSinSoporte,
} from "@/kontia/services/contabilidad/reporteMovimientosSinSoporte";
import type { EstadoPagoPpd } from "@/kontia/services/pagosPpd";
import type { BankTransaction, CfdiDocument, ReconciliationMatch } from "@/kontia/types/kontia";

const entitiesMock = [
  { id: "ent-1", rfc: "EKU9003173C9", legal_name: "Empresa Inicial" },
  { id: "ent-2", rfc: "HPL200101AAA", legal_name: "Hielo Polar" },
];

const mockChannel = {
  on: vi.fn().mockReturnThis(),
  subscribe: vi.fn().mockReturnThis(),
  unsubscribe: vi.fn(),
};

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          order: async () => ({ data: entitiesMock, error: null }),
        }),
      }),
    }),
    channel: () => mockChannel,
    removeChannel: vi.fn(),
  }),
}));

function crearTx(overrides: Partial<BankTransaction>): BankTransaction {
  return {
    id: "tx-1",
    organization_id: "org-1",
    legal_entity_id: "ent-2",
    bank_account_id: "bank-1",
    import_id: "imp-1",
    transaction_date: "2026-12-10",
    description: "PAGO PROVEEDOR",
    normalized_description: "PAGO PROVEEDOR",
    transaction_type: "debit",
    amount: 1000,
    balance_after: 5000,
    content_hash: "fp-1",
    status: "pending",
    raw_data: {},
    created_at: "2026-12-10T12:00:00Z",
    ...overrides,
  };
}

function crearCfdi(overrides: Partial<CfdiDocument>): CfdiDocument {
  return {
    id: "cfdi-1",
    organization_id: "org-1",
    legal_entity_id: "ent-2",
    uuid: "11111111-1111-1111-1111-111111111111",
    cfdi_type: "I",
    issuer_rfc: "PRO010101AAA",
    issuer_name: "PROVEEDOR SA",
    receiver_rfc: "HPL200101AAA",
    receiver_name: "Hielo Polar",
    issue_date: "2026-12-01",
    total_amount: 1000,
    subtotal_amount: 862.07,
    iva_amount: 137.93,
    ret_isr: 0,
    ret_iva: 0,
    payment_method: "PPD",
    currency: "MXN",
    exchange_rate: 1,
    sat_status: "vigente",
    is_69b_risk: false,
    rep_status: "pending",
    reconciled_amount: 1000,
    xml_storage_path: "cfdi/1.xml",
    xml_hash: "hash-1",
    ...overrides,
  };
}

function crearMatch(
  txId: string,
  status: ReconciliationMatch["status"],
  cfdis: CfdiDocument[],
): ReconciliationMatch {
  return {
    id: `m-${txId}`,
    organization_id: "org-1",
    legal_entity_id: "ent-2",
    session_id: "sess-1",
    bank_transaction_id: txId,
    strategy: "exact_1_1",
    confidence_score: 95,
    score_breakdown: {
      amount: 30,
      rfc: 25,
      date: 15,
      fiscal: 15,
      history: 5,
      sat: 5,
      total: 95,
    },
    explanation: "Match de prueba",
    status,
    created_at: "2026-12-10T12:00:00Z",
    cfdi_links: cfdis.map((cfdi, idx) => ({
      id: `link-${txId}-${idx}`,
      organization_id: "org-1",
      legal_entity_id: "ent-2",
      match_id: `m-${txId}`,
      cfdi_document_id: cfdi.id,
      allocated_amount: cfdi.total_amount,
      cfdi,
    })),
  };
}

describe("Sincronización de empresa activa", () => {
  beforeEach(() => {
    localStorage.clear();
    setActiveLegalEntityIdGlobal(null);
  });

  it("prioriza getActiveLegalEntityId sobre localStorage y sincroniza ambas claves", async () => {
    localStorage.setItem("kontia:activeEntity:org-1", "ent-1");
    localStorage.setItem("kontia_active_entity:org-1", "ent-1");
    setActiveLegalEntityIdGlobal("ent-2");

    const res = await cargarEmpresasYActiva("org-1");

    expect(res.activa).toBe("ent-2");
    expect(localStorage.getItem("kontia:activeEntity:org-1")).toBe("ent-2");
    expect(localStorage.getItem("kontia_active_entity:org-1")).toBe("ent-2");
    expect(leerEmpresaActiva("org-1")).toBe("ent-2");
  });

  it("emite ACTIVE_ENTITY_EVENT y actualiza ambas claves al cambiar empresa", () => {
    const listener = vi.fn();
    window.addEventListener(ACTIVE_ENTITY_EVENT, listener);
    try {
      escribirEmpresaActiva("org-1", "ent-2");
      expect(getActiveLegalEntityId()).toBe("ent-2");
      expect(localStorage.getItem("kontia:activeEntity:org-1")).toBe("ent-2");
      expect(localStorage.getItem("kontia_active_entity:org-1")).toBe("ent-2");
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(ACTIVE_ENTITY_EVENT, listener);
    }
  });
});

describe("Reporte de movimientos sin factura o sin REP", () => {
  it("clasifica movimientos sin factura, PPD sin REP y excluye los que tienen soporte completo", () => {
    const txSinMatch = crearTx({
      id: "tx-sin-match",
      description: "=SUM(A1:A2) TRANSFERENCIA",
      amount: 500,
    });
    const txRechazado = crearTx({
      id: "tx-rechazado",
      description: "MATCH RECHAZADO",
      amount: 250,
    });
    const txPpdSinRep = crearTx({
      id: "tx-ppd-sin-rep",
      description: "PAGO PPD PENDIENTE",
      amount: 1000,
    });
    const txPpdConRep = crearTx({
      id: "tx-ppd-con-rep",
      description: "PAGO PPD CUBIERTO",
      amount: 2000,
    });
    const txPue = crearTx({
      id: "tx-pue",
      description: "PAGO PUE",
      amount: 300,
    });

    const matches: Record<string, ReconciliationMatch> = {
      "tx-rechazado": crearMatch("tx-rechazado", "rejected", [
        crearCfdi({ id: "c-rej", payment_method: "PUE" }),
      ]),
      "tx-ppd-sin-rep": crearMatch("tx-ppd-sin-rep", "confirmed", [
        crearCfdi({
          id: "c-ppd-1",
          uuid: "UUID-PPD-SIN-REP",
          payment_method: "PPD",
          rep_status: "pending",
        }),
      ]),
      "tx-ppd-con-rep": crearMatch("tx-ppd-con-rep", "confirmed", [
        crearCfdi({
          id: "c-ppd-2",
          uuid: "UUID-PPD-CON-REP",
          payment_method: "PPD",
          rep_status: "pending",
        }),
      ]),
      "tx-pue": crearMatch("tx-pue", "confirmed", [
        crearCfdi({ id: "c-pue", payment_method: "PUE" }),
      ]),
    };

    const estadosPpd = new Map<string, EstadoPagoPpd>([
      [
        "c-ppd-2",
        {
          cfdi_document_id: "c-ppd-2",
          factura_uuid: "UUID-PPD-CON-REP",
          pagado: 2000,
          saldo_insoluto: 0,
          parcialidades: 1,
          ultima_parcialidad: 1,
          complementos: ["REP-UUID-1"],
          liquidada: true,
        },
      ],
    ]);

    const reporte = clasificarMovimientosSinSoporte(
      [txSinMatch, txRechazado, txPpdSinRep, txPpdConRep, txPue],
      matches,
      estadosPpd,
    );

    expect(reporte.total).toBe(3);
    expect(reporte.sinFactura).toBe(2);
    expect(reporte.ppdSinRep).toBe(1);
    expect(reporte.montoTotal).toBe(1750);

    const csv = generarCsvSinSoporte(reporte.items);
    expect(csv).toContain("'=SUM(A1:A2) TRANSFERENCIA");
    expect(csv).toContain("PPD sin REP");
    expect(csv).toContain("UUID-PPD-SIN-REP");
  });
});

describe("useBankRealtimeSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockChannel.on.mockClear();
    mockChannel.subscribe.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("agrupa notificaciones locales con debounce y filtra por empresa/cuenta", () => {
    const onUpdate = vi.fn();
    const { unmount } = renderHook(() =>
      useBankRealtimeSync({
        organizationId: "org-1",
        legalEntityId: "ent-2",
        bankAccountId: "bank-1",
        onUpdate,
        debounceMs: 200,
      }),
    );

    notificarActualizacionBancos({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      bankAccountId: "bank-1",
    });
    vi.advanceTimersByTime(300);
    expect(onUpdate).not.toHaveBeenCalled();

    notificarActualizacionBancos({
      organizationId: "org-1",
      legalEntityId: "ent-2",
      bankAccountId: "bank-1",
    });
    notificarActualizacionBancos({
      organizationId: "org-1",
      legalEntityId: "ent-2",
      bankAccountId: "bank-1",
    });
    vi.advanceTimersByTime(250);
    expect(onUpdate).toHaveBeenCalledTimes(1);

    unmount();
  });
});
