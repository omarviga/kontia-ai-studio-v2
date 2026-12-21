/**
 * useMediaQuery — breakpoint reactivo para anchos de columna y colSpan.
 *
 * POR QUÉ NO SOLO CSS
 *
 * Ocultar columnas con `display:none` funciona para las celdas, pero las filas de grupo y totales
 * de una tabla necesitan `colSpan` igual al número de columnas VISIBLES. Un `colSpan={6}` fijo en
 * una tabla donde solo se ven 2 columnas hace que el navegador calcule un grid más ancho y el
 * contenido desborde (medido: +85px en 1024). CSS no puede cambiar `colSpan`; React sí.
 */
import { useEffect, useState } from 'react';

export function useMediaQuery(query: string): boolean {
  const [coincide, setCoincide] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(query);
    const onChange = () => setCoincide(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);

  return coincide;
}
