import type { QueryClient } from '@tanstack/react-query';

/** Query keys cuyo contenido cambia al importar, clasificar o cancelar CFDI/REP. */
export const CLAVES_TRAS_IMPORTAR_CFDI = [
  'cfdi-invoices',
  'invoice-display',
  'expense-cfdi-search',
  'operation-readiness',
  'dfn-resumen',
  'rep-followup',
  'reconciliation-ppd',
] as const;

export const EVENTO_CFDI_ACTUALIZADO = 'kontia:cfdi-updated';

/** Invalidación única tras importar o cancelar: toda pantalla de comprobantes y conciliación se entera por aquí. */
export async function invalidarTrasImportarCfdi(cache: QueryClient): Promise<void> {
  await cache.invalidateQueries({
    predicate: (q) => (CLAVES_TRAS_IMPORTAR_CFDI as readonly string[]).includes(String(q.queryKey[0])),
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(EVENTO_CFDI_ACTUALIZADO, { detail: { at: Date.now() } }));
  }
}
