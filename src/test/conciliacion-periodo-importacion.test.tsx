import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BankTransaction, FiscalPeriod } from "@/kontia/types/kontia";

const mockFrom = vi.fn();
const mockRpc = vi.fn();
const mockReload = vi.fn();

const stateModuleData: {
  fiscalPeriods: FiscalPeriod[];
  transactions: BankTransaction[];
} = {
  fiscalPeriods: [],
  transactions: [],
};

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => ({
    activeOrganization: { id: "org-1", name: "Hielo Polar" },
    activeLegalEntityId: "ent-1",
    activeRole: "accountant",
  }),
}));

vi.mock("@/kontia/lib/supabase", () => {
  const client = {
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
  };
  return {
    supabase: client,
    getSupabase: () => client,
    getCurrentUser: async () => ({ id: "user-1" }),
  };
});

const MOCK_LEGAL_ENTITY = {
  id: "ent-1",
  organization_id: "org-1",
  legal_name: "HIELO Y REFRIGERACION DE ACAMBARO LA POLAR",
  rfc: "HRA811221Q94",
};
const MOCK_BANK_ACCOUNTS = [
  {
    id: "acc-bbva",
    organization_id: "org-1",
    legal_entity_id: "ent-1",
    bank_name: "BBVA",
    account_number: "0444024850",
    currency: "MXN",
  },
];
const EMPTY_ARRAY: never[] = [];
const EMPTY_MATCHES = {};

vi.mock("@/kontia/hooks/useModuleData", () => ({
  useModuleData: () => ({
    legalEntity: MOCK_LEGAL_ENTITY,
    bankAccounts: MOCK_BANK_ACCOUNTS,
    accounts: EMPTY_ARRAY,
    fiscalPeriods: stateModuleData.fiscalPeriods,
    transactions: stateModuleData.transactions,
    cfdis: EMPTY_ARRAY,
    matches: EMPTY_MATCHES,
    journalEntries: EMPTY_ARRAY,
    reconciliationSessions: EMPTY_ARRAY,
    auditEvents: EMPTY_ARRAY,
    loading: false,
    error: null,
    avisosParciales: EMPTY_ARRAY,
    reload: mockReload,
  }),
}));

import { importBankTransactions } from "@/kontia/services/importService";
import { notificarActualizacionBancos } from "@/kontia/hooks/useBankRealtimeSync";
import {
  combinarPeriodosDisponibles,
  useConciliacionShell,
} from "@/kontia/hooks/useConciliacionShell";
import type { ParseResult } from "@/kontia/types/importer";

function txMock(id: string, date: string, amount = 100): BankTransaction {
  return {
    id,
    organization_id: "org-1",
    legal_entity_id: "ent-1",
    bank_account_id: "acc-bbva",
    import_id: "imp-1",
    transaction_date: date,
    description: `Movimiento ${id}`,
    normalized_description: `MOVIMIENTO ${id}`,
    transaction_type: "debit",
    amount,
    balance_after: 1000,
    content_hash: `hash-${id}`,
    raw_data: {},
    status: "pending",
    created_at: `${date}T00:00:00Z`,
  };
}

describe("Visibilidad inmediata de movimientos tras importar extractos de otro mes", () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockRpc.mockReset();
    mockReload.mockReset();
    mockReload.mockResolvedValue(undefined);
    mockRpc.mockResolvedValue({ data: "fp-2026-11", error: null });
    stateModuleData.fiscalPeriods = [];
    stateModuleData.transactions = [];
  });

  it("combina periodos de BD con meses presentes en movimientos importados sin duplicar", () => {
    const dbPeriods: FiscalPeriod[] = [
      {
        id: "fp-12",
        organization_id: "org-1",
        legal_entity_id: "ent-1",
        fiscal_year: 2026,
        month: 12,
        status: "closed",
      },
    ];
    const txs = [
      txMock("tx-1", "2026-11-01"),
      txMock("tx-2", "2026-11-30"),
      txMock("tx-3", "2026-12-05"),
    ];

    const combinados = combinarPeriodosDisponibles(dbPeriods, txs, "org-1", "ent-1");
    expect(combinados).toHaveLength(2);
    expect(combinados[0]?.id).toBe("fp-12");
    expect(combinados[0]?.status).toBe("closed");
    expect(combinados[1]).toMatchObject({
      id: "virtual:2026-11",
      fiscal_year: 2026,
      month: 11,
      status: "open",
    });
  });

  it("importBankTransactions crea el periodo fiscal del mes importado y devuelve importedMonths", async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === "bank_imports") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          limit: () => builder,
          maybeSingle: async () => ({ data: null, error: null }),
          insert: () => ({
            select: async () => ({ data: [{ id: "imp-nov" }], error: null }),
          }),
          update: () => ({
            eq: async () => ({ error: null }),
          }),
        };
        return builder;
      }
      if (table === "bank_transactions") {
        return {
          upsert: () => ({
            select: async () => ({ data: [{ id: "tx-1" }, { id: "tx-2" }], error: null }),
          }),
        };
      }
      return {};
    });

    const parseResult: ParseResult = {
      transactions: [
        {
          transaction_date: "2026-11-01",
          description: "R01 PAGO NOMINA",
          normalized_description: "R01 PAGO NOMINA",
          transaction_type: "debit",
          amount: 101680.2,
          balance_after: 1000000,
          raw_data: {},
        },
        {
          transaction_date: "2026-11-30",
          description: "C02 DEPOSITO",
          normalized_description: "C02 DEPOSITO",
          transaction_type: "credit",
          amount: 8100,
          balance_after: 1008100,
          raw_data: {},
        },
      ],
      errors: [],
      metadata: {
        bank_name: "BBVA",
        rows_read: 2,
        rows_parsed: 2,
        rows_failed: 0,
      },
    };

    const res = await importBankTransactions(
      parseResult,
      {
        organizationId: "org-1",
        legalEntityId: "ent-1",
        bankAccountId: "acc-bbva",
        userId: "user-1",
      },
      "ESTADO DE CUENTA NOVIEMBRE 2026.pdf",
      12345,
      "contenido-pdf-noviembre",
    );

    expect(res.inserted).toBe(2);
    expect(res.importedMonths).toEqual(["2026-11"]);
    expect(mockRpc).toHaveBeenCalledWith("get_or_create_fiscal_period", {
      p_organization_id: "org-1",
      p_legal_entity_id: "ent-1",
      p_fecha: "2026-11-01",
    });
  });

  it("selecciona 2026-11 automáticamente aunque fiscal_periods esté vacío en BD y sincroniza el periodo", async () => {
    stateModuleData.fiscalPeriods = [];
    stateModuleData.transactions = [
      txMock("tx-nov-1", "2026-11-01", 101680.2),
      txMock("tx-nov-2", "2026-11-30", 8100),
    ];

    const { result } = renderHook(() => useConciliacionShell());

    await waitFor(() => {
      expect(result.current.fiscalPeriod.fiscal_year).toBe(2026);
      expect(result.current.fiscalPeriod.month).toBe(11);
    });

    expect(result.current.fiscalPeriods.map((p) => `${p.fiscal_year}-${p.month}`)).toContain(
      "2026-11",
    );
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith("get_or_create_fiscal_period", {
        p_organization_id: "org-1",
        p_legal_entity_id: "ent-1",
        p_fecha: "2026-11-01",
      });
      expect(mockReload).toHaveBeenCalled();
    });
  });

  it("cambia al mes recién importado (2026-11) aunque el usuario estuviera viendo 2026-12", async () => {
    stateModuleData.fiscalPeriods = [
      {
        id: "fp-12",
        organization_id: "org-1",
        legal_entity_id: "ent-1",
        fiscal_year: 2026,
        month: 12,
        status: "open",
      },
      {
        id: "fp-11",
        organization_id: "org-1",
        legal_entity_id: "ent-1",
        fiscal_year: 2026,
        month: 11,
        status: "open",
      },
    ];
    stateModuleData.transactions = [txMock("tx-nov-1", "2026-11-15", 500)];

    const { result } = renderHook(() => useConciliacionShell());

    act(() => {
      result.current.setSelectedPeriodId("fp-12");
    });
    expect(result.current.fiscalPeriod.id).toBe("fp-12");

    act(() => {
      notificarActualizacionBancos({
        organizationId: "org-1",
        legalEntityId: "ent-1",
        bankAccountId: "acc-bbva",
        motivo: "extracto_pdf_confirmado",
        months: ["2026-11"],
      });
    });

    await waitFor(() => {
      expect(result.current.fiscalPeriod.id).toBe("fp-11");
      expect(result.current.fiscalPeriod.month).toBe(11);
    });
  });
});
