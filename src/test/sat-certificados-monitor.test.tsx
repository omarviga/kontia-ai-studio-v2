import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MonitorCertificadosMultiempresaPanel } from "@/kontia/components/certificados/MonitorCertificadosMultiempresaPanel";
import {
  construirCsvCertificados,
  construirDefinicionPdfCertificados,
} from "@/kontia/services/certificadosMonitorExport";
import type { EstadoMonitorCertificados } from "@/kontia/services/satCertificadosMonitorService";
import {
  configurarMonitorCertificados,
  ejecutarBarridoCertificados,
  ejecutarTareasVencidasCertificados,
  evaluarCertificadoVigencia,
  manejarPeticionMonitorCertificados,
  registrarCertificadoPublicoCer,
  reiniciarMonitorCertificadosParaTests,
} from "@/kontia/server/satCertificadosMonitor";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

function buildMockDerCertBase64(params: {
  serial: string;
  notBeforeUtc: string; // YYMMDDHHMMSSZ
  notAfterUtc: string; // YYMMDDHHMMSSZ
}): string {
  const bytes: number[] = [];
  const pushAscii = (s: string) => {
    for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i));
  };
  pushAscii(params.serial);
  bytes.push(0x17, 0x0d);
  pushAscii(params.notBeforeUtc);
  bytes.push(0x17, 0x0d);
  pushAscii(params.notAfterUtc);
  return Buffer.from(bytes).toString("base64");
}

describe("Monitor programado de vencimiento CSD y e.firma multiempresa", () => {
  beforeEach(() => {
    reiniciarMonitorCertificadosParaTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    delete process.env["LOVABLE_CRON_SECRET"];
  });

  it("clasifica vigencias de CSD y e.firma por semáforo (vencido, crítico, por vencer, vigente)", () => {
    const hoyIso = "2026-12-16";

    const vencido = evaluarCertificadoVigencia(
      {
        id: "c1",
        legalEntityId: "e1",
        rfc: "AAA010101AA1",
        empresaNombre: "Empresa Vencida SA",
        tipo: "csd",
        noCertificado: "30001000000500000001",
        validFrom: "2022-12-10",
        validTo: "2026-12-10",
        fuente: "registro_cer",
      },
      { diasAnticipacion: 60, diasCriticos: 15, hoyIso },
    );
    expect(vencido.semaforo).toBe("vencido");
    expect(vencido.diasRestantes).toBe(-6);

    const critico = evaluarCertificadoVigencia(
      {
        id: "c2",
        legalEntityId: "e2",
        rfc: "BBB020202BB2",
        empresaNombre: "Empresa Crítica SC",
        tipo: "efirma",
        noCertificado: "FIEL-BBB020202BB2",
        validFrom: null,
        validTo: "2026-12-26",
        fuente: "sat_credentials",
      },
      { diasAnticipacion: 60, diasCriticos: 15, hoyIso },
    );
    expect(critico.semaforo).toBe("critico");
    expect(critico.diasRestantes).toBe(10);

    const porVencer = evaluarCertificadoVigencia(
      {
        id: "c3",
        legalEntityId: "e3",
        rfc: "CCC030303CC3",
        empresaNombre: "Empresa Preventiva SA",
        tipo: "csd",
        noCertificado: "30001000000500000003",
        validFrom: "2023-01-20",
        validTo: "2027-01-20",
        fuente: "registro_cer",
      },
      { diasAnticipacion: 60, diasCriticos: 15, hoyIso },
    );
    expect(porVencer.semaforo).toBe("por_vencer");
    expect(porVencer.diasRestantes).toBe(35);

    const vigente = evaluarCertificadoVigencia(
      {
        id: "c4",
        legalEntityId: "e4",
        rfc: "DDD040404DD4",
        empresaNombre: "Empresa Vigente SA",
        tipo: "csd",
        noCertificado: "30001000000500000004",
        validFrom: "2025-06-01",
        validTo: "2029-06-01",
        fuente: "registro_cer",
      },
      { diasAnticipacion: 60, diasCriticos: 15, hoyIso },
    );
    expect(vigente.semaforo).toBe("vigente");
  });

  it("lee un archivo .cer ASN.1 DER sin llaves privadas, ejecuta barrido multiempresa, exporta CSV/PDF y responde al cron", async () => {
    const cerBase64 = buildMockDerCertBase64({
      serial: "30001000000500003416",
      notBeforeUtc: "221226000000Z",
      notAfterUtc: "261226235959Z",
    });

    const reg = await registrarCertificadoPublicoCer({
      organizationId: "org-despacho-1",
      legalEntityId: "ent-1",
      rfc: "NORTE200101AA1",
      empresaNombre: "Comercializadora del Norte SA",
      tipo: "csd",
      nombreArchivo: "CSD_NORTE.cer",
      base64: cerBase64,
    });
    expect(reg.certificado.noCertificado).toBe("30001000000500003416");
    expect(reg.certificado.validFrom).toBe("2022-12-26");
    expect(reg.certificado.validTo).toBe("2026-12-26");

    await configurarMonitorCertificados({
      organizationId: "org-despacho-1",
      habilitado: true,
      intervaloHoras: 24,
      diasAnticipacion: 60,
      diasCriticos: 15,
    });

    const estado = await ejecutarBarridoCertificados({
      organizationId: "org-despacho-1",
      origen: "manual",
      hoyIso: "2026-12-16",
      empresasFallback: [
        { legalEntityId: "ent-1", rfc: "NORTE200101AA1", nombre: "Comercializadora del Norte SA" },
        { legalEntityId: "ent-2", rfc: "SUR210202BB2", nombre: "Servicios del Sur SC" },
        { legalEntityId: "ent-3", rfc: "NUEVA220303CC3", nombre: "Cliente Sin Certificado SA" },
      ],
      certificadosFallback: [
        {
          id: "fiel:ent-2",
          legalEntityId: "ent-2",
          rfc: "SUR210202BB2",
          empresaNombre: "Servicios del Sur SC",
          tipo: "efirma",
          noCertificado: "FIEL-SUR210202BB2",
          validFrom: null,
          validTo: "2026-12-01", // vencido
          fuente: "sat_credentials",
        },
      ],
    });

    const r = estado.ultimoResumen!;
    expect(r.totalEmpresas).toBe(3);
    expect(r.totalCertificados).toBe(2);
    expect(r.vencidos).toBe(1);
    expect(r.criticos).toBe(1);
    expect(r.empresasSinRegistro).toBe(1);

    const csv = construirCsvCertificados({ resumen: r, despachoNombre: "Despacho Central" });
    expect(csv).toContain("Despacho Central");
    expect(csv).toContain("30001000000500003416");
    expect(csv).toContain("Cliente Sin Certificado SA");

    const pdf = construirDefinicionPdfCertificados({
      resumen: r,
      despachoNombre: "Despacho Central",
    });
    expect(pdf.pageOrientation).toBe("landscape");

    // Cron protegido con secreto
    process.env["LOVABLE_CRON_SECRET"] = "cron-cert-secreto";
    const reqDenied = new Request("http://localhost:3000/api/sat/certificados-monitor/cron", {
      method: "POST",
    });
    const resDenied = await manejarPeticionMonitorCertificados(reqDenied);
    expect(resDenied.status).toBe(401);

    const reqAllowed = new Request("http://localhost:3000/api/sat/certificados-monitor/cron", {
      method: "POST",
      headers: { Authorization: "Bearer cron-cert-secreto" },
    });
    const resAllowed = await manejarPeticionMonitorCertificados(reqAllowed);
    expect(resAllowed.status).toBe(200);
    const dataCron = (await resAllowed.json()) as { ok: boolean; ejecutadas: number };
    expect(dataCron.ok).toBe(true);
    expect(dataCron.ejecutadas).toBe(1);

    const vencidas = await ejecutarTareasVencidasCertificados({ forzarTodasActivas: true });
    expect(vencidas.ejecutadas).toBe(1);
  });

  it("renderiza MonitorCertificadosMultiempresaPanel, programa alertas y ejecuta barrido desde UI", async () => {
    const estadoInicial: EstadoMonitorCertificados = {
      ok: true,
      configuracion: {
        organizationId: "org-ui",
        habilitado: false,
        intervaloHoras: 24,
        diasAnticipacion: 60,
        diasCriticos: 15,
        actualizadoEn: "2026-12-16T08:00:00Z",
      },
      enEjecucion: false,
      ultimaEjecucionEn: null,
      proximaEjecucionEn: null,
      ultimoResumen: null,
      historial: [],
    };

    const estadoEjecutado: EstadoMonitorCertificados = {
      ...estadoInicial,
      configuracion: { ...estadoInicial.configuracion, habilitado: true },
      ultimaEjecucionEn: "2026-12-16T08:30:00Z",
      proximaEjecucionEn: "2026-12-17T08:30:00Z",
      ultimoResumen: {
        ejecutadoEn: "2026-12-16T08:30:00Z",
        origen: "manual",
        duracionMs: 18,
        fechaCorte: "2026-12-16",
        diasAnticipacion: 60,
        diasCriticos: 15,
        totalEmpresas: 2,
        totalCertificados: 1,
        vencidos: 0,
        criticos: 1,
        porVencer: 0,
        vigentes: 0,
        empresasSinRegistro: 1,
        alertasGeneradas: 1,
        certificados: [
          {
            id: "c-ui-1",
            legalEntityId: "e-ui-1",
            rfc: "UIEM010101AAA",
            empresaNombre: "Empresa UI Demo SA",
            tipo: "csd",
            noCertificado: "30001000000500009999",
            validFrom: "2022-12-25",
            validTo: "2026-12-25",
            fuente: "registro_cer",
            diasRestantes: 9,
            semaforo: "critico",
            accionSugerida: "Vence en 9 día(s): tramitar nuevo CSD en CertiSAT.",
          },
        ],
        empresasSinCertificado: [
          { legalEntityId: "e-ui-2", rfc: "SINC020202BBB", nombre: "Sin Registro SA" },
        ],
      },
    };

    const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/status")) {
        return new Response(JSON.stringify(estadoInicial), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify(estadoEjecutado), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchStub);

    render(
      <MonitorCertificadosMultiempresaPanel
        organizationId="org-ui"
        despachoNombre="Despacho Demo"
        entidades={[{ id: "e-ui-1", rfc: "UIEM010101AAA", name: "Empresa UI Demo SA" }]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Ejecutar barrido/i }));
    expect(await screen.findByText("Empresa UI Demo SA")).toBeInTheDocument();
    expect(screen.getByText("30001000000500009999")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Sin registro \(1\)/i }));
    expect(await screen.findByText("Sin Registro SA")).toBeInTheDocument();
  });
});
