import { describe, expect, it } from "vitest";
import {
  auditarEntornoProduccion,
  entornoSupabaseConfigurado,
  leerEntornoSupabase,
} from "@/kontia/server/envConfig";

const ENTORNO_VALIDO: Record<string, string> = {
  SUPABASE_URL: "https://ejemplo.supabase.co",
  SUPABASE_PUBLISHABLE_KEY: "sb_publishable_demo",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_demo",
  KONTIA_MASTER_KEY: "1f".repeat(32),
  LOVABLE_CRON_SECRET: "secreto-demo",
};

describe("leerEntornoSupabase", () => {
  it("acepta las variantes VITE_ de url y clave", () => {
    const entorno = leerEntornoSupabase({
      VITE_SUPABASE_URL: "https://v.co",
      VITE_SUPABASE_ANON_KEY: "anon-demo",
    });
    expect(entorno.url).toBe("https://v.co");
    expect(entorno.publishableKey).toBe("anon-demo");
    expect(entorno.serviceRoleKey).toBe("");
  });

  it("tolera comillas y espacios accidentales", () => {
    const entorno = leerEntornoSupabase({
      SUPABASE_URL: '  "https://q.co"  ',
      SUPABASE_PUBLISHABLE_KEY: "clave",
    });
    expect(entorno.url).toBe("https://q.co");
  });
});

describe("entornoSupabaseConfigurado (fail-closed)", () => {
  it("es true sólo con URL y clave pública", () => {
    expect(entornoSupabaseConfigurado(ENTORNO_VALIDO)).toBe(true);
  });

  it("es false si falta la clave pública", () => {
    expect(
      entornoSupabaseConfigurado({ SUPABASE_URL: "https://x.co", SUPABASE_SERVICE_ROLE_KEY: "s" }),
    ).toBe(false);
  });

  it("es false si falta la URL", () => {
    expect(entornoSupabaseConfigurado({ SUPABASE_PUBLISHABLE_KEY: "k" })).toBe(false);
  });
});

describe("auditarEntornoProduccion", () => {
  it("aprueba un entorno completo sin errores ni advertencias", () => {
    const resultado = auditarEntornoProduccion(ENTORNO_VALIDO);
    expect(resultado.ok).toBe(true);
    expect(resultado.errores).toEqual([]);
    expect(resultado.advertencias).toEqual([]);
  });

  it("reporta error cuando falta la configuración obligatoria", () => {
    const resultado = auditarEntornoProduccion({});
    expect(resultado.ok).toBe(false);
    expect(resultado.errores.some((e) => e.includes("SUPABASE_URL"))).toBe(true);
    expect(resultado.errores.some((e) => e.includes("SUPABASE_PUBLISHABLE_KEY"))).toBe(true);
    expect(resultado.errores.some((e) => e.includes("SUPABASE_SERVICE_ROLE_KEY"))).toBe(true);
  });

  it("rechaza una service role key igual a la clave pública", () => {
    const resultado = auditarEntornoProduccion({
      ...ENTORNO_VALIDO,
      SUPABASE_SERVICE_ROLE_KEY: ENTORNO_VALIDO["SUPABASE_PUBLISHABLE_KEY"] ?? "",
    });
    expect(resultado.ok).toBe(false);
  });

  it("rechaza una master key mal formada", () => {
    const resultado = auditarEntornoProduccion({
      ...ENTORNO_VALIDO,
      KONTIA_MASTER_KEY: "corta",
    });
    expect(resultado.ok).toBe(false);
    expect(resultado.errores.some((e) => e.includes("KONTIA_MASTER_KEY"))).toBe(true);
  });

  it("advierte (no bloquea) cuando faltan secretos opcionales", () => {
    const resultado = auditarEntornoProduccion({
      ...ENTORNO_VALIDO,
      KONTIA_MASTER_KEY: "",
      LOVABLE_CRON_SECRET: "",
    });
    expect(resultado.ok).toBe(true);
    expect(resultado.advertencias.length).toBe(2);
  });
});
