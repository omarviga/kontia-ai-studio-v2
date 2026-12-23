/**
 * KONTIA — Página de Validación de ISR de Nómina frente al Anexo 8 de la RMF
 * ---------------------------------------------------------------------------
 */
import { useAuth } from '@/kontia/contexts/AuthContext';
import { NominaTabs } from '@/kontia/components/nomina/NominaTabs';
import { AuditorIsrCfdiPanel } from '@/kontia/components/nomina/AuditorIsrCfdiPanel';
import { ValidacionIsrNominaPanel } from '@/kontia/components/nomina/ValidacionIsrNominaPanel';

export function NominaIsrPage() {
  const { activeOrganization } = useAuth();

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      <div className="space-y-2">
        <span className="text-xs uppercase tracking-wider font-semibold text-primary">Nómina y Fiscal</span>
        <h1 className="text-2xl font-bold text-on-surface">Validación de ISR · Anexo 8 RMF</h1>
        <p className="text-sm text-on-surface-variant">
          Organización activa: <span className="font-semibold text-on-surface">{activeOrganization?.name ?? 'Sin organización'}</span>
        </p>
      </div>

      <NominaTabs />

      <AuditorIsrCfdiPanel />

      <ValidacionIsrNominaPanel />
    </div>
  );
}
export default NominaIsrPage;
