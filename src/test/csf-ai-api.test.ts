import { describe, expect, it, vi } from "vitest";
import { manejarPeticionAnalisisCsf } from "@/kontia/server/csfAnalyzeApi";

function makeRequest(body: unknown, opts: { method?: string; token?: string } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.token) headers["authorization"] = `Bearer ${opts.token}`;
  return new Request("http://localhost:3000/api/csf/analyze", {
    method: opts.method ?? "POST",
    headers,
    body: opts.method === "GET" ? undefined : JSON.stringify(body),
  });
}

describe("POST /api/csf/analyze", () => {
  it("rechaza métodos distintos a POST con 405", async () => {
    const res = await manejarPeticionAnalisisCsf(makeRequest({}, { method: "GET" }), {
      isAuthConfiguredFn: () => false,
    });
    expect(res.status).toBe(405);
  });

  it("exige token Bearer cuando Supabase Auth está configurado", async () => {
    const res = await manejarPeticionAnalisisCsf(
      makeRequest({ rawText: "RFC: HRA811221Q94" }),
      {
        isAuthConfiguredFn: () => true,
      },
    );
    expect(res.status).toBe(401);
  });

  it("rechaza cuerpo sin archivo ni texto con 400", async () => {
    const res = await manejarPeticionAnalisisCsf(makeRequest({}), {
      isAuthConfiguredFn: () => false,
      apiKeyOverride: "test-key",
    });
    expect(res.status).toBe(400);
  });

  it("rechaza MIME no permitido con 400", async () => {
    const res = await manejarPeticionAnalisisCsf(
      makeRequest({
        fileBase64: Buffer.from("<svg/>").toString("base64"),
        mimeType: "image/svg+xml",
        fileName: "archivo.svg",
      }),
      {
        isAuthConfiguredFn: () => false,
        apiKeyOverride: "test-key",
      },
    );
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/no permitido/i);
  });

  it("devuelve 503 cuando falta GEMINI_API_KEY", async () => {
    const res = await manejarPeticionAnalisisCsf(
      makeRequest({ rawText: "RFC: HRA811221Q94 Código Postal: 38620" }),
      {
        isAuthConfiguredFn: () => false,
        apiKeyOverride: "",
      },
    );
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: string };
    expect(json.error).toMatch(/GEMINI_API_KEY/i);
  });

  it("normaliza respuesta JSON estructurada de Gemini en CsfExtraida", async () => {
    const createMock = vi.fn().mockResolvedValue({
      output_text: JSON.stringify({
        rfc: "hra-811221-q94",
        idCif: "14071241467",
        razonSocial: "HIELO Y REFRIGERACION DE ACAMBARO LA POLAR",
        regimenCapital: "SOCIEDAD ANONIMA DE CAPITAL VARIABLE",
        fechaEmision: "2026-12-21",
        fechaInicioOperaciones: "1981-12-21",
        estatusPadron: "ACTIVO",
        domicilio: {
          codigoPostal: "38620",
          tipoVialidad: "",
          nombreVialidad: "PROL ZARAGOZA",
          numeroExterior: "615",
          colonia: "RANCHO GRANDE",
          municipio: "ACAMBARO",
          entidadFederativa: "GUANAJUATO",
        },
        actividades: [
          {
            orden: 1,
            descripcion: "Elaboración de hielo",
            porcentaje: 100,
            fechaInicio: "1981-12-21",
          },
        ],
        regimenes: [
          {
            descripcion: "Régimen General de Ley Personas Morales",
            codigoSat: "601",
            fechaInicio: "2002-03-31",
          },
        ],
        obligaciones: [
          {
            descripcion: "Pago definitivo mensual de IVA.",
            vencimiento: "A más tardar el día 17 del mes inmediato posterior.",
            fechaInicio: "2002-03-31",
          },
        ],
        resumenIa: "Persona moral activa en régimen 601 con domicilio fiscal en CP 38620.",
        advertencias: [],
      }),
    });

    const res = await manejarPeticionAnalisisCsf(
      makeRequest(
        {
          xmlText: '<cfdi:Emisor Rfc="HRA811221Q94" RegimenFiscal="601" />',
          fileName: "csf_hra.xml",
          targetRoleHint: "empresa",
        },
        { token: "valid-token" },
      ),
      {
        isAuthConfiguredFn: () => true,
        verifyBearerFn: async () => ({ ok: true }),
        createClientFn: () => ({ interactions: { create: createMock } }),
      },
    );

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      csf: {
        origen: string;
        rfc: string;
        domicilio: { codigoPostal: string; calleYNumero: string };
        regimenes: Array<{ codigoSat: string | null }>;
        obligaciones: Array<{ claveKontia: string; periodicidad: string }>;
        resumenIa?: string;
        estatusNormalizado: string;
      };
    };

    expect(createMock).toHaveBeenCalledTimes(1);
    const callArgs = createMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(callArgs["store"]).toBe(false);
    expect(json.csf.origen).toBe("ai");
    expect(json.csf.rfc).toBe("HRA811221Q94");
    expect(json.csf.estatusNormalizado).toBe("active");
    expect(json.csf.domicilio.codigoPostal).toBe("38620");
    expect(json.csf.domicilio.calleYNumero).toBe("PROL ZARAGOZA No. 615");
    expect(json.csf.regimenes[0]?.codigoSat).toBe("601");
    expect(json.csf.obligaciones[0]?.claveKontia).toBe("iva_mensual");
    expect(json.csf.resumenIa).toContain("601");
  });

  it("devuelve 502 si Gemini entrega JSON inválido", async () => {
    const res = await manejarPeticionAnalisisCsf(
      makeRequest({ rawText: "texto cualquiera" }),
      {
        isAuthConfiguredFn: () => false,
        createClientFn: () => ({
          interactions: {
            create: async () => ({ output_text: "no es json valido {" }),
          },
        }),
      },
    );
    expect(res.status).toBe(502);
  });

  it("propaga errores 429 y 403 de Gemini con mensajes claros", async () => {
    const res429 = await manejarPeticionAnalisisCsf(
      makeRequest({ rawText: "RFC: HRA811221Q94" }),
      {
        isAuthConfiguredFn: () => false,
        createClientFn: () => ({
          interactions: {
            create: async () => {
              const err = new Error("RESOURCE_EXHAUSTED: quota exceeded") as Error & {
                status: number;
              };
              err.status = 429;
              throw err;
            },
          },
        }),
      },
    );
    expect(res429.status).toBe(429);
    const body429 = (await res429.json()) as { error: string };
    expect(body429.error).toMatch(/cuota|Settings > Secrets/i);

    const res403 = await manejarPeticionAnalisisCsf(
      makeRequest({ rawText: "RFC: HRA811221Q94" }),
      {
        isAuthConfiguredFn: () => false,
        createClientFn: () => ({
          interactions: {
            create: async () => {
              const err = new Error("PERMISSION_DENIED") as Error & { status: number };
              err.status = 403;
              throw err;
            },
          },
        }),
      },
    );
    expect(res403.status).toBe(403);
    const body403 = (await res403.json()) as { error: string };
    expect(body403.error).toMatch(/Settings > Secrets/i);
  });
});
