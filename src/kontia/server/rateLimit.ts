/**
 * KONTIA — Limitador de peticiones en memoria (rate limiting)
 * ---------------------------------------------------------------------------
 * Protege los endpoints del servidor contra abuso, costos inesperados y
 * bloqueos por parte del SAT (p. ej. descargas repetidas del listado 69-B o
 * consultas SOAP en bucle).
 *
 * Diseño: ventana fija por clave (IP + ruta). Suficiente para un despliegue
 * de UNA instancia. Si se escala a varias instancias o a un entorno
 * serverless con instancias efímeras, migrar a un almacén compartido
 * (Redis, Upstash) conservando esta misma interfaz.
 */

export interface ParametrosLimite {
  /** Clave única del contador, p. ej. `api-sat:203.0.113.5`. */
  clave: string;
  /** Máximo de peticiones permitidas dentro de la ventana. */
  limite: number;
  /** Duración de la ventana en milisegundos. */
  ventanaMs: number;
  /** Reloj inyectable para pruebas. Por defecto `Date.now`. */
  ahora?: () => number;
}

export interface ResultadoLimite {
  permitido: boolean;
  /** Peticiones restantes dentro de la ventana actual. */
  restante: number;
  /** Milisegundos hasta que la ventana se reinicia. */
  reintentoEnMs: number;
}

interface Contador {
  usadas: number;
  reinicioEn: number;
}

/** Umbral de limpieza para evitar crecimiento sin límite del mapa. */
const MAX_CONTADORES = 10_000;

const contadores = new Map<string, Contador>();

function limpiarCaducados(ahora: number): void {
  if (contadores.size < MAX_CONTADORES) return;
  for (const [clave, contador] of contadores) {
    if (contador.reinicioEn <= ahora) contadores.delete(clave);
  }
}

export function limitarPeticiones(params: ParametrosLimite): ResultadoLimite {
  if (!Number.isFinite(params.limite) || params.limite < 1) {
    throw new Error("El límite de peticiones debe ser un entero mayor o igual a 1.");
  }
  if (!Number.isFinite(params.ventanaMs) || params.ventanaMs < 1) {
    throw new Error("La ventana del límite debe ser un entero mayor o igual a 1 ms.");
  }

  const reloj = params.ahora ?? Date.now;
  const ahora = reloj();
  limpiarCaducados(ahora);

  const actual = contadores.get(params.clave);
  if (!actual || actual.reinicioEn <= ahora) {
    contadores.set(params.clave, {
      usadas: 1,
      reinicioEn: ahora + params.ventanaMs,
    });
    return {
      permitido: true,
      restante: Math.max(0, params.limite - 1),
      reintentoEnMs: params.ventanaMs,
    };
  }

  if (actual.usadas >= params.limite) {
    return { permitido: false, restante: 0, reintentoEnMs: actual.reinicioEn - ahora };
  }

  actual.usadas += 1;
  return {
    permitido: true,
    restante: Math.max(0, params.limite - actual.usadas),
    reintentoEnMs: actual.reinicioEn - ahora,
  };
}

/** Respuesta HTTP 429 estándar cuando el límite se excede. */
export function respuestaLimiteExcedido(resultado: ResultadoLimite): Response {
  return new Response(
    JSON.stringify({
      error: "Demasiadas peticiones. Espera un momento antes de volver a intentar.",
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": String(Math.max(1, Math.ceil(resultado.reintentoEnMs / 1000))),
      },
    },
  );
}

/** Sólo para pruebas: reinicia el estado compartido. */
export function reiniciarLimitesParaTests(): void {
  contadores.clear();
}
