import { useMemo, useState } from 'react';

/**
 * Paginación de vista para tablas pesadas: el conjunto completo sigue
 * disponible para exportar, pero el DOM solo monta una página.
 */
export function usePaginacion<T>(items: T[], porPagina = 50) {
  const [pagina, setPagina] = useState(0);
  const totalPaginas = Math.max(1, Math.ceil(items.length / porPagina));
  const actual = Math.min(pagina, totalPaginas - 1);
  const filasPagina = useMemo(
    () => items.slice(actual * porPagina, actual * porPagina + porPagina),
    [items, actual, porPagina]
  );
  return { pagina: actual, setPagina, totalPaginas, filasPagina };
}

export function ControlesPaginacion({
  pagina, totalPaginas, total, onPagina,
}: {
  pagina: number; totalPaginas: number; total: number; onPagina: (p: number) => void;
}) {
  if (totalPaginas <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 font-label-xs text-on-surface-variant">
      <span>Página {pagina + 1} de {totalPaginas} · {total} filas en total (la exportación usa el conjunto completo)</span>
      <button type="button" className="rounded-lg border border-outline-variant px-2 py-1 font-semibold disabled:opacity-40" disabled={pagina <= 0} onClick={() => onPagina(pagina - 1)}>Anterior</button>
      <button type="button" className="rounded-lg border border-outline-variant px-2 py-1 font-semibold disabled:opacity-40" disabled={pagina >= totalPaginas - 1} onClick={() => onPagina(pagina + 1)}>Siguiente</button>
    </div>
  );
}
