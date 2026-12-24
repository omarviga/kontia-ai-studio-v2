import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  conCompatSatPolizaType,
  esErrorColumnaSatPolizaType,
  inferirSatPolizaType,
  resetSoporteSatPolizaTypeParaPruebas,
  sinCampoSatPolizaType,
  soportaSatPolizaType,
} from "@/kontia/services/contabilidad/journalPolizaCompat";
import { obtenerConciliacionCuenta } from "@/kontia/services/contabilidad/obtenerConciliacionCuenta";
import { buscarAperturaExistente } from "@/kontia/services/contabilidad/aperturaService";

const mockFrom = vi.fn();

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    from: (...args: unknown[]) => mockFrom(...args),
  }),
}));

describe("Compatibilidad cuando falta journal_entries.sat_poliza_type en la base", () => {
  beforeEach(() => {
    resetSoporteSatPolizaTypeParaPruebas();
    mockFrom.mockReset();
  });

  afterEach(() => {
    resetSoporteSatPolizaTypeParaPruebas();
  });

  it("detecta errores Postgres 42703 y PostgREST PGRST204 específicos de sat_poliza_type", () => {
    expect(
      esErrorColumnaSatPolizaType({
        code: "42703",
        message: "column journal_entries.sat_poliza_type does not exist",
      }),
    ).toBe(true);
    expect(
      esErrorColumnaSatPolizaType({
        code: "PGRST204",
        message:
          "Could not find the 'sat_poliza_type' column of 'journal_entries' in the schema cache",
      }),
    ).toBe(true);
    expect(
      esErrorColumnaSatPolizaType({
        code: "42703",
        message: "column journal_entries.otra_columna does not exist",
      }),
    ).toBe(false);
  });

  it("infiere sat_poliza_type desde entry_type y concepto, y limpia el campo al insertar", () => {
    expect(inferirSatPolizaType({ entry_type: "ingreso" })).toBe("I");
    expect(inferirSatPolizaType({ entry_type: "egreso" })).toBe("E");
    expect(
      inferirSatPolizaType({
        entry_type: "diario",
        concept: "Póliza de apertura — saldos iniciales",
      }),
    ).toBe("A");
    expect(
      inferirSatPolizaType({
        entry_type: "diario",
        concept: "Póliza de cierre del ejercicio 2026",
      }),
    ).toBe("C");
    expect(inferirSatPolizaType({ entry_type: "diario", concept: "Provisión mensual" })).toBe("D");

    expect(
      sinCampoSatPolizaType({
        id: "je-1",
        entry_type: "ingreso",
        sat_poliza_type: "I",
      }),
    ).toEqual({ id: "je-1", entry_type: "ingreso" });
  });

  it("obtenerConciliacionCuenta reintenta sin sat_poliza_type y memoriza el soporte en memoria", async () => {
    const selectsJournal: string[] = [];

    mockFrom.mockImplementation((table: string) => {
      if (table === "chart_of_accounts") {
        const result = {
          data: [
            {
              id: "acc-banco",
              account_code: "102.01",
              account_name: "Bancos BBVA",
              account_type: "asset",
              sat_grouping_code: "102.01",
              tax_role: null,
              es_efectivo: true,
              actividad_flujo: "operacion",
              clasificacion_balance: "circulante",
            },
          ],
          error: null,
        };
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          range: async () => result,
        };
        return builder;
      }

      if (table === "journal_entries") {
        let columnas = "";
        const builder = {
          select: (cols: string) => {
            columnas = cols;
            selectsJournal.push(cols);
            return builder;
          },
          eq: () => builder,
          order: () => builder,
          range: async () => {
            if (columnas.includes("sat_poliza_type")) {
              return {
                data: null,
                error: {
                  code: "42703",
                  message: "column journal_entries.sat_poliza_type does not exist",
                },
              };
            }
            return {
              data: [
                {
                  id: "je-1",
                  entry_date: "2026-11-03",
                  status: "posted",
                  entry_type: "ingreso",
                  entry_number: 1,
                  concept: "Cobro cliente",
                },
              ],
              error: null,
            };
          },
        };
        return builder;
      }

      if (table === "journal_lines") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          order: () => builder,
          range: async () => ({
            data: [
              {
                journal_entry_id: "je-1",
                account_id: "acc-banco",
                debit: 5000,
                credit: 0,
                concept: "SPEI",
                uuid_cfdi: null,
                rfc: null,
              },
            ],
            error: null,
          }),
        };
        return builder;
      }

      if (table === "bank_accounts") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          single: async () => ({
            data: {
              id: "ba-1",
              organization_id: "org-1",
              currency: "MXN",
              current_balance: 5000,
            },
            error: null,
          }),
        };
        return builder;
      }

      if (table === "bank_account_links") {
        const builder = {
          select: () => builder,
          eq: async () => ({
            data: [
              {
                id: "link-1",
                bank_account_id: "ba-1",
                account_id: "acc-banco",
                valid_from: "2026-01-01",
                valid_to: null,
              },
            ],
            error: null,
          }),
        };
        return builder;
      }

      if (table === "bank_transactions") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          gte: () => builder,
          lte: async () => ({
            data: [
              {
                id: "tx-1",
                transaction_date: "2026-11-03",
                transaction_type: "credit",
                amount: 5000,
                status: "reconciled",
              },
            ],
            error: null,
          }),
        };
        return builder;
      }

      return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
    });

    const res = await obtenerConciliacionCuenta({
      legalEntityId: "ent-1",
      bankAccountId: "ba-1",
      desde: "2026-11-01",
      hasta: "2026-11-30",
    });

    expect(res.correspondencia.estado).toBe("vigente");
    expect(res.correspondencia.accountId).toBe("acc-banco");
    expect(res.resultado.saldoContableFinal).toBe(5000);
    expect(res.resultado.saldoBancarioFinal).toBe(5000);
    expect(soportaSatPolizaType()).toBe(false);
    expect(selectsJournal).toHaveLength(2);

    // En la segunda llamada ya va directo a la variante compatible sin reintentar
    const res2 = await obtenerConciliacionCuenta({
      legalEntityId: "ent-1",
      bankAccountId: "ba-1",
      desde: "2026-11-01",
      hasta: "2026-11-30",
    });
    expect(res2.correspondencia.estado).toBe("vigente");
    expect(selectsJournal).toHaveLength(3);
  });

  it("buscarAperturaExistente funciona aun sin la columna sat_poliza_type", async () => {
    mockFrom.mockImplementation((table: string) => {
      if (table === "journal_entries") {
        let filtroSat = false;
        const builder = {
          select: () => builder,
          eq: (col: string) => {
            if (col === "sat_poliza_type") filtroSat = true;
            return builder;
          },
          order: () => builder,
          limit: async () => {
            if (filtroSat) {
              return {
                data: null,
                error: {
                  code: "42703",
                  message: "column journal_entries.sat_poliza_type does not exist",
                },
              };
            }
            return {
              data: [
                {
                  id: "je-open",
                  entry_date: "2026-01-01",
                  concept: "Póliza de apertura — saldos iniciales al 2026-01-01",
                },
              ],
              error: null,
            };
          },
        };
        return builder;
      }
      if (table === "journal_lines") {
        const builder = {
          select: () => builder,
          eq: async () => ({ data: [{ debit: 150000 }], error: null }),
        };
        return builder;
      }
      return {};
    });

    const apertura = await buscarAperturaExistente("ent-1");
    expect(apertura).toEqual({
      id: "je-open",
      date: "2026-01-01",
      total: 150000,
    });

    // Verifica que conCompatSatPolizaType propague errores distintos a sat_poliza_type
    resetSoporteSatPolizaTypeParaPruebas();
    const otroError = await conCompatSatPolizaType(
      async () => ({ data: null, error: { code: "42501", message: "permission denied" } }),
      async () => ({ data: [], error: null }),
    );
    expect(otroError.error?.code).toBe("42501");
  });
});
