// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Panel «Reglas faltantes» (B15, encargo 2026-12-12)
 * ---------------------------------------------------------------------------
 * Detector de qué enseñar a continuación: las clases de ClaveProdServ que caen
 * en revisión sin una regla que las resuelva, ordenadas por impacto.
 *
 * Vive DENTRO de la Bandeja Inteligente (no es pantalla nueva). No aprende nada:
 * «Clasificar ejemplo» abre el drawer real y el aprendizaje lo hace B4 al
 * confirmar. Al volver, el panel se refresca.
 *
 * La agregación la hace la vista SQL `reglas_faltantes_por_clase` (0229) con
 * security invoker: RLS y aislamiento por contribuyente los aplica Postgres.
 * Aquí no se traen miles de filas: llega una fila por clase.
 */
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/kontia/lib/supabase';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import { Panel, PanelHeader } from '@/kontia/components/ui/panel';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/kontia/components/ui/table';
import { FacturaDrawer } from '@/kontia/components/facturas/FacturaDrawer';
import { cargarCfdisUnificados } from '@/kontia/services/contabilidad/capaDatosCfdi';
import type { CfdiUnificado } from '@/kontia/services/contabilidad/adaptadorCfdi';

export interface ReglaFaltante {
  clase: string;
  descripcionEjemplo: string | null;
  cfdisEnRevision: number;
  importeTotal: number;
  cobertura: 'class' | 'family' | 'segment' | 'sin_regla';
  cfdiEjemploId: string;
  direccion: 'emitida' | 'recibida' | 'indeterminada';
}

const COBERTURA_LABEL: Record<ReglaFaltante['cobertura'], string> = {
  class: 'Cubierta en clase',
  family: 'Cubierta en familia',
  segment: 'Cubierta en segmento',
  sin_regla: 'Sin regla',
};

const COBERTURA_TONE: Record<ReglaFaltante['cobertura'], 'success' | 'warning' | 'danger'> = {
  class: 'success',
  family: 'warning',
  segment: 'warning',
  sin_regla: 'danger',
};

const money = (n: number) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 }).format(n || 0);

export function PanelReglasFaltantes({
  organizationId,
  legalEntityId,
}: {
  organizationId?: string;
  legalEntityId?: string;
}) {
  const [filas, setFilas] = useState<ReglaFaltante[]>([]);
  const [sinClasificar, setSinClasificar] = useState(0);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  // El drawer necesita el CFDI completo, no solo su UUID.
  const [cfdiAbierto, setCfdiAbierto] = useState<CfdiUnificado | null>(null);
  const [cargandoEjemplo, setCargandoEjemplo] = useState(false);

  const cargar = useCallback(async () => {
    if (!legalEntityId) {
      // Sin contribuyente activo no hay universo que medir; no se consulta.
      setFilas([]);
      setSinClasificar(0);
      return;
    }
    setCargando(true);
    setError('');
    try {
      // La vista ya aplica RLS (security invoker). El filtro por entidad se hace
      // en cliente porque la vista agrega por clase cruzando entidades.
      const { data, error: e } = await supabase
        .from('reglas_faltantes_por_clase')
        .select('legal_entity_id,clase,direccion,descripcion_ejemplo,cfdis_en_revision,importe_total,cobertura,cfdi_ejemplo_id')
        .eq('legal_entity_id', legalEntityId);
      if (e) throw new Error(e.message);
      setFilas(
        (data ?? []).map((r) => ({
          clase: String(r.clase),
          descripcionEjemplo: r.descripcion_ejemplo === null ? null : String(r.descripcion_ejemplo),
          cfdisEnRevision: Number(r.cfdis_en_revision ?? 0),
          importeTotal: Number(r.importe_total ?? 0),
          cobertura: String(r.cobertura) as ReglaFaltante['cobertura'],
          cfdiEjemploId: String(r.cfdi_ejemplo_id),
          direccion: String(r.direccion) as ReglaFaltante['direccion'],
        })),
      );

      // Contador informativo aparte: aún no sabemos si necesitan regla.
      const { count } = await supabase
        .from('cfdi_documents')
        .select('id', { count: 'exact', head: true })
        .is('classification_status', null);
      setSinClasificar(count ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron leer las reglas faltantes.');
    } finally {
      setCargando(false);
    }
  }, [legalEntityId]);

  useEffect(() => { void cargar(); }, [cargar]);

  async function abrirEjemplo(cfdiEjemploId: string) {
    if (!organizationId || !legalEntityId) {
      setError('Falta el contribuyente activo para abrir el CFDI de ejemplo.');
      return;
    }
    setCargandoEjemplo(true);
    setError('');
    try {
      // `cfdiEjemploId` es el id interno de `cfdi_documents`, no el UUID fiscal.
      const res = await cargarCfdisUnificados({ organizationId, legalEntityId, id: cfdiEjemploId });
      const cfdi = res.items[0] ?? null;
      if (!cfdi) { setError('No se encontró el CFDI de ejemplo.'); return; }
      setCfdiAbierto(cfdi);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar el CFDI de ejemplo.');
    } finally {
      setCargandoEjemplo(false);
    }
  }

  return (
    <Panel>
      <PanelHeader
        title="Reglas faltantes"
        description={
          cargando
            ? 'Leyendo qué clases necesitan regla…'
            : `${filas.length} clase(s) en revisión. Ordenadas por impacto: las que más se repiten primero.`
        }
      />
      {error && <p role="alert" className="px-5 pb-3 font-body-sm text-error">{error}</p>}

      {sinClasificar > 0 && (
        <p className="px-5 pb-3 font-body-sm text-on-surface-variant">
          {sinClasificar} CFDI sin clasificar todavía. Corre el motor en lote para saber si necesitan regla.
        </p>
      )}

      {!cargando && filas.length === 0 && !error && (
        <p className="px-5 py-4 font-body-sm text-on-surface-variant">
          Sin clases en revisión para este contribuyente: cobertura completa.
        </p>
      )}

      {filas.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Clase</TableHead>
                <TableHead>Dirección</TableHead>
                <TableHead>Ejemplo</TableHead>
                <TableHead>CFDI en revisión</TableHead>
                <TableHead>Importe</TableHead>
                <TableHead>Cobertura actual</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {filas.map((f) => (
                <TableRow key={f.clase}>
                  <TableCell><span className="font-mono font-semibold">{f.clase}</span></TableCell>
                  <TableCell>
                    <Badge variant={f.direccion === 'emitida' ? 'info' : f.direccion === 'recibida' ? 'neutral' : 'warning'}>
                      {f.direccion === 'emitida' ? 'Emitida' : f.direccion === 'recibida' ? 'Recibida' : 'Indeterminada'}
                    </Badge>
                  </TableCell>
                  <TableCell className="max-w-[22rem] truncate">{f.descripcionEjemplo ?? '—'}</TableCell>
                  <TableCell>{f.cfdisEnRevision}</TableCell>
                  <TableCell>{money(f.importeTotal)}</TableCell>
                  <TableCell>
                    <Badge variant={COBERTURA_TONE[f.cobertura]}>{COBERTURA_LABEL[f.cobertura]}</Badge>
                  </TableCell>
                  <TableCell>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={cargandoEjemplo}
                      onClick={() => void abrirEjemplo(f.cfdiEjemploId)}
                    >
                      Clasificar ejemplo
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* El drawer real: aprender aquí es responsabilidad de B4, no del panel. */}
      <FacturaDrawer
        cfdi={cfdiAbierto}
        organizationId={organizationId}
        legalEntityId={legalEntityId}
        onClose={() => setCfdiAbierto(null)}
        onSaved={() => { setCfdiAbierto(null); void cargar(); }}
      />
    </Panel>
  );
}



