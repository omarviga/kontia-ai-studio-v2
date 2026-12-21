import { ReporteViewer } from '@/kontia/components/reportes/ReporteViewer';
import FacturasEmitidasPage from './FacturasEmitidasPage';

export default function CfdiRecibidosPage() {
  return (
    <ReporteViewer reportId="cfdi-recibidos">
      <FacturasEmitidasPage direction="received" />
    </ReporteViewer>
  );
}
