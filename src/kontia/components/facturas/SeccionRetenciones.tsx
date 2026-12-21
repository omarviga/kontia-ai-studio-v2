/**
 * KONTIA — Sección de retenciones del drawer (encargo 2026-12-13)
 * ---------------------------------------------------------------------------
 * Muestra el desglose (subtotal, IVA, ISR retenido, IVA retenido, neto) y los
 * hallazgos del motor `evaluarRetencionesDocumento`.
 *
 * Las reglas se cargan UNA vez por montaje (no por fila) desde
 * `sat_reglas_retencion` filtrando `estado = 'aprobada'`. El componente no
 * calcula tasas: solo llama al motor con las reglas aprobadas y muestra su
 * resultado.
 *
 * No bloquea nada: KONTIA detecta y explica. La corrección del XML es del
 * despacho.
 */
import { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, Calculator } from 'lucide-react';
import { supabase } from '@/kontia/lib/supabase';
import type { CfdiUnificado } from '@/kontia/services/contabilidad/adaptadorCfdi';
import type { ReglaRetencion } from '@/kontia/services/clasificacionFiscal';
import { evaluarRetencionesDocumento } from '@/kontia/services/retencionesService';
import { aCfdiRetencion } from '@/kontia/services/contabilidad/retencionDesdeCfdi';
import { hallazgosDeRetencion, totalNetoCentavos, type HallazgoRetencion } from '@/kontia/services/contabilidad/hallazgosRetencion';
import { consultarClasificaciones } from '@/kontia/services/clasificacionFiscal';
import type { SubtipoConcepto } from '@/kontia/services/contabilidad/naturalezaConcepto';

const mxn = (centavos: number) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(centavos / 100);

export function SeccionRetenciones({ cfdi }: { cfdi: CfdiUnificado }) {
  const [reglas, setReglas] = useState<ReglaRetencion[] | null>(null);
  const [subtipoPorConcepto, setSubtipoPorConcepto] = useState<Record<number, SubtipoConcepto>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    let vivo = true;
    Promise.all([
      // Solo reglas APROBADAS: el motor aplica únicamente esas.
      supabase
        .from('sat_reglas_retencion')
        .select('codigo,impuesto,naturaleza_concepto,subtipo_concepto,regimen_emisor,tipo_persona_emisor,tipo_persona_receptor,base_calculo,tasa,fundamento,vigencia_desde,vigencia_hasta,estado')
        .eq('estado', 'aprobada'),
      // Naturaleza confirmada por el contador o por la clasificación previa.
      supabase
        .from('cfdi_conceptos')
        .select('numero,clave_prodserv,clasificacion_naturaleza,naturaleza_confirmada')
        .eq('cfdi_document_id', cfdi.id),
    ])
      .then(async ([reglasRes, conceptosRes]) => {
        if (!vivo) return;
        if (reglasRes.error) { setError(reglasRes.error.message); return; }
        setReglas((reglasRes.data ?? []) as ReglaRetencion[]);

        // Subtipo confirmado por concepto, por orden de precedencia:
        //   1. naturaleza_confirmada (contador) → bien/servicio.
        //   2. clasificacion_naturaleza → bien/servicio.
        //   3. sat_clave_clasificacion → bien/servicio curados.
        const filas = (conceptosRes.data ?? []) as Array<{
          numero: number; clave_prodserv: string;
          clasificacion_naturaleza: string | null; naturaleza_confirmada: string | null;
        }>;
        const claves = filas.map((f) => String(f.clave_prodserv)).filter((k) => /^\d{8}$/.test(k));
        const curadas = claves.length > 0 ? await consultarClasificaciones(claves) : new Map<string, string>();

        const mapa: Record<number, SubtipoConcepto> = {};
        for (const f of filas) {
          const natura = f.naturaleza_confirmada ?? f.clasificacion_naturaleza
            ?? curadas.get(String(f.clave_prodserv)) ?? null;
          // Un servicio confirmado no dice el subtipo (profesional vs comercial):
          // eso lo decide el contador vía override. Aquí solo bien vs indeterminado.
          mapa[f.numero] = natura === 'bien' ? 'bien' : 'indeterminado';
        }
        setSubtipoPorConcepto(mapa);
      })
      .catch((e) => { if (vivo) setError(e instanceof Error ? e.message : 'Error cargando retenciones'); });
    return () => { vivo = false; };
  }, [cfdi.id]);

  // Solo aplica a CFDI de ingreso recibidos (el contribuyente es el receptor).
  if (cfdi.cfdiType !== 'I') return null;

  if (error) {
    return (
      <section className="rounded-xl border border-outline-variant p-4" aria-label="Retenciones">
        <p className="font-body-sm text-error">No se pudieron cargar las reglas de retención: {error}</p>
      </section>
    );
  }

  // Mientras cargan las reglas no se afirma nada.
  if (reglas === null) {
    return (
      <section className="rounded-xl border border-outline-variant p-4" aria-label="Retenciones">
        <p className="font-body-sm text-on-surface-variant">Evaluando retenciones…</p>
      </section>
    );
  }

  const resultado = evaluarRetencionesDocumento(
    aCfdiRetencion(cfdi, {
      emisorRegimen: cfdi.emisorRegimen,
      subtipoPorConcepto,
      origenSubtipo: 'confirmada',
    }),
    reglas,
  );

  if (!resultado.incluido) {
    return (
      <section className="rounded-xl border border-outline-variant p-4" aria-label="Retenciones">
        <p className="font-body-sm text-on-surface-variant">
          Retenciones: {resultado.motivoExclusion ?? 'el CFDI no entra al análisis.'}
        </p>
      </section>
    );
  }

  // Nada que reportar: sin retención aplicable ni declarada.
  const hallazgos = hallazgosDeRetencion(resultado, reglas);
  const sinRetencion = resultado.esperadoIsrCentavos === 0
    && resultado.esperadoIvaCentavos === 0
    && resultado.retIsrCentavos === 0
    && resultado.retIvaCentavos === 0;
  if (sinRetencion && hallazgos.length === 0) return null;

  const neto = totalNetoCentavos(resultado);

  return (
    <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4" aria-label="Retenciones">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-headline-sm">
          <Calculator size={18} className="text-secondary" aria-hidden="true" />
          Retenciones
        </h3>
        {resultado.retencionDiferida && (
          <span className="rounded-full bg-warning-container px-2 py-0.5 font-label-xs text-on-warning-container">
            PPD: se difiere al pago
          </span>
        )}
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 font-body-sm sm:grid-cols-3">
        <Dato etiqueta="Subtotal" valor={mxn(resultado.subtotalCentavos)} />
        <Dato etiqueta="IVA trasladado" valor={mxn(resultado.ivaCentavos)} />
        <Dato etiqueta="ISR retenido" valor={mxn(resultado.retIsrCentavos)} />
        <Dato etiqueta="IVA retenido" valor={mxn(resultado.retIvaCentavos)} />
        <Dato etiqueta="Total neto" valor={mxn(neto)} destacado />
        {resultado.esperadoIsrCentavos > 0 && (
          <Dato etiqueta="ISR esperado" valor={mxn(resultado.esperadoIsrCentavos)} />
        )}
        {resultado.esperadoIvaCentavos > 0 && (
          <Dato etiqueta="IVA esperado" valor={mxn(resultado.esperadoIvaCentavos)} />
        )}
      </dl>

      {hallazgos.length > 0 && (
        <ul className="mt-3 space-y-2">
          {hallazgos.map((h, i) => <ItemHallazgo key={`${h.codigo}-${i}`} hallazgo={h} />)}
        </ul>
      )}

      {resultado.advertencias.length > 0 && (
        <ul className="mt-3 space-y-1">
          {resultado.advertencias.map((a, i) => (
            <li key={i} className="font-label-xs text-on-surface-variant">· {a}</li>
          ))}
        </ul>
      )}

      <p className="mt-3 font-label-xs text-on-surface-variant">
        Calculado con las reglas aprobadas del SAT en KONTIA. KONTIA no ajusta el total
        ni inventa retenciones: si falta, se marca para que el contador decida.
      </p>
    </section>
  );
}

function Dato({ etiqueta, valor, destacado }: { etiqueta: string; valor: string; destacado?: boolean }) {
  return (
    <div>
      <dt className="font-label-xs uppercase tracking-wide text-on-surface-variant">{etiqueta}</dt>
      <dd className={destacado ? 'font-headline-sm' : 'font-body-sm'}>{valor}</dd>
    </div>
  );
}

function ItemHallazgo({ hallazgo }: { hallazgo: HallazgoRetencion }) {
  const esError = hallazgo.severity === 'error';
  const Icono = esError ? AlertCircle : AlertTriangle;
  return (
    <li className={`rounded-lg border p-2.5 ${esError ? 'border-error/40 bg-error-container/20' : 'border-warning/40 bg-warning-container/20'}`}>
      <div className="flex items-start gap-2">
        <Icono size={16} className={`mt-0.5 shrink-0 ${esError ? 'text-error' : 'text-warning'}`} aria-hidden="true" />
        <div className="min-w-0">
          <p className={`font-label-xs uppercase tracking-wide ${esError ? 'text-error' : 'text-warning'}`}>
            {hallazgo.codigo}
          </p>
          <p className="font-body-sm text-on-surface">{hallazgo.mensaje}</p>
          <p className="mt-1 font-label-xs text-on-surface-variant">{hallazgo.accion}</p>
          {hallazgo.fundamento.length > 0 && (
            <p className="mt-1 font-label-xs text-on-surface-variant">
              Fundamento: {hallazgo.fundamento.join(' · ')}
            </p>
          )}
        </div>
      </div>
    </li>
  );
}
