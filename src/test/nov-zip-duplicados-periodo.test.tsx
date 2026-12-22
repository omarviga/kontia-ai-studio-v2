import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { strToU8, zipSync } from "fflate";
import type { SupabaseDuplicadosClient } from "@/kontia/services/xml/detectarDuplicadosLote";
import { sha256Hex } from "@/kontia/services/bandejaInteligente/dfn";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";

const RFC_EMPRESA = "HRA811221Q94";
const ORG_ID = "org-nov-test";
const ENT_ID = "ent-nov-test";

const uuidDe = (prefijo: string, n: number) =>
  `${prefijo.padStart(8, "0")}-1111-4111-8111-${String(n).padStart(12, "0")}`;

function xmlIngreso(uuid: string, folio: number, extra = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  Version="4.0" Serie="F" Folio="${folio}" Fecha="2026-11-15T10:00:00"
  SubTotal="1000.00" Total="1160.00" Moneda="MXN" TipoDeComprobante="I"
  MetodoPago="PUE" FormaPago="03" LugarExpedicion="38000" Exportacion="01">
  <cfdi:Emisor Rfc="${RFC_EMPRESA}" Nombre="EMPRESA PRUEBA SA" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="XAXX010101000" Nombre="PUBLICO EN GENERAL" DomicilioFiscalReceptor="38000" RegimenFiscalReceptor="616" UsoCFDI="S01"/>
  <cfdi:Conceptos>
    <cfdi:Concepto ClaveProdServ="84111506" Cantidad="1" ClaveUnidad="ACT" Descripcion="Servicio ${folio}${extra}" ValorUnitario="1000.00" Importe="1000.00" ObjetoImp="02">
      <cfdi:Impuestos>
        <cfdi:Traslados>
          <cfdi:Traslado Base="1000.00" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="160.00"/>
        </cfdi:Traslados>
      </cfdi:Impuestos>
    </cfdi:Concepto>
  </cfdi:Conceptos>
  <cfdi:Impuestos TotalImpuestosTrasladados="160.00">
    <cfdi:Traslados>
      <cfdi:Traslado Base="1000.00" Impuesto="002" TipoFactor="Tasa" TasaOCuota="0.160000" Importe="160.00"/>
    </cfdi:Traslados>
  </cfdi:Impuestos>
  <cfdi:Complemento>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-11-15T10:01:00" RfcProvCertif="SAT970701NN3" SelloCFD="abc" NoCertificadoSAT="00001000000504465028" SelloSAT="def"/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

function xmlNomina(uuid: string, emp: number): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4"
  xmlns:nomina12="http://www.sat.gob.mx/nomina12"
  xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  Version="4.0" Fecha="2026-11-15T12:00:00" SubTotal="5000.00" Descuento="500.00"
  Total="4500.00" Moneda="MXN" TipoDeComprobante="N" LugarExpedicion="38000" Exportacion="01">
  <cfdi:Emisor Rfc="${RFC_EMPRESA}" Nombre="EMPRESA PRUEBA SA" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="PEPJ800101${String(emp).padStart(3, "0")}" Nombre="TRABAJADOR ${emp}" DomicilioFiscalReceptor="38000" RegimenFiscalReceptor="605" UsoCFDI="CN01"/>
  <cfdi:Conceptos>
    <cfdi:Concepto ClaveProdServ="84111505" Cantidad="1" ClaveUnidad="ACT" Descripcion="Pago de nómina" ValorUnitario="5000.00" Importe="5000.00" Descuento="500.00" ObjetoImp="01"/>
  </cfdi:Conceptos>
  <cfdi:Complemento>
    <nomina12:Nomina Version="1.2" TipoNomina="O" FechaPago="2026-11-15" FechaInicialPago="2026-11-01" FechaFinalPago="2026-11-15" NumDiasPagados="15" TotalPercepciones="5000.00" TotalDeducciones="500.00">
      <nomina12:Receptor Curp="PEPJ800101HDFRRL01" TipoContrato="01" TipoRegimen="02" NumEmpleado="${emp}" PeriodicidadPago="04" ClaveEntFed="GUA"/>
    </nomina12:Nomina>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-11-15T12:01:00" RfcProvCertif="SAT970701NN3" SelloCFD="abc" NoCertificadoSAT="00001000000504465028" SelloSAT="def"/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

function xmlRep(uuid: string, idx: number): string {
  const relUuid = uuidDe("00000001", idx);
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4"
  xmlns:pago20="http://www.sat.gob.mx/Pagos20"
  xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  Version="4.0" Fecha="2026-11-20T12:00:00" SubTotal="0" Total="0" Moneda="XXX"
  TipoDeComprobante="P" LugarExpedicion="38000" Exportacion="01">
  <cfdi:Emisor Rfc="${RFC_EMPRESA}" Nombre="EMPRESA PRUEBA SA" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="XAXX010101000" Nombre="PUBLICO EN GENERAL" DomicilioFiscalReceptor="38000" RegimenFiscalReceptor="616" UsoCFDI="CP01"/>
  <cfdi:Conceptos>
    <cfdi:Concepto ClaveProdServ="84111506" Cantidad="1" ClaveUnidad="ACT" Descripcion="Pago" ValorUnitario="0" Importe="0" ObjetoImp="01"/>
  </cfdi:Conceptos>
  <cfdi:Complemento>
    <pago20:Pagos Version="2.0">
      <pago20:Totales MontoTotalPagos="1160.00"/>
      <pago20:Pago FechaPago="2026-11-20T12:00:00" FormaDePagoP="03" MonedaP="MXN" Monto="1160.00">
        <pago20:DoctoRelacionado IdDocumento="${relUuid}" MonedaDR="MXN" EquivalenciaDR="1" NumParcialidad="1" ImpSaldoAnt="1160.00" ImpPagado="1160.00" ImpSaldoInsoluto="0.00" ObjetoImpDR="02"/>
      </pago20:Pago>
    </pago20:Pagos>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-11-20T12:01:00" RfcProvCertif="SAT970701NN3" SelloCFD="abc" NoCertificadoSAT="00001000000504465028" SelloSAT="def"/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

const mocks = vi.hoisted(() => ({
  detectarDuplicadosLote: vi.fn(),
  savePreparedInvoice: vi.fn(),
  enrutarYGuardarCfdiXml: vi.fn(),
  importarRep: vi.fn(),
  cargarCfdisUnificados: vi.fn(),
}));

vi.mock("@/kontia/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "user-test" },
    activeRole: "owner",
    activeOrganization: { id: ORG_ID, name: "Org Test" },
    activeLegalEntity: { id: ENT_ID, rfc: RFC_EMPRESA, legal_name: "EMPRESA PRUEBA SA" },
  }),
}));

vi.mock("@/kontia/services/xml/detectarDuplicadosLote", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/xml/detectarDuplicadosLote")>();
  return {
    ...actual,
    detectarDuplicadosLote: mocks.detectarDuplicadosLote,
  };
});

vi.mock("@/kontia/services/invoiceImport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/invoiceImport")>();
  return {
    ...actual,
    savePreparedInvoice: mocks.savePreparedInvoice,
  };
});

vi.mock("@/kontia/services/xml/enrutarCfdiXml", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/xml/enrutarCfdiXml")>();
  return {
    ...actual,
    enrutarYGuardarCfdiXml: mocks.enrutarYGuardarCfdiXml,
  };
});

vi.mock("@/kontia/services/repService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/repService")>();
  return {
    ...actual,
    importarRep: mocks.importarRep,
  };
});

vi.mock("@/kontia/services/contabilidad/capaDatosCfdi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/contabilidad/capaDatosCfdi")>();
  return {
    ...actual,
    cargarCfdisUnificados: mocks.cargarCfdisUnificados,
  };
});

import { InvoiceImportPanel } from "@/kontia/components/facturas/InvoiceImportPanel";
import FacturasPage from "@/kontia/pages/FacturasPage";

function buildFakeSupabaseDuplicados(seed: {
  cfdi?: Array<{ uuid: string; xml_hash: string; sat_status?: string }>;
  reps?: Array<{ uuid: string; xml_hash: string; status?: string }>;
  dfn?: Array<{ id: string; uuid_cfdi: string; workflow_status?: string; xml_hash?: string }>;
}): SupabaseDuplicadosClient {
  const filtrarTabla = (tabla: string) => {
    const filtros: Record<string, string | string[]> = {};
    const chain = {
      eq(col: string, val: string) {
        filtros[col] = val;
        return chain;
      },
      in(col: string, vals: string[]) {
        filtros[col] = vals;
        let rows: Array<Record<string, unknown>> = [];
        if (tabla === "cfdi_documents") {
          rows = (seed.cfdi ?? []) as unknown as Array<Record<string, unknown>>;
        } else if (tabla === "payment_complements") {
          rows = (seed.reps ?? []) as unknown as Array<Record<string, unknown>>;
        } else if (tabla === "fiscal_documents") {
          rows = (seed.dfn ?? []).map((d) => ({
            id: d.id,
            uuid_cfdi: d.uuid_cfdi,
            workflow_status: d.workflow_status,
          }));
        } else if (tabla === "sat_metadata") {
          rows = (seed.dfn ?? [])
            .filter((d) => Boolean(d.xml_hash))
            .map((d) => ({ fiscal_document_id: d.id, xml_hash: d.xml_hash }));
        }
        const match = rows.filter((r) => vals.includes(String(r[col] ?? "")));
        return Promise.resolve({ data: match, error: null });
      },
    };
    return chain;
  };

  return {
    from(tabla: string) {
      return {
        select() {
          return filtrarTabla(tabla);
        },
      };
    },
  };
}

function makeCfdiUnificado(uuid: string, fecha: string, emitida: boolean): CfdiUnificado {
  return {
    id: uuid,
    uuid,
    cfdiType: "I",
    fecha,
    emisor: { rfc: emitida ? RFC_EMPRESA : "PROV010101AAA", nombre: "EMISOR" },
    receptor: { rfc: emitida ? "CLI010101AAA" : RFC_EMPRESA, nombre: "RECEPTOR" },
    subtotal: 1000,
    total: 1160,
    moneda: "MXN",
    impuestos: {
      trasladados: { iva: 160, ieps: 0 },
      retenidos: { isr: 0, iva: 0 },
    },
    tieneXml: true,
    hallazgosFiscales: [],
    estadoCierre: {
      operativo: "vigente",
      contable: "contabilizada",
      fiscal: "sin_hallazgos",
    },
    conceptos: [],
  } as unknown as CfdiUnificado;
}

describe("Regresión Nov.zip: duplicados por UUID/hash y filtro completo de periodo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("detecta duplicados en servidor (UUID y hash XML) y dentro del mismo lote para I, N y P", async () => {
    const uuidI1 = uuidDe("1", 1);
    const uuidI2 = uuidDe("1", 2);
    const uuidI3 = uuidDe("1", 3);
    const uuidN1 = uuidDe("2", 1);
    const uuidP1 = uuidDe("3", 1);
    const hashNomina = sha256Hex("xml-nomina-existente-hash");

    const sb = buildFakeSupabaseDuplicados({
      cfdi: [
        { uuid: uuidI1, xml_hash: "hash-i1", sat_status: "vigente" }, // UUID exacto
        { uuid: uuidDe("9", 99), xml_hash: "hash-i2", sat_status: "vigente" }, // Hash exacto
      ],
      dfn: [{ id: "dfn-1", uuid_cfdi: uuidN1, workflow_status: "APPROVED", xml_hash: hashNomina }],
      reps: [{ uuid: uuidP1, xml_hash: "hash-p1", status: "imported" }],
    });

    const { detectarDuplicadosLote: detectarReal } = await vi.importActual<
      typeof import("@/kontia/services/xml/detectarDuplicadosLote")
    >("@/kontia/services/xml/detectarDuplicadosLote");

    const res = await detectarReal({
      organizationId: ORG_ID,
      legalEntityId: ENT_ID,
      supabase: sb,
      items: [
        { index: 0, tipoCfdi: "I", uuid: uuidI1.toLowerCase(), xmlHash: "hash-i1" }, // dup servidor UUID
        { index: 1, tipoCfdi: "I", uuid: uuidI2, xmlHash: "hash-i2" }, // dup servidor HASH
        { index: 2, tipoCfdi: "I", uuid: uuidI3, xmlHash: "hash-i3" }, // nuevo
        { index: 3, tipoCfdi: "I", uuid: uuidI3, xmlHash: "hash-i3" }, // dup lote
        { index: 4, tipoCfdi: "N", uuid: uuidDe("2", 99), xmlHash: hashNomina }, // dup DFN HASH
        { index: 5, tipoCfdi: "P", uuid: uuidP1, xmlHash: "hash-p1" }, // dup REP UUID
      ],
    });

    expect(res.totalDuplicados).toBe(5);
    expect(res.duplicadosServidor).toBe(4);
    expect(res.duplicadosLote).toBe(1);
    expect(res.nuevos).toBe(1);
    expect(res.porIndice.get(0)?.por).toBe("uuid");
    expect(res.porIndice.get(1)?.por).toBe("hash");
    expect(res.porIndice.get(2)).toBeUndefined(); // único nuevo
    expect(res.porIndice.get(3)?.origen).toBe("lote");
    expect(res.porIndice.get(4)?.por).toBe("hash");
    expect(res.porIndice.get(5)?.por).toBe("uuid");
  });

  it("Nov.zip (156 XML: 97 I, 57 N, 2 P) marca duplicados en vista previa, acepta los 57 N y confirma solo nuevos", async () => {
    const archivos: Record<string, Uint8Array> = {};
    // 97 facturas I
    for (let i = 1; i <= 97; i++) {
      archivos[`I_${i}.xml`] = strToU8(xmlIngreso(uuidDe("00000001", i), i));
    }
    // 57 nóminas N
    for (let n = 1; n <= 57; n++) {
      archivos[`N_${n}.xml`] = strToU8(xmlNomina(uuidDe("00000002", n), n));
    }
    // 2 REP P
    for (let p = 1; p <= 2; p++) {
      archivos[`P_${p}.xml`] = strToU8(xmlRep(uuidDe("00000003", p), p));
    }

    const zipBytes = zipSync(archivos);
    const zipFile = new File([zipBytes], "Nov.zip", { type: "application/zip" });

    // Simulamos 27 I ya existentes (20 UUID + 5 hash + 2 lote), 10 N existentes, 1 P existente => 38 duplicados, 118 nuevos.
    mocks.detectarDuplicadosLote.mockImplementation(
      async ({ items }: { items: Array<{ index: number; tipoCfdi: string; uuid: string }> }) => {
        const porIndice = new Map();
        let dupSrv = 0;
        let dupLote = 0;
        let iSeen = 0;
        let nSeen = 0;
        let pSeen = 0;
        for (const it of items) {
          if (it.tipoCfdi === "I") {
            iSeen++;
            if (iSeen <= 20) {
              dupSrv++;
              porIndice.set(it.index, {
                duplicado: true,
                origen: "servidor",
                por: "uuid",
                motivo: "Duplicado en servidor: ya existe por UUID (vigente).",
              });
            } else if (iSeen <= 25) {
              dupSrv++;
              porIndice.set(it.index, {
                duplicado: true,
                origen: "servidor",
                por: "hash",
                motivo: "Duplicado en servidor: ya existe por huella (hash) XML.",
              });
            } else if (iSeen <= 27) {
              dupLote++;
              porIndice.set(it.index, {
                duplicado: true,
                origen: "lote",
                por: "uuid",
                motivo: "Duplicado dentro de este lote: UUID repetido en la selección.",
              });
            }
          } else if (it.tipoCfdi === "N") {
            nSeen++;
            if (nSeen <= 10) {
              dupSrv++;
              porIndice.set(it.index, {
                duplicado: true,
                origen: "servidor",
                por: "uuid",
                motivo: "Duplicado en servidor: ya existe por UUID (APPROVED).",
              });
            }
          } else if (it.tipoCfdi === "P") {
            pSeen++;
            if (pSeen === 1) {
              dupSrv++;
              porIndice.set(it.index, {
                duplicado: true,
                origen: "servidor",
                por: "uuid",
                motivo: "Duplicado en servidor: ya existe por UUID (imported).",
              });
            }
          }
        }
        return {
          porIndice,
          totalDuplicados: dupSrv + dupLote,
          duplicadosServidor: dupSrv,
          duplicadosLote: dupLote,
          nuevos: items.length - dupSrv - dupLote,
        };
      },
    );

    mocks.savePreparedInvoice.mockResolvedValue({ id: "saved-i", status: "imported" });
    mocks.enrutarYGuardarCfdiXml.mockResolvedValue({
      tipo: "N",
      destino: "nomina_dfn",
      status: "imported",
      uuid: "UUID-N",
    });
    mocks.importarRep.mockResolvedValue({ advertencias: [], sin_relacionar: [] });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <InvoiceImportPanel
            org={ORG_ID}
            entity={ENT_ID}
            rfc={RFC_EMPRESA}
            direction="auto"
            defaultOpen
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText(/Seleccionar archivos/i) as HTMLInputElement;
    // jsdom File.prototype.arrayBuffer polyfill safeguard
    if (!zipFile.arrayBuffer) {
      Object.defineProperty(zipFile, "arrayBuffer", {
        value: async () => zipBytes.buffer,
      });
    }
    fireEvent.change(input, { target: { files: [zipFile] } });

    await waitFor(
      () => {
        expect(
          screen.getByRole("button", {
            name: /Confirmar importación de 118 archivo\(s\) nuevo\(s\)/i,
          }),
        ).toBeInTheDocument();
      },
      { timeout: 15000 },
    );

    expect(screen.getByText(/Solo duplicados \(38\)/i)).toBeInTheDocument();
    expect(screen.getByText(/156 seleccionados/i)).toBeInTheDocument();

    // Confirmar solo los nuevos (118) — nunca los 38 duplicados.
    fireEvent.click(
      screen.getByRole("button", { name: /Confirmar importación de 118 archivo\(s\) nuevo\(s\)/i }),
    );

    await waitFor(
      () => {
        expect(screen.getByText(/118 importadas · 38 duplicados omitidos/i)).toBeInTheDocument();
      },
      { timeout: 15000 },
    );

    expect(mocks.savePreparedInvoice).toHaveBeenCalledTimes(70);
    expect(mocks.enrutarYGuardarCfdiXml).toHaveBeenCalledTimes(47);
    expect(mocks.importarRep).toHaveBeenCalledTimes(1);
  }, 20000);

  it("FacturasPage recarga periodo completo desde servidor y actualiza conteos reales de pestañas al filtrar 01/11–30/11", async () => {
    const dic50 = Array.from({ length: 50 }, (_, i) =>
      makeCfdiUnificado(uuidDe("00000012", i + 1), "2026-12-05", i < 40),
    );
    const nov97 = Array.from({ length: 97 }, (_, i) =>
      makeCfdiUnificado(uuidDe("00000011", i + 1), "2026-11-15", i < 70),
    );

    mocks.cargarCfdisUnificados.mockImplementation(
      async (opts: { desde?: string; hasta?: string; cargarTodo?: boolean }) => {
        if (opts.desde === "2026-11-01" && opts.hasta === "2026-11-30") {
          return {
            items: nov97,
            total: 97,
            limite: 2000,
            offset: 0,
            conteos: { todas: 97, emitidas: 70, recibidas: 27 },
          };
        }
        return {
          items: dic50,
          total: 50,
          limite: 2000,
          offset: 0,
          conteos: { todas: 50, emitidas: 40, recibidas: 10 },
        };
      },
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <FacturasPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Carga inicial: 50/40/10 · 2026-12
    await waitFor(() => {
      expect(screen.getByText(/50 de 50 comprobantes · 2026-12/i)).toBeInTheDocument();
    });

    // Cambiar filtro de fechas a 01/11 - 30/11
    fireEvent.change(screen.getByLabelText(/^Desde$/i), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText(/^Hasta$/i), { target: { value: "2026-11-30" } });

    await waitFor(() => {
      expect(screen.getByText(/97 de 97 comprobantes · 2026-11/i)).toBeInTheDocument();
    });

    // Verificar que se pidió al servidor el periodo completo con cargarTodo: true
    expect(mocks.cargarCfdisUnificados).toHaveBeenLastCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        legalEntityId: ENT_ID,
        rfc: RFC_EMPRESA,
        desde: "2026-11-01",
        hasta: "2026-11-30",
        cargarTodo: true,
      }),
    );

    // Conteos reales en pestañas (no 50/40/10!)
    expect(screen.getByRole("tab", { name: /Todas\s*97/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Emitidas\s*70/i })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Recibidas\s*27/i })).toBeInTheDocument();
  });
});
