/**
 * ErrorAmigable — estado de error sin tecnicismos, con botón para reintentar.
 * ---------------------------------------------------------------------------
 * Muestra solo un mensaje corto en español; el detalle técnico vive en el
 * registro (console.error + telemetría vía `registrarError`), no en pantalla.
 */
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { Button } from './button';

export function ErrorAmigable({
  mensaje,
  onRetry,
  compacto,
}: {
  mensaje: string;
  onRetry?: () => void;
  compacto?: boolean;
}) {
  if (compacto) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-error-container/40 p-2 font-body-sm text-error"
      >
        <span className="flex items-center gap-1.5">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {mensaje}
        </span>
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            Reintentar
          </Button>
        )}
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-2 rounded-xl border border-error/30 bg-error-container/20 px-6 py-8 text-center"
    >
      <span className="grid size-10 place-items-center rounded-xl bg-error-container text-on-error-container">
        <AlertTriangle size={19} aria-hidden="true" />
      </span>
      <p className="font-headline-sm text-on-surface">{mensaje}</p>
      <p className="max-w-[46ch] font-body-sm text-on-surface-variant">
        Puedes reintentar; si el problema persiste, avisa al administrador. El detalle quedó
        registrado.
      </p>
      {onRetry && (
        <Button variant="primary" onClick={onRetry}>
          <RotateCcw className="mr-1 h-4 w-4" aria-hidden="true" />
          Reintentar
        </Button>
      )}
    </div>
  );
}
