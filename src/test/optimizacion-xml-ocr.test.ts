import { afterEach, describe, expect, it, vi } from "vitest";
import { ejecutarEnCola } from "@/kontia/lib/colaConcurrencia";
import {
  liberarWorkersOcr,
  preprocesarCanvasOcr,
  procesarImagenOcr,
  procesarPdfOcr,
} from "@/kontia/services/importer/ocr";
import { extraerMovimientosPdf } from "@/kontia/services/importer/pdfText";

const {
  mockCreateWorker,
  mockCreateScheduler,
  mockAddWorker,
  mockAddJob,
  mockSchedulerTerminate,
  mockWorkerSetParameters,
  mockWorkerRecognize,
  mockWorkerTerminate,
  mockPdfGetDocument,
  mockPdfDestroy,
} = vi.hoisted(() => {
  const mockWorkerSetParameters = vi.fn().mockResolvedValue(undefined);
  const mockWorkerRecognize = vi.fn().mockResolvedValue({ data: { text: "Texto directo worker" } });
  const mockWorkerTerminate = vi.fn().mockResolvedValue(undefined);

  const mockCreateWorker = vi.fn(async () => ({
    setParameters: mockWorkerSetParameters,
    recognize: mockWorkerRecognize,
    terminate: mockWorkerTerminate,
  }));

  const mockAddWorker = vi.fn().mockReturnValue("worker-1");
  const mockAddJob = vi.fn().mockResolvedValue({
    data: {
      text: "03/NOV 03/NOV SPEI RECIBIDO CLIENTE ABC 12,500.00 112,500.00",
    },
  });
  const mockSchedulerTerminate = vi.fn().mockResolvedValue(undefined);
  const mockCreateScheduler = vi.fn(() => ({
    addWorker: mockAddWorker,
    addJob: mockAddJob,
    terminate: mockSchedulerTerminate,
  }));

  const mockPdfDestroy = vi.fn().mockResolvedValue(undefined);
  const mockPdfGetDocument = vi.fn();

  return {
    mockCreateWorker,
    mockCreateScheduler,
    mockAddWorker,
    mockAddJob,
    mockSchedulerTerminate,
    mockWorkerSetParameters,
    mockWorkerRecognize,
    mockWorkerTerminate,
    mockPdfGetDocument,
    mockPdfDestroy,
  };
});

vi.mock("tesseract.js", () => ({
  createWorker: mockCreateWorker,
  createScheduler: mockCreateScheduler,
  PSM: { SINGLE_BLOCK: "6" },
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: mockPdfGetDocument,
}));

const TEXTO_BBVA_OCR = `--- PÁGINA 1 ---
BBVA México, S.A.
Estado de Cuenta
Periodo DEL 01/11/2026 AL 30/11/2026
03/NOV 03/NOV SPEI RECIBIDO CLIENTE ABC 12,500.00 112,500.00`;

describe("Optimizaciones XML y OCR bancario", () => {
  afterEach(async () => {
    await liberarWorkersOcr();
    vi.restoreAllMocks();
    mockCreateWorker.mockClear();
    mockCreateScheduler.mockClear();
    mockAddWorker.mockClear();
    mockAddJob.mockClear();
    mockSchedulerTerminate.mockClear();
    mockWorkerSetParameters.mockClear();
    mockWorkerRecognize.mockClear();
    mockWorkerTerminate.mockClear();
    mockPdfGetDocument.mockReset();
    mockPdfDestroy.mockClear();
  });

  it("ejecutarEnCola mantiene concurrencia máxima acotada y conserva el orden de resultados", async () => {
    const items = [10, 20, 30, 40, 50, 60, 70];
    let activos = 0;
    let maxActivos = 0;
    const avances: number[] = [];

    const res = await ejecutarEnCola(
      items,
      {
        concurrencia: 3,
        cederCada: 3,
        onAvance: (hechos) => avances.push(hechos),
      },
      async (item, index) => {
        activos++;
        maxActivos = Math.max(maxActivos, activos);
        await new Promise((r) => setTimeout(r, index === 0 ? 15 : 2));
        activos--;
        return item * 2;
      },
    );

    expect(maxActivos).toBeLessThanOrEqual(3);
    expect(maxActivos).toBeGreaterThan(1);
    expect(res).toEqual([20, 40, 60, 80, 100, 120, 140]);
    expect(avances).toHaveLength(items.length);
  });

  it("ejecutarEnCola detiene nuevas tareas al recibir AbortSignal", async () => {
    const controller = new AbortController();
    const procesados: number[] = [];

    const res = await ejecutarEnCola(
      [1, 2, 3, 4, 5, 6],
      { concurrencia: 2, signal: controller.signal },
      async (n) => {
        procesados.push(n);
        if (n === 2) controller.abort();
        await new Promise((r) => setTimeout(r, 5));
        return n;
      },
    );

    expect(procesados.length).toBeLessThan(6);
    expect(Array.from(res).includes(undefined)).toBe(true);
  });

  it("preprocesarCanvasOcr convierte píxeles a escala de grises de alto contraste y tolera mocks sin getImageData", () => {
    const data = new Uint8ClampedArray([
      200,
      200,
      200,
      255, // claro -> aún más claro
      60,
      40,
      20,
      255, // oscuro -> aún más oscuro
    ]);
    const putImageData = vi.fn();
    const ctx = {
      getImageData: vi.fn().mockReturnValue({ data }),
      putImageData,
    } as unknown as CanvasRenderingContext2D;

    preprocesarCanvasOcr(ctx, 2, 1);

    expect(putImageData).toHaveBeenCalledTimes(1);
    // Pixel 0: r=g=b y > 200 por realce de contraste 1.35x
    expect(data[0]).toBe(data[1]);
    expect(data[1]).toBe(data[2]);
    expect(data[0]).toBeGreaterThan(200);
    // Pixel 1: r=g=b y < 44 por realce de contraste 1.35x
    expect(data[4]).toBe(data[5]);
    expect(data[5]).toBe(data[6]);
    expect(data[4]).toBeLessThan(44);

    // No-op seguro si getImageData no existe
    expect(() => preprocesarCanvasOcr({} as CanvasRenderingContext2D, 10, 10)).not.toThrow();
  });

  it("procesarPdfOcr renderiza a canvas directo sin toDataURL y reutiliza el pool de workers entre archivos", async () => {
    const toDataURLSpy = vi.fn(() => {
      throw new Error("No debe llamar a toDataURL");
    });
    const cleanups: number[] = [];
    const canvasesCreados: Array<{ width: number; height: number }> = [];

    const origCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((tagName: string) => {
      if (tagName.toLowerCase() === "canvas") {
        const fakeCanvas = {
          width: 0,
          height: 0,
          toDataURL: toDataURLSpy,
          getContext: () => ({
            getImageData: () => ({ data: new Uint8ClampedArray([180, 180, 180, 255]) }),
            putImageData: vi.fn(),
          }),
        };
        canvasesCreados.push(fakeCanvas);
        return fakeCanvas as unknown as HTMLElement;
      }
      return origCreateElement(tagName);
    }) as typeof document.createElement);

    mockPdfGetDocument.mockImplementation(() => ({
      promise: Promise.resolve({
        numPages: 2,
        getPage: vi.fn(async (num: number) => ({
          getViewport: () => ({ width: 400, height: 600 }),
          render: () => ({ promise: Promise.resolve() }),
          cleanup: () => cleanups.push(num),
        })),
      }),
      destroy: mockPdfDestroy,
    }));

    const pdfFile = new File(["%PDF-1.4"], "estado.pdf", { type: "application/pdf" });
    Object.defineProperty(pdfFile, "arrayBuffer", {
      value: async () => new Uint8Array([37, 80, 68, 70]).buffer,
    });
    const res1 = await procesarPdfOcr(pdfFile);

    expect(res1.paginas).toBe(2);
    expect(res1.texto).toContain("--- PÁGINA 1 ---");
    expect(res1.texto).toContain("--- PÁGINA 2 ---");
    expect(toDataURLSpy).not.toHaveBeenCalled();
    expect(mockCreateWorker).toHaveBeenCalledTimes(2);
    expect(mockCreateWorker).toHaveBeenCalledWith("spa", 1, expect.any(Object));
    expect(mockCreateScheduler).toHaveBeenCalledTimes(1);
    expect(mockAddJob).toHaveBeenCalledTimes(2);
    expect(cleanups).toHaveLength(2);
    // Los canvases se liberan explícitamente tras terminar cada página
    expect(canvasesCreados.every((c) => c.width === 0 && c.height === 0)).toBe(true);

    // Segundo archivo reutiliza exactamente los mismos workers sin re-instanciar Tesseract
    await procesarImagenOcr(new File(["img"], "pagina.png", { type: "image/png" }));
    expect(mockCreateWorker).toHaveBeenCalledTimes(2);
    expect(mockAddJob).toHaveBeenCalledTimes(3);

    await liberarWorkersOcr();
    expect(mockSchedulerTerminate).toHaveBeenCalledTimes(1);
  });

  it("extraerMovimientosPdf con forzarOcr=true omite capa de texto y AnyDoc y extrae directo PDF → imagen → OCR", async () => {
    const extraerTexto = vi.fn();
    const convertirAnyDoc = vi.fn();
    const ejecutarOcr = vi.fn().mockResolvedValue({
      texto: TEXTO_BBVA_OCR,
      paginas: 1,
      ms: 420,
    });

    const resultado = await extraerMovimientosPdf(
      new File(["%PDF-1.4"], "complejo.pdf", { type: "application/pdf" }),
      {
        extraerTexto,
        ejecutarOcr,
        convertirAnyDoc,
        forzarOcr: true,
      },
    );

    expect(extraerTexto).not.toHaveBeenCalled();
    expect(convertirAnyDoc).not.toHaveBeenCalled();
    expect(ejecutarOcr).toHaveBeenCalledTimes(1);
    expect(resultado.usoOcr).toBe(true);
    expect(resultado.origen).toBe("ocr");
    expect(resultado.etiqueta).toContain("PDF imagen → OCR");
    expect(resultado.parseResult.transactions).toHaveLength(1);
  });
});
