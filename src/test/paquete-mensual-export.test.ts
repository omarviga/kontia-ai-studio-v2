import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import {
  construirPaqueteMensualZip,
  empaquetarArchivoAnexo24Zip,
  generarResumenCsvPaquete,
  nombreArchivoDiotTxt,
  nombreArchivoZipAnexo24,
  nombrePaqueteMensualZip,
  sha256Hex,
  type ManifiestoPaqueteMensual,
} from "@/kontia/services/paqueteMensualExportService";
import type { PaqueteMensual } from "@/kontia/services/paqueteMensualService";

function paqueteEjemplo(overrides: Partial<PaqueteMensual> = {}): PaqueteMensual {
  return {
    encabezado: {
      legalEntityId: "ent-1",
      rfc: "emp010101aaa",
      nombre: 'Empresa "Demo", S.A. de C.V.',
      regimen: "601",
      anio: 2026,
      mes: 6,
      periodoId: "per-2026-06",
      periodoEstado: "open",
    },
    declaracion: {
      iva: {
        trasladadoCentavos: 160000,
        acreditableCentavos: 80000,
        retenidoCentavos: 5000,
        saldoAFavorAnteriorCentavos: 0,
        aCargoCentavos: 75000,
        aFavorCentavos: 0,
        advertencias: [],
      },
      isr: {
        ingresosMesCentavos: 1000000,
        coeficienteUtilidad: 0.12,
        utilidadEstimadaCentavos: 120000,
        isrCentavos: 36000,
        advertencias: [],
      },
      advertencias: [],
    } as unknown as PaqueteMensual["declaracion"],
    diot: {
      filas: [
        {
          tipoTercero: "04",
          tipoOperacion: "03",
          rfc: "LOPM800101ABC",
          nombre: "Maria Lopez",
          base16: 1000,
          iva16Acreditable: 160,
          base0: 0,
          baseNoClasificada: 0,
          retIvaRetenido: 107,
          retIsrRetenido: 100,
          notasNetea: 0,
          advertencias: [],
          campos: Array.from({ length: 54 }, (_, i) => {
            if (i === 0) return "04";
            if (i === 1) return "03";
            if (i === 2) return "LOPM800101ABC";
            if (i === 11) return "1000";
            if (i === 21) return "160";
            if (i === 47) return "107";
            if (i === 53) return "01";
            return "";
          }),
        },
      ],
      resumen: {
        proveedores: 1,
        base16: 1000,
        iva16: 160,
        retIva: 107,
        retIsr: 100,
        base0: 0,
        baseImportacion16: 0,
        ivaImportacion16: 0,
        sinClasificar: 0,
        notasNetea: 0,
        pagosPpd: 0,
        conAdvertencias: 0,
      },
      validacion: { valido: true, errores: [] },
    },
    anexo24: {
      archivos: [
        {
          nombre: "EMP010101AAA202606CT.xml",
          tipo: "CT",
          xml: '<?xml version="1.0" encoding="UTF-8"?><Catalogo />',
          advertencias: [],
        },
        {
          nombre: "EMP010101AAA202606BN.xml",
          tipo: "BN",
          xml: '<?xml version="1.0" encoding="UTF-8"?><Balanza />',
          advertencias: ["Revisar cuentas de orden"],
        },
      ],
      errores: [],
      cuentas: 4,
      polizas: 2,
    },
    obligaciones: {
      rows: [
        {
          obligationKey: "retenciones_iva",
          status: "presented",
          dueDate: "2026-07-17",
          presentedAmount: 106.67,
          calculatedAmount: 106.67,
        },
      ] as unknown as PaqueteMensual["obligaciones"]["rows"],
      resumen: {
        total: 1,
        pendientes: 0,
        presentadas: 1,
        vencidas: 0,
        porVencer: 0,
      } as unknown as PaqueteMensual["obligaciones"]["resumen"],
    },
    nomina: {
      estado: "3 CFDI de nómina en el período",
    },
    conciliacionRetIva: {
      retenidoDiot: 107,
      retenidoIvaRecibidos: 106.67,
      obligacionRetIva: 106.67,
    },
    listo: true,
    razones: [],
    ...overrides,
  };
}

describe("paqueteMensualExportService", () => {
  it("genera nombres oficiales SAT con RFC limpio y mes con dos dígitos", () => {
    expect(nombreArchivoZipAnexo24({ nombre: "EMP010101AAA202606CT.xml" })).toBe(
      "EMP010101AAA202606CT.zip",
    );
    expect(nombreArchivoDiotTxt(" emp010101aaa ", 2026, 6)).toBe("DIOT_EMP010101AAA_202606.txt");
    expect(nombrePaqueteMensualZip("emp010101aaa", 2026, 6)).toBe(
      "PAQUETE_SAT_EMP010101AAA_202606.zip",
    );
  });

  it("empaqueta un archivo Anexo 24 individual de forma reproducible", () => {
    const archivo = {
      nombre: "EMP010101AAA202606CT.xml",
      tipo: "CT" as const,
      xml: '<?xml version="1.0" encoding="UTF-8"?><Catalogo RFC="EMP010101AAA" />',
      advertencias: [],
    };
    const res1 = empaquetarArchivoAnexo24Zip(archivo);
    const res2 = empaquetarArchivoAnexo24Zip(archivo);

    expect(res1.nombreZip).toBe("EMP010101AAA202606CT.zip");
    expect(res1.bytes).toEqual(res2.bytes);

    const descomprimido = unzipSync(res1.bytes);
    expect(Object.keys(descomprimido)).toEqual(["EMP010101AAA202606CT.xml"]);
    expect(strFromU8(descomprimido["EMP010101AAA202606CT.xml"]!)).toBe(archivo.xml);
  });

  it("genera el resumen CSV con BOM UTF-8 y escapado correcto para Excel", () => {
    const csv = generarResumenCsvPaquete(paqueteEjemplo());
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"Empresa ""Demo"", S.A. de C.V."');
    expect(csv).toContain("IVA a cargo (MXN),750");
    expect(csv).toContain("ISR provisional (MXN),360");
    expect(csv).toContain("DIOT campo 48 (MXN),107");
    expect(csv).toContain("retenciones_iva (presented · vence 2026-07-17),106.67");
  });

  it("arma el ZIP consolidado del mes con zips SAT individuales, DIOT TXT, CSV y hashes SHA-256 válidos", async () => {
    const res = await construirPaqueteMensualZip(paqueteEjemplo());
    expect(res.nombreZip).toBe("PAQUETE_SAT_EMP010101AAA_202606.zip");
    expect(res.sha256).toBe(await sha256Hex(res.bytes));

    const entradas = unzipSync(res.bytes);
    const nombres = Object.keys(entradas).sort();
    expect(nombres).toEqual([
      "MANIFIESTO.json",
      "anexo24/EMP010101AAA202606BN.zip",
      "anexo24/EMP010101AAA202606CT.zip",
      "diot/DIOT_EMP010101AAA_202606.txt",
      "resumen/resumen_declaracion_EMP010101AAA_202606.csv",
    ]);

    // Verifica que el DIOT TXT no tenga BOM y use CRLF con 54 campos.
    const diotTxt = strFromU8(entradas["diot/DIOT_EMP010101AAA_202606.txt"]!);
    expect(diotTxt.startsWith("\uFEFF")).toBe(false);
    expect(diotTxt.endsWith("\r\n")).toBe(true);
    expect(diotTxt.trim().split("|")).toHaveLength(54);

    // Verifica el XML dentro del zip oficial SAT anidado.
    const ctZip = unzipSync(entradas["anexo24/EMP010101AAA202606CT.zip"]!);
    expect(strFromU8(ctZip["EMP010101AAA202606CT.xml"]!)).toContain("<Catalogo />");

    // Verifica que todos los SHA-256 declarados en MANIFIESTO.json coincidan byte a byte.
    const manifiesto = JSON.parse(
      strFromU8(entradas["MANIFIESTO.json"]!),
    ) as ManifiestoPaqueteMensual;
    expect(manifiesto.presentacion).toBe("manual");
    expect(manifiesto.listo).toBe(true);
    expect(manifiesto.conciliacionRetIva).toEqual({
      retenidoDiot: 107,
      retenidoIvaRecibidos: 106.67,
      obligacionRetIva: 106.67,
    });
    expect(manifiesto.archivos).toHaveLength(4);
    for (const item of manifiesto.archivos) {
      const contenido = entradas[item.ruta];
      expect(contenido).toBeDefined();
      expect(await sha256Hex(contenido!)).toBe(item.sha256);
      expect(contenido!.byteLength).toBe(item.tamanoBytes);
    }
  });

  it("omite la carpeta diot/ cuando no hay filas de proveedores", async () => {
    const base = paqueteEjemplo();
    const sinDiot = paqueteEjemplo({
      diot: {
        filas: [],
        resumen: { ...base.diot.resumen, proveedores: 0, base16: 0, iva16: 0, retIva: 0 },
        validacion: { valido: true, errores: [] },
      },
    });
    const res = await construirPaqueteMensualZip(sinDiot);
    const entradas = unzipSync(res.bytes);
    expect(Object.keys(entradas).some((k) => k.startsWith("diot/"))).toBe(false);
    expect(entradas["MANIFIESTO.json"]).toBeDefined();
  });
});
