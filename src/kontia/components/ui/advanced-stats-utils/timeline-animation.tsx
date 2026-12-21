'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';

/**
 * Envoltorio de animación de entrada para el pulso del Inicio.
 * Usa `motion` (ya instalado) y dispara una sola vez al entrar en viewport.
 * Conserva la API del componente original (`animationNum`, `timelineRef`) para poder
 * reutilizar el diseño sin atarlo a una línea de tiempo global.
 */
export function TimelineAnimation({
  animationNum,
  timelineRef: _timelineRef,
  className,
  children,
}: {
  animationNum: number;
  timelineRef?: React.RefObject<HTMLDivElement | null>;
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const nodo = ref.current;
    if (!nodo) return;
    const observer = new IntersectionObserver(
      ([entrada]) => {
        if (entrada?.isIntersecting) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { threshold: 0.15 }
    );
    observer.observe(nodo);
    return () => observer.disconnect();
  }, []);

  return (
    <motion.div
      ref={ref}
      initial={{ opacity: 0, y: 14 }}
      animate={visible ? { opacity: 1, y: 0 } : { opacity: 0, y: 14 }}
      transition={{ duration: 0.45, delay: Math.max(0, animationNum - 1) * 0.06, ease: 'easeOut' }}
      className={className}
    >
      {children}
    </motion.div>
  );
}
