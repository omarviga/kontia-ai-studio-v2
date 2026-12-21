import { ReporteViewer } from '@/kontia/components/reportes/ReporteViewer';
import FacturasEmitidasPage from './FacturasEmitidasPage';

export default function CfdiEmitidosPage() {
  return (
    <ReporteViewer reportId="cfdi-emitidos">
      <FacturasEmitidasPage />
    </ReporteViewer>
  );
}
