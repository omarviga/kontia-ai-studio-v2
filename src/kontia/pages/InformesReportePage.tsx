import { useSearchParams } from 'react-router-dom';
import { ReporteViewer } from '@/kontia/components/reportes/ReporteViewer';
import FacturasEmitidasPage from './FacturasEmitidasPage';

export default function InformesReportePage() {
  const [params] = useSearchParams();
  const tipo = params.get('tipo') === 'emitidos' ? 'cfdi-emitidos' : 'cfdi-recibidos';
  return (
    <ReporteViewer reportId={tipo}>
      <FacturasEmitidasPage direction={tipo==='cfdi-emitidos'?'issued':'received'} />
    </ReporteViewer>
  );
}
