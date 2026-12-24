import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  cargarPaqueteMensual,
  conciliarRetencionIvaDiot,
  filtrarCfdisRecibidosParaDiot,
  rangoMesPaquete,
} from "@/kontia/services/paqueteMensualService";

const getSupabaseMock = vi.fn();
const obtenerSaldoAFavorIvaAnteriorMock = vi.fn();
const listarObligacionesMock = vi.fn();

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => getSupabaseMock(),
}));

vi.mock("@/kontia/services/calculoImpuestosService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/calculoImpuestosService")>();
  return {
    ...actual,
    obtenerSaldoAFavorIvaAnterior: (...args: unknown[]) =>
      obtenerSaldoAFavorIvaAnteriorMock(...args),
  };
});

vi.mock("@/kontia/services/obligacionesService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/obligacionesService")>();
  return {
    ...actual,
    listarObligaciones: (...args: unknown[]) => listarObligacionesMock(...args),
  };
});

interface QueryCall {
  table: string;
  selectCols: string;
  ops: Array<{ op: string; args: unknown[] }>;
}

function createFakeSupabase(dataByTable: Record<string, unknown>, calls: QueryCall[]) {
  return {
    from: (table: string) => {
      const call: QueryCall = { table, selectCols: "", ops: [] };
      calls.push(call);
      const resolveData = () => {
        const entry = dataByTable[table];
        if (typeof entry === "function") {
          return { data: (entry as (c: QueryCall) => unknown)(call), error: null };
        }
        return { data: entry ?? [], error: null };
      };
      const builder = {
        select: (cols: string) => {
          call.selectCols = cols;
          return builder;
        },
        eq: (...args: unknown[]) => {
          call.ops.push({ op: "eq", args });
          return builder;
        },
        in: (...args: unknown[]) => {
          call.ops.push({ op: "in", args });
          return builder;
        },
        gte: (...args: unknown[]) => {
          call.ops.push({ op: "gte", args });
          return builder;
        },
        lt: (...args: unknown[]) => {
          call.ops.push({ op: "lt", args });
          return builder;
        },
        lte: (...args: unknown[]) => {
          call.ops.push({ op: "lte", args });
          return builder;
        },
        maybeSingle: async () => resolveData(),
        then: (
          onFulfilled: (value: { data: unknown; error: null }) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => Promise.resolve(resolveData()).then(onFulfilled, onRejected),
      };
      return builder;
    },
  };
}

describe("paqueteMensualService — corrección de los 5 errores críticos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    obtenerSaldoAFavorIvaAnteriorMock.mockResolvedValue(0);
    listarObligacionesMock.mockResolvedValue([]);
  });

  describe("Bug 1: rangoMesPaquete usa límite superior exclusivo UTC", () => {
    it("incluye todo el último día del mes con timestamp hasta el último segundo UTC", () => {
      const rango = rangoMesPaquete(2026, 6);
      expect(rango).toEqual({
        desde: "2026-06-01",
        hasta: "2026-06-30",
        inicioIso: "2026-06-01T00:00:00.000Z",
        finExclusivoIso: "2026-07-01T00:00:00.000Z",
      });

      const ultimoSegundo = "2026-06-30T23:59:59Z";
      expect(ultimoSegundo >= rango.inicioIso && ultimoSegundo < rango.finExclusivoIso).toBe(true);
      expect("2026-07-01T00:00:00.000Z" < rango.finExclusivoIso).toBe(false);
    });

    it("calcula correctamente febrero en año bisiesto y no bisiesto y diciembre", () => {
      expect(rangoMesPaquete(2024, 2)).toEqual({
        desde: "2024-02-01",
        hasta: "2024-02-29",
        inicioIso: "2024-02-01T00:00:00.000Z",
        finExclusivoIso: "2024-03-01T00:00:00.000Z",
      });
      expect(rangoMesPaquete(2026, 2)).toEqual({
        desde: "2026-02-01",
        hasta: "2026-02-28",
        inicioIso: "2026-02-01T00:00:00.000Z",
        finExclusivoIso: "2026-03-01T00:00:00.000Z",
      });
      expect(rangoMesPaquete(2026, 12)).toEqual({
        desde: "2026-12-01",
        hasta: "2026-12-31",
        inicioIso: "2026-12-01T00:00:00.000Z",
        finExclusivoIso: "2027-01-01T00:00:00.000Z",
      });
    });
  });

  describe("Bug 2: filtrarCfdisRecibidosParaDiot excluye emitidos y autoemitidos", () => {
    it("conserva solo CFDI recibidos por la entidad sin distinguir mayúsculas/espacios", () => {
      const cfdis = [
        { uuid: "recibido-1", issuer_rfc: "PROV010101AA1", receiver_rfc: " emp010101aaa " },
        { uuid: "emitido-1", issuer_rfc: "EMP010101AAA", receiver_rfc: "CLI010101BB1" },
        { uuid: "autoemitido", issuer_rfc: "emp010101aaa", receiver_rfc: "EMP010101AAA" },
        { uuid: "tercero", issuer_rfc: "OTR010101CC1", receiver_rfc: "OTR020202DD2" },
        { uuid: "sin-receptor", issuer_rfc: "PROV020202EE2", receiver_rfc: "" },
      ];

      const recibidos = filtrarCfdisRecibidosParaDiot(cfdis, "EMP010101AAA");
      expect(recibidos.map((c) => c.uuid)).toEqual(["recibido-1"]);
    });

    it("devuelve arreglo vacío si la entidad no tiene RFC", () => {
      expect(
        filtrarCfdisRecibidosParaDiot(
          [{ uuid: "u1", issuer_rfc: "PROV010101AA1", receiver_rfc: "EMP010101AAA" }],
          "  ",
        ),
      ).toEqual([]);
    });
  });

  describe("Bug 5: conciliarRetencionIvaDiot compara contra proveedores y obligación", () => {
    it("no genera discrepancias cuando DIOT campo 48 coincide con CFDI recibidos vigentes I y obligación", () => {
      const res = conciliarRetencionIvaDiot({
        diotFilas: [{ retIvaRetenido: 1066.67 }, { retIvaRetenido: 533.33 }],
        cfdisRecibidos: [
          { cfdi_type: "I", sat_status: "vigente", ret_iva: 1066.67 },
          { cfdi_type: "i", sat_status: "VIGENTE", ret_iva: 533.33 },
          // Ignorados: cancelado y nota de crédito tipo E
          { cfdi_type: "I", sat_status: "cancelado", ret_iva: 999 },
          { cfdi_type: "E", sat_status: "vigente", ret_iva: 250 },
        ],
        obligaciones: [
          {
            obligationKey: "retenciones_iva",
            presentedAmount: 1600,
            calculatedAmount: 1500,
          },
        ],
      });

      expect(res.retenidoDiot).toBe(1600);
      expect(res.retenidoIvaRecibidos).toBe(1600);
      expect(res.obligacionRetIva).toBe(1600);
      expect(res.razones).toEqual([]);
    });

    it("detecta discrepancias tanto contra CFDI recibidos como contra obligación calculada", () => {
      const res = conciliarRetencionIvaDiot({
        diotFilas: [{ retIvaRetenido: 1200 }],
        cfdisRecibidos: [{ cfdi_type: "I", sat_status: "vigente", ret_iva: 1000 }],
        obligaciones: [
          {
            obligationKey: "retenciones_iva",
            presentedAmount: null,
            calculatedAmount: 1500,
          },
        ],
      });

      expect(res.retenidoDiot).toBe(1200);
      expect(res.retenidoIvaRecibidos).toBe(1000);
      expect(res.obligacionRetIva).toBe(1500);
      expect(res.razones).toHaveLength(2);
      expect(res.razones[0]).toContain("DIOT 1200.00 vs CFDI recibidos vigentes 1000.00");
      expect(res.razones[1]).toContain("DIOT 1200.00 vs obligación retenciones_iva 1500.00");
    });
  });

  describe("Bugs 3, 4 y 1/2/5 integrados en cargarPaqueteMensual", () => {
    it("selecciona columnas completas, usa filtro UTC exclusivo, genera CT/BN/PL/XF y concilia ret_iva de proveedores sin confundirlo con IVA retenido por clientes", async () => {
      const calls: QueryCall[] = [];
      const uuidProveedor = "11111111-1111-4111-8111-111111111111";
      const uuidCliente = "22222222-2222-4222-8222-222222222222";

      getSupabaseMock.mockReturnValue(
        createFakeSupabase(
          {
            legal_entities: {
              id: "ent-1",
              rfc: "EMP010101AAA",
              legal_name: "Empresa Demo SA de CV",
              tax_regime: "601",
            },
            fiscal_periods: (call: QueryCall) => {
              const isPrevYear = call.ops.some(
                (o) => o.op === "eq" && o.args[0] === "fiscal_year" && o.args[1] === 2025,
              );
              if (isPrevYear) return [];
              return { id: "per-2026-06", status: "open" };
            },
            chart_of_accounts: [
              {
                id: "acc-gasto-padre",
                account_code: "601",
                account_name: "Gastos generales",
                account_type: "expense",
                sat_grouping_code: "601.01",
                tax_role: null,
                is_active: true,
                parent_account_id: null,
              },
              {
                id: "acc-gasto-hija",
                account_code: "601.01",
                account_name: "Honorarios profesionales",
                account_type: "expense",
                sat_grouping_code: "601.32",
                tax_role: null,
                is_active: true,
                parent_account_id: "acc-gasto-padre",
              },
              {
                id: "acc-bancos",
                account_code: "102.01",
                account_name: "Bancos nacionales",
                account_type: "asset",
                sat_grouping_code: "102.01",
                tax_role: null,
                is_active: true,
                parent_account_id: null,
              },
              // Cuenta de IVA retenido por clientes (activo opuesto) con saldo distinto a DIOT
              {
                id: "acc-iva-ret-clientes",
                account_code: "118.02",
                account_name: "IVA retenido por clientes",
                account_type: "asset",
                sat_grouping_code: "118.02",
                tax_role: "iva_retenido",
                is_active: true,
                parent_account_id: null,
              },
            ],
            journal_entries: [
              {
                id: "je-1",
                entry_date: "2026-06-30",
                entry_number: 1,
                sat_poliza_type: "E",
                concept: "Pago honorarios junio",
                status: "posted",
              },
            ],
            journal_lines: [
              {
                journal_entry_id: "je-1",
                line_number: 1,
                account_id: "acc-gasto-hija",
                debit: 1000,
                credit: 0,
                concept: "Honorarios",
                uuid_cfdi: uuidProveedor,
                rfc: "LOPM800101ABC",
              },
              {
                journal_entry_id: "je-1",
                line_number: 2,
                account_id: "acc-iva-ret-clientes",
                debit: 999,
                credit: 0,
                concept: "IVA retenido por cliente",
                uuid_cfdi: null,
                rfc: null,
              },
              {
                journal_entry_id: "je-1",
                line_number: 3,
                account_id: "acc-bancos",
                debit: 0,
                credit: 1999,
                concept: "Salida banco",
                uuid_cfdi: null,
                rfc: null,
              },
            ],
            cfdi_documents: [
              // CFDI recibido el último día con hora timestamp -> debe entrar en DIOT y PL/XF
              {
                uuid: uuidProveedor,
                cfdi_type: "I",
                sat_status: "vigente",
                issue_date: "2026-06-30T23:45:00Z",
                issuer_rfc: "LOPM800101ABC",
                issuer_name: "Maria Lopez",
                receiver_rfc: "EMP010101AAA",
                subtotal_amount: 1000,
                discount_amount: 0,
                ieps_amount: 0,
                iva_base: 1000,
                iva_amount: 160,
                ret_iva: 106.67,
                ret_isr: 100,
                total_amount: 953.33,
                currency: "MXN",
                payment_method: "PUE",
                payment_form: "03",
              },
              // CFDI emitido por la empresa -> NO debe contaminar DIOT
              {
                uuid: uuidCliente,
                cfdi_type: "I",
                sat_status: "vigente",
                issue_date: "2026-06-15T12:00:00Z",
                issuer_rfc: "EMP010101AAA",
                issuer_name: "Empresa Demo SA de CV",
                receiver_rfc: "CLI010101BBB",
                subtotal_amount: 5000,
                discount_amount: 0,
                ieps_amount: 0,
                iva_base: 5000,
                iva_amount: 800,
                ret_iva: 0,
                ret_isr: 0,
                total_amount: 5800,
                currency: "MXN",
                payment_method: "PUE",
                payment_form: "03",
              },
            ],
          },
          calls,
        ),
      );

      listarObligacionesMock.mockResolvedValue([
        {
          obligationKey: "retenciones_iva",
          presentedAmount: 106.67,
          calculatedAmount: 106.67,
          status: "presented",
          dueDate: "2026-07-17",
        },
      ]);

      const paquete = await cargarPaqueteMensual({
        organizationId: "org-1",
        legalEntityId: "ent-1",
        anio: 2026,
        mes: 6,
        tiposAnexo24: ["CT", "BN", "PL", "XF"],
        tipoSolicitud: "FC",
        numOrden: "ABC1234567/26",
      });

      // Verifica selects y filtro UTC exclusivo en las consultas
      const cuentasCall = calls.find((c) => c.table === "chart_of_accounts");
      expect(cuentasCall?.selectCols).toContain("parent_account_id");

      const lineasCall = calls.find((c) => c.table === "journal_lines");
      expect(lineasCall?.selectCols).toContain("uuid_cfdi");
      expect(lineasCall?.selectCols).toContain("rfc");

      const cfdiCall = calls.find((c) => c.table === "cfdi_documents");
      expect(cfdiCall?.selectCols).toContain("payment_form");
      expect(cfdiCall?.ops).toContainEqual({
        op: "gte",
        args: ["issue_date", "2026-06-01T00:00:00.000Z"],
      });
      expect(cfdiCall?.ops).toContainEqual({
        op: "lt",
        args: ["issue_date", "2026-07-01T00:00:00.000Z"],
      });
      expect(cfdiCall?.ops.some((o) => o.op === "lte")).toBe(false);

      // DIOT solo incluye al proveedor, no al cliente facturado por la empresa
      expect(paquete.diot.filas.map((f) => f.rfc)).toEqual(["LOPM800101ABC"]);

      // Anexo 24 respeta tipos personalizados y jerarquía SubCtaDe / UUID_CFDI
      expect(paquete.anexo24.errores).toEqual([]);
      expect(paquete.anexo24.archivos.map((a) => a.tipo)).toEqual(["CT", "BN", "PL", "XF"]);

      const xmlCt = paquete.anexo24.archivos.find((a) => a.tipo === "CT")?.xml ?? "";
      expect(xmlCt).toContain('SubCtaDe="601"');

      const xmlPl = paquete.anexo24.archivos.find((a) => a.tipo === "PL")?.xml ?? "";
      expect(xmlPl).toContain('TipoSolicitud="FC"');
      expect(xmlPl).toContain('NumOrden="ABC1234567/26"');
      expect(xmlPl).toContain(uuidProveedor);

      const xmlXf = paquete.anexo24.archivos.find((a) => a.tipo === "XF")?.xml ?? "";
      expect(xmlXf).toContain(uuidProveedor);

      // Conciliación ret_iva usa DIOT (entero CFF art. 20: 107) vs recibidos vs obligación (NO los 999 retenidos por clientes)
      expect(paquete.conciliacionRetIva).toEqual({
        retenidoDiot: 107,
        retenidoIvaRecibidos: 106.67,
        obligacionRetIva: 106.67,
      });
      expect(paquete.listo).toBe(true);
      expect(paquete.razones).toEqual([]);
    });
  });
});
