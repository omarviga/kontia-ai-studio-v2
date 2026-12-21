import {createPortal} from 'react-dom';
/**
 * Aviso flotante compartido por las pantallas de operación.
 *
 * Estaba duplicado dentro de `LegacyModuleOnePage`; se extrajo para que las pantallas nuevas
 * (`/conciliacion`, `/cuentas`, `/proveedores`) no repitan el markup ni diverjan en estilo.
 */
import type { Toast } from '@/kontia/hooks/useConciliacionShell';

export function ShellToast({ toast,onDismiss }: { toast: Toast;onDismiss?:()=>void }) {
  if (!toast||typeof document==='undefined') return null;
  return createPortal(
    <div
      role={toast.type==='error'?'alert':'status'}
      style={{zIndex:200,maxWidth:'min(560px,calc(100vw - 32px))'}}
      className={`fixed bottom-6 right-6 px-4 py-3 rounded-xl shadow-xl text-xs font-semibold flex items-center gap-2 border ${
        toast.type === 'error'
          ? 'bg-rose-900 text-white border-rose-800'
          : 'bg-slate-900 text-white border-slate-800'
      }`}
    >
      <span
        className={`w-2 h-2 rounded-full ${
          toast.type === 'error' ? 'bg-rose-400' : 'bg-emerald-400'
        }`}
      />
      <span>{toast.message}</span>{onDismiss&&<button type="button" aria-label="Cerrar aviso" onClick={onDismiss} className="px-2 py-1 border rounded">Cerrar</button>}
    </div>,document.body
  );
}
