import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  inicializarCuentasBancoCatalogo,
  listarCuentasActivoCatalogo,
} from "@/kontia/services/contabilidad/correspondenciaBancaria";
import { VinculoContableModal } from "@/kontia/components/VinculoContableModal";

const mockFrom = vi.fn();
const mockRpc = vi.fn();

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
  }),
}));

interface MockCuentaRow {
  id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  sat_grouping_code: string | null;
  is_active: boolean | null;
}

describe("Catálogo de cuentas de activo y vinculación bancaria en 1 clic", () => {
  beforeEach(() => {
    mockFrom.mockReset();
    mockRpc.mockReset();
  });

  it("incluye cuentas con is_active null, cuenta las inactivas y ordena Bancos (102.01) primero", async () => {
    const rows: MockCuentaRow[] = [
      {
        id: "cta-clientes",
        account_code: "115000100000",
        account_name: "Clientes nacionales",
        account_type: "asset",
        sat_grouping_code: "105.01",
        is_active: null,
      },
      {
        id: "cta-inactiva",
        account_code: "112000100099",
        account_name: "Banco anterior",
        account_type: "asset",
        sat_grouping_code: "102.01",
        is_active: false,
      },
      {
        id: "cta-pasivo",
        account_code: "211000100000",
        account_name: "Proveedores nacionales",
        account_type: "liability",
        sat_grouping_code: "201.01",
        is_active: true,
      },
      {
        id: "cta-bancos",
        account_code: "112000100000",
        account_name: "Bancos Nacionales - BBVA 4850",
        account_type: "ASSET",
        sat_grouping_code: "102.01",
        is_active: true,
      },
    ];

    mockFrom.mockImplementation((table: string) => {
      if (table === "chart_of_accounts") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: async () => ({ data: rows, error: null }),
        };
        return builder;
      }
      return {};
    });

    const res = await listarCuentasActivoCatalogo("org-1", "ent-1");
    expect(res.inactivasCount).toBe(1);
    expect(res.cuentas.map((c) => c.id)).toEqual(["cta-bancos", "cta-clientes"]);
    expect(res.cuentas[0]?.esBanco).toBe(true);
  });

  it("respalda con inserción directa si seed_standard_chart_of_accounts rechaza por rol (42501)", async () => {
    let tablaCuentas: MockCuentaRow[] = [];

    mockRpc.mockResolvedValue({
      data: null,
      error: { code: "42501", message: "No autorizado para inicializar el catálogo" },
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "chart_of_accounts") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: async () => ({ data: tablaCuentas, error: null }),
          then: (resolve: (val: { data: MockCuentaRow[]; error: null }) => void) =>
            Promise.resolve({ data: tablaCuentas, error: null }).then(resolve),
          insert: (payload: Array<Record<string, unknown>>) => {
            tablaCuentas = payload.map((p, idx) => ({
              id: `cta-seed-${idx}`,
              account_code: String(p["account_code"]),
              account_name: String(p["account_name"]),
              account_type: String(p["account_type"]),
              sat_grouping_code: String(p["sat_grouping_code"] ?? ""),
              is_active: true,
            }));
            return Promise.resolve({ data: tablaCuentas, error: null });
          },
        };
        return builder;
      }
      return {};
    });

    const res = await inicializarCuentasBancoCatalogo({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      bankAccountLabel: "BBVA ···· 4850",
    });

    expect(mockRpc).toHaveBeenCalledWith("seed_standard_chart_of_accounts", {
      p_organization_id: "org-1",
      p_legal_entity_id: "ent-1",
    });
    expect(res.cuentas.length).toBeGreaterThanOrEqual(4);
    expect(res.cuentaSugeridaId).not.toBeNull();
    const sugerida = res.cuentas.find((c) => c.id === res.cuentaSugeridaId);
    expect(sugerida?.name).toContain("BBVA 4850");
    expect(sugerida?.satGroupingCode).toBe("102.01");
  });

  it("VinculoContableModal ofrece crear catálogo base cuando está vacío, autoselecciona y guarda el vínculo", async () => {
    let tablaCuentas: MockCuentaRow[] = [];
    const onLinked = vi.fn();
    const onClose = vi.fn();

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === "seed_standard_chart_of_accounts") {
        tablaCuentas = [
          {
            id: "cta-bbva-4850",
            account_code: "112000100000",
            account_name: "Bancos Nacionales - BBVA Operativa MXN",
            account_type: "asset",
            sat_grouping_code: "102.01",
            is_active: true,
          },
        ];
        return { data: 6, error: null };
      }
      if (fnName === "vincular_cuenta_bancaria") {
        return { data: { id: "link-nuevo", ya_vinculado: false }, error: null };
      }
      return { data: null, error: null };
    });

    mockFrom.mockImplementation((table: string) => {
      if (table === "bank_account_links") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          is: async () => ({ data: [], error: null }),
        };
        return builder;
      }
      if (table === "chart_of_accounts") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: async () => ({ data: tablaCuentas, error: null }),
          then: (resolve: (val: { data: MockCuentaRow[]; error: null }) => void) =>
            Promise.resolve({ data: tablaCuentas, error: null }).then(resolve),
        };
        return builder;
      }
      return {};
    });

    render(
      <VinculoContableModal
        isOpen
        onClose={onClose}
        organizationId="org-1"
        legalEntityId="ent-1"
        bankAccountId="ba-4850"
        bankAccountLabel="BBVA ···· 4850"
        onLinked={onLinked}
      />,
    );

    const botonCrear = await screen.findByRole("button", {
      name: /Crear catálogo base y cuenta de Bancos/i,
    });
    fireEvent.click(botonCrear);

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("Catálogo base");
    });

    const select = screen.getByLabelText("Cuenta contable de activo") as HTMLSelectElement;
    expect(select.value).toBe("cta-bbva-4850");

    const guardarBtn = screen.getByRole("button", { name: /Guardar vínculo/i });
    expect((guardarBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(guardarBtn);

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith("vincular_cuenta_bancaria", {
        p_organization_id: "org-1",
        p_legal_entity_id: "ent-1",
        p_bank_account_id: "ba-4850",
        p_account_id: "cta-bbva-4850",
        p_motivo: "Vinculación inicial desde conciliación",
        p_expected_link_id: null,
      });
    });
    expect(onLinked).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
