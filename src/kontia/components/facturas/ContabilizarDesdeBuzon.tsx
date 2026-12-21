/**
 * KONTIA — Contabilizar un CFDI desde el buzón
 * ---------------------------------------------------------------------------
 * Encargo 2026-12-10: el contador genera la póliza y la contabiliza sin salir
 * de /facturas.
 *
 * Reutiliza el constructor existente (`construirPropuestasCfdiLote` y
 * `contabilizarPropuestaCfdi`): no reimplementa reglas contables. El flujo es
 * en dos pasos y siempre con confirmación humana:
 *   1. Generar propuesta (draft) — no toca la contabilidad.
 *   2. Contabilizar — registra la póliza en firme.
 */
import { useEffect, useState } from 'react';
import { Loader2, FileCheck2, AlertTriangle, Check } from 'lucide-react';
import { Button } from '@/kontia/components/ui/button';
import { getSupabase } from '@/kontia/lib/supabase';
import { useAuth } from '@/kontia/contexts/AuthContext';
import {
  construirPropuestasCfdiLote,
  contabilizarPropuestaCfdi,
} from '@/kontia/services/contabilidad/constructorPolizaCfdi';

type Estado = 'sin_propuesta' | 'propuesta' | 'contabilizada';

export function ContabilizarDesdeBuzon({
  uuid,
  onContabilizado,
}: {
  uuid: string;
  onContabilizado?: () => void;
}) {
  const { activeOrganization, activeLegalEntity } = useAuth();
  const organizationId = activeOrganization?.id ?? '';
  const legalEntityId = activeLegalEntity?.id ?? '';
  const [detalle, setDetalle] = useState('');
  const [estado, setEstado] = useState<Estado>('sin_propuesta');
  const [cargando, setCargando] = useState(true);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  useEffect(() => {
    let vivo = true;
    if (!organizationId || !legalEntityId || !uuid) { setCargando(false); return; }
    setCargando(true);
    void (async () => {
      try {
        const sb = getSupabase();
        const { data } = await sb
          .from('accounting_proposals')
          .select('id,status')
          .eq('organization_id', organizationId)
          .eq('legal_entity_id', legalEntityId)
          .eq('source_key', 'cfdi:' + (
            await sb.from('cfdi_documents').select('id').eq('legal_entity_id', legalEntityId).eq('uuid', uuid).maybeSingle()
          ).data?.id)
          .maybeSingle();
        if (!vivo) return;
        if (!data) { setEstado('sin_propuesta'); setDetalle(''); return; }
        setDetalle(String(data.id));
        setEstado(String(data.status) === 'posted' ? 'contabilizada' : 'propuesta');
      } catch (e) {
        if (vivo) setError(e instanceof Error ? e.message : 'No se pudo leer el estado contable.');
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [organizationId, legalEntityId, uuid]);

  async function generar() {
    setTrabajando(true); setError(''); setOk('');
    try {
      if (!organizationId || !legalEntityId) throw new Error('Falta la empresa activa.');
      const r = await construirPropuestasCfdiLote({ organizationId, legalEntityId, cfdiUuids: [uuid] });
      if (r.errores.length > 0) throw new Error(r.errores[0]!.mensaje);
      setEstado('propuesta');
      setOk('Propuesta generada en borrador. Revísala antes de contabilizar.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar la propuesta.');
    } finally {
      setTrabajando(false);
    }
  }

  async function contabilizar() {
    setTrabajando(true); setError(''); setOk('');
    try {
      if (!legalEntityId) throw new Error('Falta la empresa activa.');
      await contabilizarPropuestaCfdi({ legalEntityId, cfdiUuid: uuid });
      setEstado('contabilizada');
      setOk('Póliza contabilizada. Ya es visible en Balanza y Anexo 24.');
      onContabilizado?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo contabilizar.');
    } finally {
      setTrabajando(false);
    }
  }

  if (cargando) {
    return <p className="flex items-center gap-2 font-body-sm text-on-surface-variant"><Loader2 className="h-4 w-4 animate-spin" /> Cargando estado contable…</p>;
  }

  return (
    <div className="space-y-2">
      {estado === 'contabilizada' && (
        <p className="flex items-center gap-2 font-body-sm text-success"><Check className="h-4 w-4" /> Póliza contabilizada.</p>
      )}

      {estado === 'sin_propuesta' && (
        <>
          <p className="font-body-sm text-on-surface-variant">
            Este CFDI aún no tiene propuesta de póliza. Generarla no contabiliza nada.
          </p>
          <Button variant="secondary" disabled={trabajando} onClick={generar}>
            {trabajando ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <FileCheck2 className="mr-1 h-4 w-4" />}
            Generar propuesta
          </Button>
        </>
      )}

      {estado === 'propuesta' && (
        <>
          <p className="font-body-sm text-on-surface-variant">
            Hay una propuesta en <strong>borrador</strong>. Contabilizar la registra en firme; no se puede deshacer desde el buzón.
          </p>
          <Button variant="primary" disabled={trabajando} onClick={contabilizar}>
            {trabajando ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />}
            Contabilizar póliza
          </Button>
        </>
      )}

      {error && <p role="alert" className="flex items-start gap-2 font-body-sm text-error"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
      {ok && <p role="status" className="rounded-lg bg-success-container/40 p-2 font-body-sm text-success">{ok}</p>}
    </div>
  );
}
