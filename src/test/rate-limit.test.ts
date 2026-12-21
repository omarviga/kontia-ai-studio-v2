import { beforeEach, describe, expect, it } from "vitest";
import {
  limitarPeticiones,
  reiniciarLimitesParaTests,
  respuestaLimiteExcedido,
} from "@/kontia/server/rateLimit";

describe("limitarPeticiones", () => {
  beforeEach(() => {
    reiniciarLimitesParaTests();
  });

  it("permite hasta el límite y bloquea después", () => {
    const reloj = () => 1_000_000;
    const params = { clave: "prueba", limite: 2, ventanaMs: 60_000 };

    expect(limitarPeticiones({ ...params, ahora: reloj }).permitido).toBe(true);
    expect(limitarPeticiones({ ...params, ahora: reloj }).permitido).toBe(true);

    const bloqueada = limitarPeticiones({ ...params, ahora: reloj });
    expect(bloqueada.permitido).toBe(false);
    expect(bloqueada.restante).toBe(0);
    expect(bloqueada.reintentoEnMs).toBeGreaterThan(0);
  });

  it("reinicia el contador al expirar la ventana", () => {
    let ahora = 5_000_000;
    const reloj = () => ahora;
    const params = { clave: "ventana", limite: 1, ventanaMs: 10_000 };

    expect(limitarPeticiones({ ...params, ahora: reloj }).permitido).toBe(true);
    expect(limitarPeticiones({ ...params, ahora: reloj }).permitido).toBe(false);

    ahora += 10_001;
    expect(limitarPeticiones({ ...params, ahora: reloj }).permitido).toBe(true);
  });

  it("mantiene contadores independientes por clave", () => {
    const reloj = () => 7_000_000;
    const ventana = { ventanaMs: 60_000, ahora: reloj };

    expect(limitarPeticiones({ ...ventana, clave: "a", limite: 1 }).permitido).toBe(true);
    expect(limitarPeticiones({ ...ventana, clave: "b", limite: 1 }).permitido).toBe(true);
    expect(limitarPeticiones({ ...ventana, clave: "a", limite: 1 }).permitido).toBe(false);
  });

  it("rechaza parámetros inválidos", () => {
    expect(() => limitarPeticiones({ clave: "x", limite: 0, ventanaMs: 1000 })).toThrow();
    expect(() => limitarPeticiones({ clave: "x", limite: 1, ventanaMs: 0 })).toThrow();
  });
});

describe("respuestaLimiteExcedido", () => {
  it("devuelve 429 con Retry-After y cuerpo en español", async () => {
    const respuesta = respuestaLimiteExcedido({
      permitido: false,
      restante: 0,
      reintentoEnMs: 30_000,
    });

    expect(respuesta.status).toBe(429);
    expect(respuesta.headers.get("Retry-After")).toBe("30");
    expect(respuesta.headers.get("Cache-Control")).toBe("no-store");

    const cuerpo = (await respuesta.json()) as { error?: string };
    expect(cuerpo.error).toContain("Demasiadas peticiones");
  });
});
