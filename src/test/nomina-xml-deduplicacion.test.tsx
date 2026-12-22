import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { strToU8, zipSync } from "fflate";
import { sha256Hex } from "@/kontia/services/bandejaInteligente/dfn";
import type {
  detectarDuplicadosLote,
  SupabaseDuplicadosClient,
} from "@/kontia/services/xml/detectarDuplicadosLote";
import {
  confirmarPaqueteRecibosNomina,
  prepararPaqueteRecibosNomina,
} from "@/kontia/services/nomina/importarRecibosXmlNomina";

const ORG_ID = "org-nomina-dup";
const ENT_ID = "ent-nomina-dup";
const RFC_EMPRESA = "HRA811221Q94";
const USER_ID = "user-nomina-dup";

const uuidDe = (prefijo: string, n: number) =>
  `${prefijo.padStart(8, "0")}-2222-4222-8222-${String(n).padStart(12, "0")}`;

function xmlNomina(params: {
  uuid: string;
  emp: number;
  rfcEmisor?: string;
  rfcReceptor?: string;
  fechaPago?: string;
  percepcion?: number;
  isr?: number;
  extra?: string;
}): string {
  const percepcion = params.percepcion ?? 5000;
  const isr = params.isr ?? 450;
  const total = Math.round((percepcion - isr) * 100) / 100;
  const fechaPago = params.fechaPago ?? "2026-11-15";
  const rfcEmisor = params.rfcEmisor ?? RFC_EMPRESA;
  const rfcReceptor = params.rfcReceptor ?? `PEPJ800101${String(params.emp).padStart(3, "0")}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4"
  xmlns:nomina12="http://www.sat.gob.mx/nomina12"
  xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  Version="4.0" Fecha="${fechaPago}T12:00:00" SubTotal="${percepcion.toFixed(2)}" Descuento="${isr.toFixed(2)}"
  Total="${total.toFixed(2)}" Moneda="MXN" TipoDeComprobante="N" LugarExpedicion="38000" Exportacion="01">
  <cfdi:Emisor Rfc="${rfcEmisor}" Nombre="EMPRESA NOMINA SA" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="${rfcReceptor}" Nombre="EMPLEADO ${params.emp}${params.extra ?? ""}" DomicilioFiscalReceptor="38000" RegimenFiscalReceptor="605" UsoCFDI="CN01"/>
  <cfdi:Conceptos>
    <cfdi:Concepto ClaveProdServ="84111505" Cantidad="1" ClaveUnidad="ACT" Descripcion="Pago de nómina" ValorUnitario="${percepcion.toFixed(2)}" Importe="${percepcion.toFixed(2)}" Descuento="${isr.toFixed(2)}" ObjetoImp="01"/>
  </cfdi:Conceptos>
  <cfdi:Complemento>
    <nomina12:Nomina Version="1.2" TipoNomina="O" FechaPago="${fechaPago}" FechaInicialPago="2026-11-01" FechaFinalPago="${fechaPago}" NumDiasPagados="15" TotalPercepciones="${percepcion.toFixed(2)}" TotalDeducciones="${isr.toFixed(2)}">
      <nomina12:Receptor Curp="PEPJ800101HDFRRL01" TipoContrato="01" TipoRegimen="02" NumEmpleado="${params.emp}" PeriodicidadPago="04" ClaveEntFed="GUA"/>
      <nomina12:Percepciones TotalSueldos="${percepcion.toFixed(2)}" TotalGravado="${percepcion.toFixed(2)}" TotalExento="0.00">
        <nomina12:Percepcion TipoPercepcion="001" Clave="001" Concepto="Sueldo" ImporteGravado="${percepcion.toFixed(2)}" ImporteExento="0.00"/>
      </nomina12:Percepciones>
      <nomina12:Deducciones TotalImpuestosRetenidos="${isr.toFixed(2)}">
        <nomina12:Deduccion TipoDeduccion="002" Clave="002" Concepto="ISR" Importe="${isr.toFixed(2)}"/>
      </nomina12:Deducciones>
    </nomina12:Nomina>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${params.uuid}" FechaTimbrado="${fechaPago}T12:01:00" RfcProvCertif="SAT970701NN3" SelloCFD="abc" NoCertificadoSAT="00001000000504465028" SelloSAT="def"/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

function xmlIngreso(uuid: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" xmlns:tfd="http://www.sat.gob.mx/TimbreFiscalDigital"
  Version="4.0" Fecha="2026-11-15T10:00:00" SubTotal="1000.00" Total="1160.00" Moneda="MXN"
  TipoDeComprobante="I" MetodoPago="PUE" FormaPago="03" LugarExpedicion="38000" Exportacion="01">
  <cfdi:Emisor Rfc="${RFC_EMPRESA}" Nombre="EMPRESA NOMINA SA" RegimenFiscal="601"/>
  <cfdi:Receptor Rfc="XAXX010101000" Nombre="PUBLICO EN GENERAL" DomicilioFiscalReceptor="38000" RegimenFiscalReceptor="616" UsoCFDI="S01"/>
  <cfdi:Conceptos>
    <cfdi:Concepto ClaveProdServ="84111506" Cantidad="1" ClaveUnidad="ACT" Descripcion="Servicio" ValorUnitario="1000.00" Importe="1000.00" ObjetoImp="01"/>
  </cfdi:Conceptos>
  <cfdi:Complemento>
    <tfd:TimbreFiscalDigital Version="1.1" UUID="${uuid}" FechaTimbrado="2026-11-15T10:01:00" RfcProvCertif="SAT970701NN3" SelloCFD="abc" NoCertificadoSAT="00001000000504465028" SelloSAT="def"/>
  </cfdi:Complemento>
</cfdi:Comprobante>`;
}

function buildFakeSupabaseDfn(
  seed: Array<{ id: string; uuid_cfdi: string; workflow_status?: string; xml_hash?: string }>,
  opts?: { errorMsg?: string },
): SupabaseDuplicadosClient {
  const buildChain = (tabla: string) => {
    const chain = {
      eq() {
        return chain;
      },
      in(col: string, vals: string[]) {
        if (opts?.errorMsg) {
          return Promise.resolve({ data: null, error: { message: opts.errorMsg } });
        }
        let rows: Array<Record<string, unknown>> = [];
        if (tabla === "fiscal_documents") {
          rows = seed.map((d) => ({
            id: d.id,
            uuid_cfdi: d.uuid_cfdi,
            workflow_status: d.workflow_status ?? "APPROVED",
          }));
        } else if (tabla === "sat_metadata") {
          rows = seed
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
          return buildChain(tabla);
        },
      };
    },
  };
}

const uiMocks = vi.hoisted(() => ({
  detectarDuplicadosLote: null as null | typeof detectarDuplicadosLote,
  enrutarYGuardarCfdiXml: vi.fn(),
}));

vi.mock("@/kontia/services/xml/detectarDuplicadosLote", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/kontia/services/xml/detectarDuplicadosLote")>();
  return {
    ...actual,
    detectarDuplicadosLote: (...args: Parameters<typeof actual.detectarDuplicadosLote>) =>
      uiMocks.detectarDuplicadosLote
        ? uiMocks.detectarDuplicadosLote(...args)
        : actual.detectarDuplicadosLote(...args),
  };
});

vi.mock("@/kontia/services/xml/enrutarCfdiXml", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/kontia/services/xml/enrutarCfdiXml")>();
  return {
    ...actual,
    enrutarYGuardarCfdiXml: uiMocks.enrutarYGuardarCfdiXml,
  };
});

import { NominaXmlImportPanel } from "@/kontia/components/nomina/NominaXmlImportPanel";

describe("Importación masiva de recibos XML de nómina (UUID + SHA-256 estricto)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    uiMocks.detectarDuplicadosLote = null;
  });

  it("detectarDuplicadosLote detecta uuid_conflicto en DFN, hash en mayúsculas y conflicto dentro del lote", async () => {
    const { detectarDuplicadosLote: detectarReal } = await vi.importActual<
      typeof import("@/kontia/services/xml/detectarDuplicadosLote")
    >("@/kontia/services/xml/detectarDuplicadosLote");

    const uuidConflicto = uuidDe("10", 1);
    const uuidHashExistente = uuidDe("10", 2);
    const uuidLote = uuidDe("10", 3);
    const hashOriginal = sha256Hex("xml-original-nomina");
    const hashDistinto = sha256Hex("xml-alterado-nomina");
    const hashMayus = sha256Hex("xml-hash-mayus").toUpperCase();

    const sb = buildFakeSupabaseDfn([
      { id: "doc-1", uuid_cfdi: uuidConflicto, xml_hash: hashOriginal },
      { id: "doc-2", uuid_cfdi: uuidDe("99", 2), xml_hash: hashMayus },
    ]);

    const res = await detectarReal({
      organizationId: ORG_ID,
      legalEntityId: ENT_ID,
      supabase: sb,
      items: [
        { index: 0, tipoCfdi: "N", uuid: uuidConflicto, xmlHash: hashDistinto }, // conflicto UUID vs hash BD
        { index: 1, tipoCfdi: "N", uuid: uuidHashExistente, xmlHash: hashMayus.toLowerCase() }, // dup hash case-insensitive
        { index: 2, tipoCfdi: "N", uuid: uuidLote, xmlHash: sha256Hex("nuevo-1") }, // nuevo
        { index: 3, tipoCfdi: "N", uuid: uuidLote, xmlHash: sha256Hex("nuevo-1-alterado") }, // conflicto UUID en lote
      ],
    });

    expect(res.verificacionServidorOk).toBe(true);
    expect(res.duplicadosServidor).toBe(2);
    expect(res.duplicadosLote).toBe(1);
    expect(res.nuevos).toBe(1);
    expect(res.porIndice.get(0)?.por).toBe("uuid_conflicto");
    expect(res.porIndice.get(1)?.por).toBe("hash");
    expect(res.porIndice.get(2)).toBeUndefined();
    expect(res.porIndice.get(3)?.origen).toBe("lote");
    expect(res.porIndice.get(3)?.por).toBe("uuid_conflicto");
  });

  it("filtra ZIP masivo por UUID/SHA-256, bloquea conflictos y errores, y revalida antes de guardar", async () => {
    // 10 nuevos (1..10), 1 dup servidor UUID (11), 1 dup servidor hash (12 con otro UUID),
    // 1 conflicto UUID (13), 1 dup lote UUID (copia de 1), 1 dup lote hash (mismo contenido que 2 con otro nombre),
    // 1 XML tipo I rechazado, 1 XML de otro RFC rechazado. Total = 17 archivos.
    const xmlDupUuid = xmlNomina({ uuid: uuidDe("20", 11), emp: 11 });
    const xmlDupHash = xmlNomina({ uuid: uuidDe("20", 12), emp: 12 });
    const xmlConflictoSrv = xmlNomina({ uuid: uuidDe("20", 13), emp: 13, extra: " ORIGINAL" });
    const xmlConflictoNuevo = xmlNomina({ uuid: uuidDe("20", 13), emp: 13, extra: " ALTERADO" });
    const xmlNuevo1 = xmlNomina({ uuid: uuidDe("20", 1), emp: 1 });
    const xmlNuevo2 = xmlNomina({ uuid: uuidDe("20", 2), emp: 2 });

    const archivos: Record<string, Uint8Array> = {
      "N_01.xml": strToU8(xmlNuevo1),
      "N_02.xml": strToU8(xmlNuevo2),
      "N_01_copia_uuid.xml": strToU8(xmlNuevo1),
      "N_02_copia_hash.xml": strToU8(xmlNuevo2),
      "N_11_srv_uuid.xml": strToU8(xmlDupUuid),
      "N_12_srv_hash.xml": strToU8(xmlDupHash),
      "N_13_conflicto.xml": strToU8(xmlConflictoNuevo),
      "I_rechazado.xml": strToU8(xmlIngreso(uuidDe("30", 1))),
      "N_otro_rfc.xml": strToU8(
        xmlNomina({ uuid: uuidDe("20", 99), emp: 99, rfcEmisor: "ZZZ010101AAA" }),
      ),
    };
    for (let i = 3; i <= 10; i++) {
      archivos[`N_${String(i).padStart(2, "0")}.xml`] = strToU8(
        xmlNomina({ uuid: uuidDe("20", i), emp: i }),
      );
    }

    const zipBytes = zipSync(archivos);
    const zipFile = new File([zipBytes], "nomina_noviembre.zip", { type: "application/zip" });

    const seed = [
      { id: "d11", uuid_cfdi: uuidDe("20", 11), xml_hash: sha256Hex(xmlDupUuid) },
      { id: "d12", uuid_cfdi: uuidDe("99", 12), xml_hash: sha256Hex(xmlDupHash) },
      { id: "d13", uuid_cfdi: uuidDe("20", 13), xml_hash: sha256Hex(xmlConflictoSrv) },
    ];
    const sb = buildFakeSupabaseDfn(seed);

    const vp = await prepararPaqueteRecibosNomina({
      files: [zipFile],
      organizationId: ORG_ID,
      legalEntityId: ENT_ID,
      rfcEmpresa: RFC_EMPRESA,
      supabase: sb,
    });

    expect(vp.resumen.verificacionServidorOk).toBe(true);
    expect(vp.resumen.totalLeidos).toBe(17);
    expect(vp.resumen.nuevos).toBe(10);
    expect(vp.resumen.duplicadosServidor).toBe(3);
    expect(vp.resumen.duplicadosLote).toBe(2);
    expect(vp.resumen.conflictosUuid).toBe(1);
    expect(vp.resumen.errores).toBe(2);

    // Simular carrera: otro usuario insertó N_03 justo antes de confirmar.
    const xmlRace = xmlNomina({ uuid: uuidDe("20", 3), emp: 3 });
    const sbConCarrera = buildFakeSupabaseDfn([
      ...seed,
      { id: "d03", uuid_cfdi: uuidDe("20", 3), xml_hash: sha256Hex(xmlRace) },
    ]);

    const guardarFn = vi.fn(async ({ name, xml }: { name: string; xml: string }) => ({
      status: "imported",
      uuid: xml.match(/UUID="([^"]+)"/)?.[1] ?? name,
    }));

    const resConfirm = await confirmarPaqueteRecibosNomina({
      vistaPrevia: vp,
      organizationId: ORG_ID,
      legalEntityId: ENT_ID,
      userId: USER_ID,
      rfcEmpresa: RFC_EMPRESA,
      supabase: sbConCarrera,
      guardarFn,
    });

    expect(resConfirm.importados).toBe(9);
    expect(resConfirm.omitidosDuplicadosServidor).toBe(3);
    expect(resConfirm.omitidosDuplicadosLote).toBe(2);
    expect(resConfirm.omitidosDuplicadosRevalidacion).toBe(1);
    expect(guardarFn).toHaveBeenCalledTimes(9);
    expect(resConfirm.uuidsImportados).not.toContain(uuidDe("20", 3).toUpperCase());
  });

  it("bloquea confirmación (fail-closed) cuando falla la verificación contra el servidor", async () => {
    const sbError = buildFakeSupabaseDfn([], { errorMsg: "timeout db" });
    const xmlOk = xmlNomina({ uuid: uuidDe("40", 1), emp: 1 });
    const file = new File([xmlOk], "N_01.xml", { type: "text/xml" });

    const vp = await prepararPaqueteRecibosNomina({
      files: [file],
      organizationId: ORG_ID,
      legalEntityId: ENT_ID,
      rfcEmpresa: RFC_EMPRESA,
      supabase: sbError,
    });

    expect(vp.resumen.verificacionServidorOk).toBe(false);
    expect(vp.resumen.advertenciaServidor).toContain("timeout db");

    const guardarFn = vi.fn();
    await expect(
      confirmarPaqueteRecibosNomina({
        vistaPrevia: vp,
        organizationId: ORG_ID,
        legalEntityId: ENT_ID,
        userId: USER_ID,
        rfcEmpresa: RFC_EMPRESA,
        supabase: sbError,
        guardarFn,
      }),
    ).rejects.toThrow(/verificación de duplicados/i);
    expect(guardarFn).not.toHaveBeenCalled();
  });

  it("NominaXmlImportPanel muestra duplicados, permite filtrar y confirma únicamente los nuevos", async () => {
    const xml1 = xmlNomina({ uuid: uuidDe("50", 1), emp: 1, extra: " ANA" });
    const xml2 = xmlNomina({ uuid: uuidDe("50", 2), emp: 2, extra: " LUIS" });
    const xml3 = xmlNomina({ uuid: uuidDe("50", 3), emp: 3, extra: " MARTHA" });
    const zipBytes = zipSync({
      "N_1.xml": strToU8(xml1),
      "N_2.xml": strToU8(xml2),
      "N_3.xml": strToU8(xml3),
      "I_extra.xml": strToU8(xmlIngreso(uuidDe("51", 1))),
    });
    const zipFile = new File([zipBytes], "paquete_nomina.zip", { type: "application/zip" });

    uiMocks.detectarDuplicadosLote = vi.fn(
      async ({ items }: { items: Array<{ index: number; uuid: string }> }) => {
        const porIndice = new Map();
        for (const it of items) {
          if (it.uuid === uuidDe("50", 2).toUpperCase()) {
            porIndice.set(it.index, {
              duplicado: true,
              origen: "servidor",
              por: "uuid",
              motivo: "Duplicado en servidor: ya existe por UUID (APPROVED).",
            });
          } else if (it.uuid === uuidDe("50", 3).toUpperCase()) {
            porIndice.set(it.index, {
              duplicado: true,
              origen: "lote",
              por: "hash",
              motivo: "Duplicado dentro de este lote: misma huella (hash) XML repetida.",
            });
          }
        }
        return {
          porIndice,
          totalDuplicados: porIndice.size,
          duplicadosServidor: 1,
          duplicadosLote: 1,
          nuevos: items.length - porIndice.size,
          verificacionServidorOk: true,
        };
      },
    );

    uiMocks.enrutarYGuardarCfdiXml.mockResolvedValue({
      tipo: "N",
      destino: "nomina_dfn",
      status: "imported",
      uuid: uuidDe("50", 1).toUpperCase(),
    });

    const onImportado = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <NominaXmlImportPanel
          organizationId={ORG_ID}
          legalEntityId={ENT_ID}
          empresaRfc={RFC_EMPRESA}
          userId={USER_ID}
          onImportado={onImportado}
        />
      </QueryClientProvider>,
    );

    const input = screen.getByLabelText(/Seleccionar paquete ZIP o archivos XML de nómina/i);
    fireEvent.change(input, { target: { files: [zipFile] } });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Importar 1 recibo\(s\) nuevo\(s\)/i }),
      ).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: /Solo duplicados \(2\)/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Con error \(1\)/i })).toBeInTheDocument();

    // Filtrar solo duplicados y validar que no aparece N_1.xml
    fireEvent.click(screen.getByRole("button", { name: /Solo duplicados \(2\)/i }));
    expect(screen.queryByText("N_1.xml")).not.toBeInTheDocument();
    expect(screen.getByText("N_2.xml")).toBeInTheDocument();
    expect(screen.getByText("N_3.xml")).toBeInTheDocument();

    // Confirmar importación (solo debe guardarse N_1.xml)
    uiMocks.detectarDuplicadosLote = vi.fn().mockResolvedValueOnce({
      porIndice: new Map(),
      totalDuplicados: 0,
      duplicadosServidor: 0,
      duplicadosLote: 0,
      nuevos: 1,
      verificacionServidorOk: true,
    });
    fireEvent.click(screen.getByRole("button", { name: /Importar 1 recibo\(s\) nuevo\(s\)/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/1 recibo\(s\) importado\(s\) · 2 duplicado\(s\) omitido\(s\)/i),
      ).toBeInTheDocument();
    });

    expect(uiMocks.enrutarYGuardarCfdiXml).toHaveBeenCalledTimes(1);
    expect(onImportado).toHaveBeenCalledTimes(1);
  });
});
