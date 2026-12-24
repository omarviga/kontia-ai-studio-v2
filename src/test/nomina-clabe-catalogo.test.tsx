import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  cargarCatalogoClabes,
  combinarClabesConCatalogo,
  detectarBancoPorClabe,
  eliminarClabeTrabajador,
  exportarClabesCsv,
  extraerClabesDesdeDispersion,
  importarClabesDesdeCsv,
  upsertClabeTrabajador,
  validarDigitoVerificadorClabe,
} from "@/kontia/services/nominaClabeCatalogo";
import { construirBatchNominaTxt } from "@/kontia/services/nominaBatchTxt";
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";
import { AuditChainModal } from "@/kontia/components/AuditChainModal";

// CLABE con dígito verificador ABM válido calculado:
// Prefijo BBVA 012, plaza 180, cuenta 00112233445 -> verificador:
// (0*3+1*7+2*1+1*3+8*7+0*1+0*3+0*7+1*1+1*3+2*7+2*1+3*3+3*7+4*1+4*3+5*7) mod 10 en cada dígito:
// d0=0, d1=7, d2=2, d3=3, d4=6, d5=0, d6=0, d7=0, d8=1, d9=3, d10=4, d11=2, d12=9, d13=1, d14=4, d15=2, d16=5
// suma = 0+7+2+3+6+0+0+0+1+3+4+2+9+1+4+2+5 = 49 -> (10 - 9) % 10 = 1
const CLABE_BBVA_VALIDA = "012180001122334451";
const CLABE_BANORTE_CHECK_MAL = "072180001122334450";

function crearRecibo(overrides?: Partial<ReciboNominaExportable>): ReciboNominaExportable {
  return {
    id: "rec-1",
    uuid: "11111111-2222-3333-4444-555555555555",
    origen: "cfdi_dfn",
    periodo: "2026-11",
    fechaPago: "2026-11-30",
    rfc: "GOMA850101AB1",
    nombre: "ANA GOMEZ",
    numEmpleado: "E-01",
    percepciones: 12000,
    gravado: 10000,
    exento: 2000,
    isrRetenido: 1200,
    imssObrero: 300,
    infonavit: 0,
    deducciones: 1500,
    otrosPagos: 0,
    neto: 10500,
    estatusSat: "vigente",
    ...overrides,
  };
}

describe("Catálogo de CLABEs para nómina y limpieza de mockMexicanData", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("detecta banco ABM y valida dígito verificador", () => {
    expect(detectarBancoPorClabe(CLABE_BBVA_VALIDA)).toBe("BBVA México");
    expect(detectarBancoPorClabe(CLABE_BANORTE_CHECK_MAL)).toBe("Banorte");
    expect(detectarBancoPorClabe("999000000000000000")).toBeNull();
    expect(validarDigitoVerificadorClabe(CLABE_BBVA_VALIDA)).toBe(true);
    expect(validarDigitoVerificadorClabe(CLABE_BANORTE_CHECK_MAL)).toBe(false);
  });

  it("persiste, actualiza y elimina CLABEs por empresa", () => {
    upsertClabeTrabajador("ent-a", {
      rfc: "goma850101ab1",
      clabe: CLABE_BBVA_VALIDA,
      nombre: "ANA GOMEZ",
      numEmpleado: "E-01",
    });

    const listaA = cargarCatalogoClabes("ent-a");
    expect(listaA).toHaveLength(1);
    expect(listaA[0]?.rfc).toBe("GOMA850101AB1");
    expect(listaA[0]?.banco).toBe("BBVA México");
    expect(cargarCatalogoClabes("ent-b")).toHaveLength(0);

    const trasEliminar = eliminarClabeTrabajador("ent-a", "GOMA850101AB1");
    expect(trasEliminar).toHaveLength(0);
  });

  it("importa y exporta CSV/TSV reportando filas inválidas sin inventar datos", () => {
    const csv = [
      "NOMBRE,CLABE,RFC,NUM_EMPLEADO",
      `"ANA GOMEZ",${CLABE_BBVA_VALIDA},GOMA850101AB1,E-01`,
      "SIN CLABE,12345,PEPJ900202CD2,E-02",
    ].join("\n");

    const res = importarClabesDesdeCsv("ent-a", csv);
    expect(res.agregados).toBe(1);
    expect(res.errores).toHaveLength(1);
    expect(res.registros[0]?.rfc).toBe("GOMA850101AB1");

    const exportado = exportarClabesCsv(res.registros);
    expect(exportado).toContain("RFC,CLABE,NOMBRE,NUM_EMPLEADO,BANCO");
    expect(exportado).toContain(`GOMA850101AB1,${CLABE_BBVA_VALIDA},ANA GOMEZ,E-01,BBVA México`);
  });

  it("desbloquea dispersion_pipe_6 usando CLABEs del catálogo", () => {
    const recibo = crearRecibo();
    const catalogo = upsertClabeTrabajador("ent-a", {
      rfc: recibo.rfc,
      clabe: CLABE_BBVA_VALIDA,
      nombre: recibo.nombre,
      numEmpleado: recibo.numEmpleado,
    });

    const mapa = combinarClabesConCatalogo([recibo], [], catalogo);
    const out = construirBatchNominaTxt({
      recibos: [recibo],
      periodo: "2026-11",
      formato: "dispersion_pipe_6",
      fechaPago: "2026-11-30",
      clabesPorRecibo: mapa,
    });

    expect(out.contenido).toBe(
      `1|${CLABE_BBVA_VALIDA}|10500.00|ANA GOMEZ|NOMINA 2026-11-30|GOMA850101AB1`,
    );
  });

  it("extrae CLABEs únicas reales desde líneas de dispersión persistidas", () => {
    const res = extraerClabesDesdeDispersion("ent-a", [
      {
        id: "l-1",
        disbursement_id: "d-1",
        nombre: "ANA GOMEZ",
        rfc: "GOMA850101AB1",
        clabe: CLABE_BBVA_VALIDA,
        monto: 10500,
        concepto: "NOMINA",
        secuencia: 1,
      },
      {
        id: "l-2",
        disbursement_id: "d-1",
        nombre: "DUPLICADO",
        rfc: "PEPJ900202CD2",
        clabe: CLABE_BBVA_VALIDA,
        monto: 5000,
        concepto: "NOMINA",
        secuencia: 2,
      },
      {
        id: "l-3",
        disbursement_id: "d-1",
        nombre: "DUPLICADO",
        rfc: "PEPJ900202CD2",
        clabe: "002180001122334452",
        monto: 5000,
        concepto: "NOMINA",
        secuencia: 3,
      },
    ]);

    expect(res.agregados).toBe(1);
    expect(res.omitidos).toBe(1);
    expect(res.registros[0]?.rfc).toBe("GOMA850101AB1");
  });

  it("AuditChainModal no muestra membresías ficticias sin organización activa", () => {
    render(
      <AuditChainModal isOpen onClose={() => undefined} auditChain={[]} organizationId={null} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Membresías & RLS/i }));
    expect(
      screen.getByText(
        /No hay una organización activa seleccionada para consultar sus membresías/i,
      ),
    ).toBeTruthy();
  });
});
