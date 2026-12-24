/**
 * KONTIA — Cola de concurrencia deslizante
 * ---------------------------------------------------------------------------
 * Mantiene hasta N trabajadores activos de manera continua (sliding window)
 * sin esperar al elemento más lento de cada bloque fijo, y cede el hilo
 * principal periódicamente durante lotes CPU-intensivos (parseo XML).
 */

export interface OpcionesCola {
  concurrencia?: number | undefined;
  signal?: AbortSignal | undefined;
  /** Cede un tick al navegador cada M elementos completados (útil en parseo síncrono). */
  cederCada?: number | undefined;
  onAvance?: ((hechos: number, total: number) => void) | undefined;
}

const cederAlNavegador = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

export async function ejecutarEnCola<T, R>(
  items: readonly T[],
  opciones: OpcionesCola,
  trabajador: (item: T, index: number) => Promise<R>,
): Promise<Array<R | undefined>> {
  const total = items.length;
  const resultados: Array<R | undefined> = new Array(total);
  if (total === 0) return resultados;

  const concurrencia = Math.max(1, Math.min(total, Math.floor(opciones.concurrencia ?? 6)));
  const cederCada = opciones.cederCada && opciones.cederCada > 0 ? opciones.cederCada : 0;
  let siguienteIndice = 0;
  let hechos = 0;

  async function correrTrabajador(): Promise<void> {
    while (siguienteIndice < total) {
      if (opciones.signal?.aborted) break;
      const idx = siguienteIndice++;
      const item = items[idx]!;
      resultados[idx] = await trabajador(item, idx);
      hechos++;
      opciones.onAvance?.(hechos, total);
      if (cederCada > 0 && hechos % cederCada === 0 && siguienteIndice < total) {
        await cederAlNavegador();
      }
    }
  }

  await Promise.all(Array.from({ length: concurrencia }, () => correrTrabajador()));
  return resultados;
}
