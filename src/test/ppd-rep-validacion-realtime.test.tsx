import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  validarAsignacionFacturasPpd,
  validarComplementoPago,
} from "@/kontia/services/validacionPago";
import {
  notificarActualizacionPpdRep,
  useRepRealtimeSync,
} from "@/kontia/hooks/useRepRealtimeSync";

const supabaseMock = vi.hoisted(() => ({
  from: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => supabaseMock,
}));

import { estadoPagoPpd } from "@/kontia/services/pagosPpd";

describe("validarComplementoPago — validación estricta REP 2.0", () => {
  const catalogos = {
    formas: new Set(["01", "02", "03", "99"]),
    metodos: new Set(["PUE", "PPD"]),
  };

  it("acepta un complemento MXN consistente sin hallazgos", () => {
    const hallazgos = validarComplementoPago(
      {
        payment_form: "03",
        currency: "MXN",
        tipo_cambio: 1,
        doctos: [
          {
            id_documento: "11111111-1111-1111-1111-111111111111",
            num_parcialidad: 1,
            imp_saldo_ant: 1000,
            imp_pagado: 400,
            imp_saldo_insoluto: 600,
          },
        ],
      },
      catalogos,
    );
    expect(hallazgos).toHaveLength(0);
  });

  it("detecta NaN/Infinity en importes, parcialidad no entera, sobrepago y saldos negativos", () => {
    const hallazgos = validarComplementoPago(
      {
        payment_form: "03",
        currency: "MXN",
        tipo_cambio: 1,
        doctos: [
          {
            id_documento: "22222222-2222-2222-2222-222222222222",
            num_parcialidad: 1.5,
            imp_saldo_ant: Number.NaN,
            imp_pagado: 100,
            imp_saldo_insoluto: 0,
          },
          {
            id_documento: "33333333-3333-3333-3333-333333333333",
            num_parcialidad: 0,
            imp_saldo_ant: -10,
            imp_pagado: 0,
            imp_saldo_insoluto: -10,
          },
          {
            id_documento: "44444444-4444-4444-4444-444444444444",
            num_parcialidad: 1,
            imp_saldo_ant: 500,
            imp_pagado: 600,
            imp_saldo_insoluto: 0,
          },
        ],
      },
      catalogos,
    );
    const reglas = hallazgos.map((h) => h.regla);
    expect(reglas).toContain("PAGO-REP-PARCIALIDAD-INVALIDA");
    expect(reglas).toContain("PAGO-REP-MONTO-INVALIDO");
    expect(reglas).toContain("PAGO-REP-SALDO-ANT-NEGATIVO");
    expect(reglas).toContain("PAGO-REP-IMPORTE-INVALIDO");
    expect(reglas).toContain("PAGO-REP-SALDO-INSOLUTO-NEGATIVO");
    expect(reglas).toContain("PAGO-REP-SOBREPAGO");
    expect(reglas).toContain("PAGO-REP-SALDO-INCONSISTENTE");
  });

  it("advierte sobre duplicados (id_documento, num_parcialidad), UUID vacío y tipo de cambio", () => {
    const hallazgos = validarComplementoPago(
      {
        payment_form: "03",
        currency: "MXN",
        tipo_cambio: 18.5,
        doctos: [
          {
            id_documento: "",
            num_parcialidad: 1,
            imp_saldo_ant: 100,
            imp_pagado: 100,
            imp_saldo_insoluto: 0,
          },
          {
            id_documento: "aaaa-bbbb",
            num_parcialidad: 1,
            imp_saldo_ant: 100,
            imp_pagado: 50,
            imp_saldo_insoluto: 50,
          },
          {
            id_documento: "AAAA-BBBB",
            num_parcialidad: 1,
            imp_saldo_ant: 50,
            imp_pagado: 50,
            imp_saldo_insoluto: 0,
          },
        ],
      },
      catalogos,
    );
    const reglas = hallazgos.map((h) => h.regla);
    expect(reglas).toContain("PAGO-REP-TIPO-CAMBIO-MXN");
    expect(reglas).toContain("PAGO-REP-DOCTO-SIN-UUID");
    expect(reglas).toContain("PAGO-REP-DOCTO-PARCIALIDAD-DUPLICADA");
  });
});

describe("validarAsignacionFacturasPpd — validación en vivo de asignación", () => {
  const f1 = {
    id: "fac-1",
    uuid: "11111111-aaaa-bbbb-cccc-000000000001",
    clienteRfc: "CLI010101AA1",
    saldoCents: 100000,
    siguienteParcialidad: 2,
  };
  const f2 = {
    id: "fac-2",
    uuid: "22222222-aaaa-bbbb-cccc-000000000002",
    clienteRfc: "CLI010101AA1",
    saldoCents: 50000,
    siguienteParcialidad: 1,
  };
  const fOtroCliente = {
    id: "fac-3",
    uuid: "33333333-aaaa-bbbb-cccc-000000000003",
    clienteRfc: "OTR020202BB2",
    saldoCents: 20000,
    siguienteParcialidad: 1,
  };

  it("acepta facturas del mismo cliente con importes válidos", () => {
    const res = validarAsignacionFacturasPpd([f1, f2], { "fac-1": 40000, "fac-2": 50000 });
    expect(res.ok).toBe(true);
    expect(res.totalCents).toBe(90000);
    expect(res.clienteRfc).toBe("CLI010101AA1");
    expect(res.clientesMezclados).toBe(false);
    expect(res.erroresPorFactura).toEqual({});
  });

  it("bloquea selección vacía, mezcla de clientes, sobrepago y parcialidad inválida", () => {
    expect(validarAsignacionFacturasPpd([], {}).ok).toBe(false);

    const mezclados = validarAsignacionFacturasPpd([f1, fOtroCliente], {
      "fac-1": 10000,
      "fac-3": 10000,
    });
    expect(mezclados.ok).toBe(false);
    expect(mezclados.clientesMezclados).toBe(true);

    const excede = validarAsignacionFacturasPpd([f1, f2], {
      "fac-1": 120000,
      "fac-2": 0,
    });
    expect(excede.ok).toBe(false);
    expect(excede.erroresPorFactura["fac-1"]).toContain("Excede el saldo");
    expect(excede.erroresPorFactura["fac-2"]).toContain("mayor a $0.00");

    const parcialidadMala = validarAsignacionFacturasPpd([{ ...f1, siguienteParcialidad: 0 }], {
      "fac-1": 1000,
    });
    expect(parcialidadMala.ok).toBe(false);
    expect(parcialidadMala.erroresPorFactura["fac-1"]).toContain("Parcialidad inválida");
  });
});

describe("estadoPagoPpd — ignora complementos sustituidos o rechazados", () => {
  beforeEach(() => {
    supabaseMock.from.mockReset();
  });

  it("no duplica pagado ni parcialidades cuando existe una versión superseded o rejected", async () => {
    supabaseMock.from.mockImplementation((table: string) => {
      if (table === "payment_complement_documents") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  cfdi_document_id: "cfdi-1",
                  related_cfdi_uuid: "UUID-CFDI-1",
                  partiality_number: 1,
                  imp_pagado: 500,
                  imp_saldo_insoluto: 500,
                  payment_complement_id: "comp-old",
                },
                {
                  cfdi_document_id: "cfdi-1",
                  related_cfdi_uuid: "UUID-CFDI-1",
                  partiality_number: 1,
                  imp_pagado: 500,
                  imp_saldo_insoluto: 500,
                  payment_complement_id: "comp-rejected",
                },
                {
                  cfdi_document_id: "cfdi-1",
                  related_cfdi_uuid: "UUID-CFDI-1",
                  partiality_number: 1,
                  imp_pagado: 500,
                  imp_saldo_insoluto: 500,
                  payment_complement_id: "comp-v2",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "payment_complements") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                { id: "comp-old", uuid: "REP-OLD", is_current: false, status: "superseded" },
                { id: "comp-rejected", uuid: "REP-REJ", is_current: true, status: "rejected" },
                { id: "comp-v2", uuid: "REP-V2", is_current: true, status: "validated" },
              ],
              error: null,
            }),
          }),
        };
      }
      throw new Error(`Tabla inesperada: ${table}`);
    });

    const mapa = await estadoPagoPpd(["cfdi-1"]);
    const estado = mapa.get("cfdi-1");
    expect(estado).toBeDefined();
    expect(estado?.pagado).toBe(500);
    expect(estado?.saldo_insoluto).toBe(500);
    expect(estado?.parcialidades).toBe(1);
    expect(estado?.complementos).toEqual(["REP-V2"]);
    expect(estado?.liquidada).toBe(false);
  });

  it("propaga el error si falla la lectura de payment_complements", async () => {
    supabaseMock.from.mockImplementation((table: string) => {
      if (table === "payment_complement_documents") {
        return {
          select: () => ({
            in: async () => ({
              data: [
                {
                  cfdi_document_id: "cfdi-1",
                  related_cfdi_uuid: "UUID-1",
                  partiality_number: 1,
                  imp_pagado: 100,
                  imp_saldo_insoluto: 0,
                  payment_complement_id: "comp-1",
                },
              ],
              error: null,
            }),
          }),
        };
      }
      if (table === "payment_complements") {
        return {
          select: () => ({
            in: async () => ({
              data: null,
              error: { message: "RLS denegado" },
            }),
          }),
        };
      }
      throw new Error(`Tabla inesperada: ${table}`);
    });

    await expect(estadoPagoPpd(["cfdi-1"])).rejects.toThrow("RLS denegado");
  });
});

describe("useRepRealtimeSync — sincronización en tiempo real PPD/REP", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    supabaseMock.channel.mockReset();
    supabaseMock.removeChannel.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("agrupa eventos locales con debounce y filtra por empresa activa", () => {
    const onUpdate = vi.fn();
    supabaseMock.channel.mockReturnValue(null);

    const { unmount } = renderHook(() =>
      useRepRealtimeSync({
        organizationId: "org-1",
        legalEntityId: "ent-A",
        debounceMs: 200,
        onUpdate,
      }),
    );

    act(() => {
      // Otra empresa: debe ignorarse.
      notificarActualizacionPpdRep({
        organizationId: "org-1",
        legalEntityId: "ent-B",
        motivo: "otro",
      });
      vi.advanceTimersByTime(250);
    });
    expect(onUpdate).not.toHaveBeenCalled();

    act(() => {
      notificarActualizacionPpdRep({
        organizationId: "org-1",
        legalEntityId: "ent-A",
        motivo: "collection_created",
      });
      notificarActualizacionPpdRep({
        organizationId: "org-1",
        legalEntityId: "ent-A",
        motivo: "rep_xml_validated",
      });
      vi.advanceTimersByTime(250);
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    unmount();
  });

  it("se suscribe a postgres_changes de las tablas PPD/REP y limpia el canal al desmontar", () => {
    const listeners: Array<(payload: { new?: Record<string, unknown> }) => void> = [];
    const mockChannel = {
      on: vi.fn((_type, _filter, cb) => {
        listeners.push(cb);
        return mockChannel;
      }),
      subscribe: vi.fn(() => mockChannel),
      unsubscribe: vi.fn(),
    };
    supabaseMock.channel.mockReturnValue(mockChannel);
    const onUpdate = vi.fn();

    const { unmount } = renderHook(() =>
      useRepRealtimeSync({
        organizationId: "org-1",
        legalEntityId: "ent-A",
        debounceMs: 100,
        onUpdate,
      }),
    );

    expect(mockChannel.on).toHaveBeenCalledTimes(5);
    expect(mockChannel.subscribe).toHaveBeenCalledTimes(1);

    act(() => {
      listeners[0]?.({ new: { legal_entity_id: "ent-A", id: "col-1" } });
      vi.advanceTimersByTime(150);
    });
    expect(onUpdate).toHaveBeenCalledTimes(1);

    unmount();
    expect(supabaseMock.removeChannel).toHaveBeenCalledWith(mockChannel);
  });
});
