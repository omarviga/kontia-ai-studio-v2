import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";
import type { DispersionListada } from "@/kontia/services/nominaService";

const mockCargarRecibos = vi.fn();
const mockListarDispersiones = vi.fn();
const mockImportarDesdeRecibos = vi.fn();
const mockConciliarDispersion = vi.fn();
const mockConciliarPendientes = vi.fn();

vi.mock("@/kontia/services/nominaExportService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/nominaExportService")>();
  return {
    ...actual,
    cargarRecibosNominaPorPeriodo: (...args: unknown[]) => mockCargarRecibos(...args),
  };
});

vi.mock("@/kontia/services/nominaService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/nominaService")>();
  return {
    ...actual,
    listarDispersiones: (...args: unknown[]) => mockListarDispersiones(...args),
    importarDispersionDesdeRecibos: (...args: unknown[]) => mockImportarDesdeRecibos(...args),
    conciliarDispersion: (...args: unknown[]) => mockConciliarDispersion(...args),
    conciliarPendientes: (...args: unknown[]) => mockConciliarPendientes(...args),
  };
});

import { ejecutarFlujoConciliacionNomina } from "@/kontia/services/nominaConciliacionFlujo";

function crearRecibo(
  id: string,
  fechaPago: string,
  neto: number,
  overrides?: Partial<ReciboNominaExportable>,
): ReciboNominaExportable {
  return {
    id,
    uuid: `UUID-${id}`,
    periodo: fechaPago.slice(0, 7),
    fechaPago,
    periodicidad: "Quincenal",
    numEmpleado: id,
    nombre: `TRABAJADOR ${id}`,
    rfc: "MAGA980329A38",
    departamento: "Operación",
    puesto: "Operador",
    percepciones: neto,
    gravado: neto,
    exento: 0,
    deducciones: 0,
    isrRetenido: 0,
    imssObrero: 0,
    infonavit: 0,
    otrosPagos: 0,
    neto,
    estatusSat: "Vigente",
    origen: "cfdi_dfn",
    ...overrides,
  };
}

describe("ejecutarFlujoConciliacionNomina", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("crea dispersiones por fecha desde CFDI vigentes, excluye cancelados y concilia contra el banco", async () => {
    mockListarDispersiones.mockResolvedValue([]);
    mockCargarRecibos.mockResolvedValue({
      recibos: [
        crearRecibo("1", "2026-11-01", 101680.2),
        crearRecibo("2", "2026-11-15", 101930.4),
        crearRecibo("3", "2026-11-30", 99133.4),
        crearRecibo("cancel", "2026-11-15", 5000, { estatusSat: "Cancelado" }),
        crearRecibo("resp-disp", "2026-11-30", 9999, { origen: "dispersion" }),
      ],
      origenPrincipal: "cfdi_dfn",
    });

    mockImportarDesdeRecibos.mockImplementation(
      async (p: { recibos: Array<{ fechaPago: string; neto: number }> }) => {
        const fecha = p.recibos[0]?.fechaPago ?? "";
        const total = p.recibos.reduce((a, r) => a + r.neto, 0);
        return {
          period_date: fecha,
          recibos: p.recibos.length,
          total,
          importacion: {
            id: `disp-${fecha}`,
            total,
            lineas: p.recibos.length,
            creada: true,
            advertencias: [],
          },
          conciliacion: {
            disbursement_id: `disp-${fecha}`,
            period_date: fecha,
            estado: "conciliado",
            total_dispersion: total,
            monto_banco: total,
            coberturas: [],
            coberturas_total: 0,
            cubierto: total,
            diferencia: 0,
            bank_transaction_id: `tx-${fecha}`,
            nota: "Conciliado al centavo.",
          },
          advertencias: [],
        };
      },
    );
    mockConciliarPendientes.mockResolvedValue([]);

    const res = await ejecutarFlujoConciliacionNomina({
      organizationId: "org-1",
      legalEntityId: "ent-1",
      userId: "user-1",
    });

    expect(res.fechasCfdi).toBe(3);
    expect(res.recibosCfdi).toBe(3);
    expect(res.conciliadas).toBe(3);
    expect(res.conDiferencia).toBe(0);
    expect(res.sinMovimiento).toBe(0);
    expect(mockImportarDesdeRecibos).toHaveBeenCalledTimes(3);
    expect(res.detalles.map((d) => [d.fechaPago, d.total])).toEqual([
      ["2026-11-01", 101680.2],
      ["2026-11-15", 101930.4],
      ["2026-11-30", 99133.4],
    ]);
  });

  it("no duplica dispersiones existentes: respeta las ya conciliadas y reconcilia las pendientes", async () => {
    const existentes: DispersionListada[] = [
      {
        id: "disp-ok",
        period_date: "2026-11-01",
        total: 101680.2,
        lineas: 19,
        concepto: "NOMINA",
        estado: "conciliado",
        diferencia: 0,
        nota: "Ya conciliada.",
        bank_transaction_id: "tx-1",
        banco_fecha: "2026-11-01",
        banco_monto: 101680.2,
      },
      {
        id: "disp-pend",
        period_date: "2026-11-15",
        total: 101930.4,
        lineas: 19,
        concepto: "NOMINA",
        estado: "pendiente",
        diferencia: null,
        nota: null,
        bank_transaction_id: null,
        banco_fecha: null,
        banco_monto: null,
      },
    ];
    mockListarDispersiones.mockResolvedValue(existentes);
    mockCargarRecibos.mockResolvedValue({
      recibos: [crearRecibo("1", "2026-11-01", 101680.2), crearRecibo("2", "2026-11-15", 101930.4)],
      origenPrincipal: "cfdi_dfn",
    });
    mockConciliarDispersion.mockResolvedValue({
      disbursement_id: "disp-pend",
      period_date: "2026-11-15",
      estado: "conciliado",
      total_dispersion: 101930.4,
      monto_banco: 101930.4,
      coberturas: [],
      coberturas_total: 0,
      cubierto: 101930.4,
      diferencia: 0,
      bank_transaction_id: "tx-2",
      nota: "Conciliada al centavo.",
    });
    mockConciliarPendientes.mockResolvedValue([
      {
        disbursement_id: "disp-extra",
        period_date: "2026-10-31",
        estado: "sin_movimiento",
        total_dispersion: 50000,
        monto_banco: null,
        coberturas: [],
        coberturas_total: 0,
        cubierto: null,
        diferencia: null,
        bank_transaction_id: null,
        nota: "Sin cargo bancario.",
      },
    ]);

    const res = await ejecutarFlujoConciliacionNomina({
      organizationId: "org-1",
      legalEntityId: "ent-1",
    });

    expect(mockImportarDesdeRecibos).not.toHaveBeenCalled();
    expect(mockConciliarDispersion).toHaveBeenCalledTimes(1);
    expect(mockConciliarDispersion).toHaveBeenCalledWith({
      disbursementId: "disp-pend",
      toleranciaDias: 5,
    });
    expect(res.omitidasYaConciliadas).toBe(1);
    expect(res.conciliadas).toBe(2);
    expect(res.sinMovimiento).toBe(1);
    expect(res.detalles.map((d) => d.accion)).toEqual([
      "ya_conciliada",
      "reconciliada_existente",
      "dispersion_sin_cfdi",
    ]);
  });
});
