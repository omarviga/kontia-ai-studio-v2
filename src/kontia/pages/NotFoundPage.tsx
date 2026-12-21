import { Link } from 'react-router-dom';
import { Page, PageHeader } from '@/kontia/components/ui/page';
import { Panel, PanelBody } from '@/kontia/components/ui/panel';

export function NotFoundPage() {
  return (
    <Page>
      <PageHeader title="Página no encontrada" description="Revisa la dirección o usa el buscador para encontrar un módulo." />
      <Panel>
        <PanelBody>
          <Link to="/" className="inline-flex rounded-lg bg-primary px-4 py-2 font-semibold text-on-primary">
            Ir al Resumen
          </Link>
        </PanelBody>
      </Panel>
    </Page>
  );
}
