/**
 * KONTIA — Página de Validación de ISR de Nómina frente al Anexo 8 de la RMF
 * ---------------------------------------------------------------------------
 */
import { useAuth } from '@/kontia/contexts/AuthContext';
import { useActiveEntity } from '@/kontia/hooks/useActiveEntity';
import { NominaTabs } from '@/kontia/components/nomina/NominaTabs';
import { ValidacionIsrNominaPanel } from '@/kontia/components/nomina/ValidacionIsrNominaPanel';

export function NominaIsrPage() {
  const { activeOrganization } = useAuth();
  const { entityId, entities } = useActiveEntity(activeOrganization?.id ?? null);
  const empresaActiva = entities.find((e) => e.id === entityId) ?? null;

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <div className="space-y-2">
        <span className="text-xs uppercase tracking-wider font-semibold text-primary">Nómina y Fiscal</span>
        <h1 className="text-2xl font-bold text-on-surface">Validación de ISR · Anexo 8 RMF</h1>
        <p className="text-sm text-on-surface-variant">
          Organización activa:{' '}
          <span className="font-semibold text-on-surface">
            {activeOrganization?.name ?? 'Sin organización'}
          </span>
          {empresaActiva && (
            <>
              {' · '}
              <span className="font-medium text-on-surface">
                {empresaActiva.legal_name ?? empresaActiva.rfc}
              </span>
            </>
          )}
        </p>
      </div>

      <NominaTabs />

      <ValidacionIsrNominaPanel
        organizationId={activeOrganization?.id ?? null}
        legalEntityId={entityId}
        empresaNombre={empresaActiva?.legal_name ?? activeOrganization?.name ?? null}
        empresaRfc={empresaActiva?.rfc ?? null}
      />
    </div>
  );
}
export default NominaIsrPage;
