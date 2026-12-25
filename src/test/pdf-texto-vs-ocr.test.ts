import { describe, expect, it, vi } from "vitest";
import {
  agruparTextItemsEnLineas,
  extraerMovimientosPdf,
  tieneCapaTextoUtil,
} from "@/kontia/services/importer/pdfText";
import { detectarAnioPeriodo, parsearTextoOcr } from "@/kontia/services/importer/ocrParser";

const TEXTO_BBVA_DIGITAL = `--- PÁGINA 1 ---
BBVA México, S.A.
Estado de Cuenta
Periodo DEL 01/11/2026 AL 30/11/2026
Fecha de corte 30/11/2026
Detalle de Movimientos Realizados
03/NOV 03/NOV SPEI RECIBIDO CLIENTE ABC 12,500.00 112,500.00
05/NOV 05/NOV SPEI ENVIADO PROVEEDOR XYZ 2,500.00 110,000.00
10/NOV 10/NOV PAGO COMISIÓN MANEJO DE CUENTA 300.00 109,700.00`;

function crearPdfFalso(nombre = "bbva_nov_2026.pdf"): File {
  return new File(["%PDF-1.4 mock"], nombre, { type: "application/pdf" });
}

describe("PDF digital vs OCR — regresión estado de cuenta BBVA", () => {
  it("reconstruye filas visuales ordenadas por Y (desc) y X (asc) con tolerancia vertical", () => {
    const lineas = agruparTextItemsEnLineas([
      { str: "12,500.00", transform: [1, 0, 0, 1, 400, 500.5], width: 50 },
      { str: "SPEI RECIBIDO", transform: [1, 0, 0, 1, 140, 500], width: 90 },
      { str: "03/NOV", transform: [1, 0, 0, 1, 40, 501], width: 45 },
      { str: "BBVA Estado de Cuenta", transform: [1, 0, 0, 1, 40, 720], width: 120 },
    ]);
    expect(lineas).toEqual(["BBVA Estado de Cuenta", "03/NOV SPEI RECIBIDO 12,500.00"]);
  });

  it("distingue capa de texto útil de marcas de agua o escaneos vacíos", () => {
    expect(tieneCapaTextoUtil("")).toBe(false);
    expect(tieneCapaTextoUtil("--- PÁGINA 1 ---\nBBVA 1 / 4")).toBe(false);
    expect(tieneCapaTextoUtil(TEXTO_BBVA_DIGITAL)).toBe(true);
  });

  it("detecta el año del periodo y parsea movimientos BBVA con formato DD/MMM y doble fecha OPER/LIQ", () => {
    expect(detectarAnioPeriodo(TEXTO_BBVA_DIGITAL)).toBe("2026");
    const res = parsearTextoOcr(TEXTO_BBVA_DIGITAL, { origen: "pdf_text" });
    expect(res.metadata.bank_name).toBe("BBVA");
    expect(res.metadata.ocr).toBe(false);
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      transaction_date: "2026-11-03",
      transaction_type: "credit",
      amount: 12500,
      balance_after: 112500,
    });
    expect(res.transactions[1]).toMatchObject({
      transaction_date: "2026-11-05",
      transaction_type: "debit",
      amount: 2500,
      balance_after: 110000,
    });
    expect(res.transactions[2]).toMatchObject({
      transaction_date: "2026-11-10",
      transaction_type: "debit",
      amount: 300,
      balance_after: 109700,
    });
  });

  it("lee la capa de texto incrustada del PDF primero y NO invoca OCR ni AnyDoc", async () => {
    const extraerTexto = vi.fn().mockResolvedValue({
      texto: TEXTO_BBVA_DIGITAL,
      paginas: 1,
      caracteres: TEXTO_BBVA_DIGITAL.replace(/\s+/g, "").length,
      tieneTexto: true,
      ms: 12,
    });
    const ejecutarOcr = vi.fn();
    const convertirAnyDoc = vi.fn();

    const resultado = await extraerMovimientosPdf(crearPdfFalso(), {
      extraerTexto,
      ejecutarOcr,
      convertirAnyDoc,
    });

    expect(extraerTexto).toHaveBeenCalledTimes(1);
    expect(ejecutarOcr).not.toHaveBeenCalled();
    expect(convertirAnyDoc).not.toHaveBeenCalled();
    expect(resultado.usoOcr).toBe(false);
    expect(resultado.origen).toBe("pdf_text");
    expect(resultado.parseResult.metadata.ocr).toBe(false);
    expect(resultado.parseResult.transactions).toHaveLength(3);
    expect(resultado.etiqueta).toContain("PDF texto digital");
  });

  it("si el PDF TIENE texto digital pero el formato no se reconoce, NO manda a OCR y reporta error claro", async () => {
    const textoSinTabla =
      "BBVA México Estado de Cuenta informativo sin renglones de movimientos reconocibles en este documento.";
    const extraerTexto = vi.fn().mockResolvedValue({
      texto: textoSinTabla,
      paginas: 2,
      caracteres: textoSinTabla.replace(/\s+/g, "").length,
      tieneTexto: true,
      ms: 15,
    });
    const ejecutarOcr = vi.fn();
    const convertirAnyDoc = vi
      .fn()
      .mockRejectedValue(new Error("AnyDoc no disponible en producción"));

    await expect(
      extraerMovimientosPdf(crearPdfFalso(), { extraerTexto, ejecutarOcr, convertirAnyDoc }),
    ).rejects.toThrow(/texto digital/i);

    expect(extraerTexto).toHaveBeenCalledTimes(1);
    expect(convertirAnyDoc).toHaveBeenCalledTimes(1);
    expect(ejecutarOcr).not.toHaveBeenCalled();
  });

  it("si el PDF tiene texto digital complejo y el parser lineal da 0, permite AnyDoc sin usar OCR", async () => {
    const textoComplejo =
      "BBVA México Estado de Cuenta con columnas complejas no lineales pero con suficiente texto incrustado.";
    const extraerTexto = vi.fn().mockResolvedValue({
      texto: textoComplejo,
      paginas: 1,
      caracteres: textoComplejo.replace(/\s+/g, "").length,
      tieneTexto: true,
      ms: 10,
    });
    const ejecutarOcr = vi.fn();
    const convertirAnyDoc = vi.fn().mockResolvedValue({
      markdown: TEXTO_BBVA_DIGITAL,
      formato: "pdf",
    });

    const resultado = await extraerMovimientosPdf(crearPdfFalso(), {
      extraerTexto,
      ejecutarOcr,
      convertirAnyDoc,
    });

    expect(ejecutarOcr).not.toHaveBeenCalled();
    expect(resultado.origen).toBe("anydoc");
    expect(resultado.usoOcr).toBe(false);
    expect(resultado.parseResult.transactions).toHaveLength(3);
  });

  it("solo usa OCR cuando el PDF NO tiene capa de texto útil (escaneado)", async () => {
    const extraerTexto = vi.fn().mockResolvedValue({
      texto: "--- PÁGINA 1 ---\n1 / 1",
      paginas: 1,
      caracteres: 2,
      tieneTexto: false,
      ms: 8,
    });
    const ejecutarOcr = vi.fn().mockResolvedValue({
      texto: TEXTO_BBVA_DIGITAL,
      paginas: 1,
      ms: 2500,
    });

    const resultado = await extraerMovimientosPdf(crearPdfFalso("escaneado.pdf"), {
      extraerTexto,
      ejecutarOcr,
    });

    expect(extraerTexto).toHaveBeenCalledTimes(1);
    expect(ejecutarOcr).toHaveBeenCalledTimes(1);
    expect(resultado.usoOcr).toBe(true);
    expect(resultado.origen).toBe("ocr");
    expect(resultado.parseResult.metadata.ocr).toBe(true);
    expect(resultado.parseResult.transactions).toHaveLength(3);
  });

  it("cuando el PDF escaneado no tiene movimientos tras OCR, reporta el error de escaneo", async () => {
    const extraerTexto = vi.fn().mockResolvedValue({
      texto: "",
      paginas: 1,
      caracteres: 0,
      tieneTexto: false,
      ms: 5,
    });
    const ejecutarOcr = vi.fn().mockResolvedValue({
      texto: "borroso ilegible",
      paginas: 1,
      ms: 1200,
    });

    await expect(
      extraerMovimientosPdf(crearPdfFalso("borroso.pdf"), { extraerTexto, ejecutarOcr }),
    ).rejects.toThrow(/No se reconocieron movimientos/);
    expect(ejecutarOcr).toHaveBeenCalledTimes(1);
  });

  it("cargarPdfJs configura un workerSrc sincronizado con la versión instalada de pdfjs-dist", async () => {
    const { cargarPdfJs, resetPdfJsWorkerCacheParaPruebas } =
      await import("@/kontia/lib/pdfjsLoader");
    resetPdfJsWorkerCacheParaPruebas();
    const pdfjs = await cargarPdfJs();
    expect(pdfjs.version).toBeTruthy();
    expect(pdfjs.GlobalWorkerOptions.workerSrc).toContain("pdf.worker.min");
    expect(pdfjs.GlobalWorkerOptions.workerSrc).not.toBe("/pdf.worker.min.mjs");
  });

  it("extrae cargos, abonos, referencias SPEI y saldos en un lote sintético estilo BBVA", () => {
    const loteSintetico = `--- PÁGINA 1 ---
BBVA México, S.A.
Estado de Cuenta
Periodo DEL 01/11/2026 AL 30/11/2026
01/NOV 01/NOV M97 DEPOSITO CHEQUE BBVA Ref. 444024850 12,315.99 112,315.99
04/NOV 04/NOV FAC GASOL 424 Ref. 0027685026 1,850.50 110,465.49
08/NOV 08/NOV SPEI RECIBIDO CLIENTE PRUEBA Ref. 998877665 25,000.00 135,465.49
12/NOV 12/NOV PAGO PROVEEDOR INSUMOS Ref. 0058330013 4,200.00 131,265.49`;

    const resultado = parsearTextoOcr(loteSintetico, { origen: "pdf_text" });
    const cargos = resultado.transactions.filter((t) => t.transaction_type === "debit");
    const abonos = resultado.transactions.filter((t) => t.transaction_type === "credit");
    const sumaCargos = Math.round(cargos.reduce((s, t) => s + t.amount, 0) * 100) / 100;
    const sumaAbonos = Math.round(abonos.reduce((s, t) => s + t.amount, 0) * 100) / 100;

    expect(resultado.errors).toHaveLength(0);
    expect(resultado.transactions).toHaveLength(4);
    expect(cargos).toHaveLength(2);
    expect(abonos).toHaveLength(2);
    expect(sumaCargos).toBe(6050.5);
    expect(sumaAbonos).toBe(37315.99);

    expect(resultado.transactions[0]).toMatchObject({
      transaction_date: "2026-11-01",
      transaction_type: "credit",
      amount: 12315.99,
      extracted_spei_reference: "444024850",
    });
    expect(
      resultado.transactions.some((t) => t.description.includes("FAC GASOL 424 Ref. 0027685026")),
    ).toBe(true);
    expect(resultado.transactions.some((t) => t.description.includes("Ref. 0058330013"))).toBe(
      true,
    );
  });
});
