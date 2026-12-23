// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Declaraciones SAT
 * ---------------------------------------------------------------------------
 * Hoy cubre la **DIOT**: arma el archivo de carga masiva desde los CFDI recibidos del período,
 * muestra advertencias y permite descargarlo. KONTIA NO envía declaraciones: el archivo se sube a
 * la plataforma de DIOT del SAT.
 *
 * Incluye exportadores XML individuales. El centro contable genera paquetes desde snapshots
 * y valida los XSD en servidor antes de habilitar la descarga final.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { calcularBalanza } from '@/kontia/services/contabilidad/calcularBalanza';
import { construirAuxiliarCuentas } from '@/kontia/services/contabilidad/construirAuxiliarCuentas';
import { construirAuxiliarFolios } from '@/kontia/services/contabilidad/construirAuxiliarFolios';
import {
  generarAuxiliarCuentasXml,
  generarAuxiliarFoliosXml,
  generarBalanzaXml,
  generarCatalogoCuentasXml,
  generarPolizasXml,
  mapearBalanzaAXml,
  nombreArchivoAuxiliarCuentas,
  nombreArchivoAuxiliarFolios,
  nombreArchivoBalanza,
  nombreArchivoCatalogo,
  nombreArchivoPolizas,
  type CuentaBalanza,
  type CuentaCatalogo,
  type PolizaXml,
} from '@/kontia/services/anexo24Service';
import { validarXmlPlz } from '@/kontia/services/contabilidad/validarPlz';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import {
  CAMPOS_DIOT,
  NOMBRES_CAMPOS,
  OPERACIONES_POR_TERCERO,
  TIPOS_OPERACION,
  construirDiot,
  generarTxtDiot,
  LAYOUT_DIOT,
  VERSION_LAYOUT_DIOT,
  validarTxtDiot,
  resumenDiot,
  validarArchivoDiot,
  type CfdiParaDiot,
  type FilaDiot,
} from '@/kontia/services/diotService';
import {
  cargarAnalisisRetenciones,
  evaluarConsistenciaDiot,
  type AnalisisRetencionesPeriodo,
  type EstadoConciliacionRetencion,
  type ObligacionRetencionResumen,
} from '@/kontia/services/retencionesService';
import { ComparacionCruzadaIvaIsrPanel } from '@/kontia/components/obligaciones/ComparacionCruzadaIvaIsrPanel';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

const ETIQUETA_OPERACION: Record<string, string> = {
  [TIPOS_OPERACION.enajenacionBienes]: 'Enajenación de bienes',
  [TIPOS_OPERACION.serviciosProfesionales]: 'Servicios profesionales',
  [TIPOS_OPERACION.usoGoceTemporal]: 'Uso o goce temporal',
  [TIPOS_OPERACION.importacionBienesServicios]: 'Importación',
  [TIPOS_OPERACION.importacionTransferenciaVirtual]: 'Importación transf. virtual',
  [TIPOS_OPERACION.otros]: 'Otros (85)',
  [TIPOS_OPERACION.operacionesGlobales]: 'Operaciones globales',
};

const dinero = (n: number): string =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

const dineroCentavos = (n: number): string =>
  (n / 100).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const ETIQUETA_RETENCION: Record<EstadoConciliacionRetencion, string> = {
  consistente: 'Consistente',
  faltante: 'Faltante',
  exceso: 'Exceso',
  indeterminado: 'Revisar',
  no_aplica: 'No aplica',
};

const VARIANTE_RETENCION: Record<
  EstadoConciliacionRetencion,
  'success' | 'warning' | 'danger' | 'info' | 'neutral'
> = {
  consistente: 'success',
  faltante: 'danger',
  exceso: 'warning',
  indeterminado: 'warning',
  no_aplica: 'neutral',
};

const VARIANTE_CHECK: Record<
  'ok' | 'info' | 'advertencia' | 'error',
  'success' | 'info' | 'warning' | 'danger'
> = {
  ok: 'success',
  info: 'info',
  advertencia: 'warning',
  error: 'danger',
};

const ETIQUETA_CHECK: Record<'ok' | 'info' | 'advertencia' | 'error', string> = {
  ok: 'Correcto',
  info: 'Informativo',
  advertencia: 'Revisar',
  error: 'Corregir',
};

export function DeclaracionesPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entidadRfc, setEntidadRfc] = useState<string | null>(null);
  // Deep link: /declaraciones?periodo=2026-03 (útil para revisar un mes concreto).
  const [searchParams] = useSearchParams();
  const [periodo, setPeriodo] = useState(() => {
    const param = searchParams.get('periodo');
    return param && /^\d{4}-\d{2}$/.test(param) ? param : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  });
  const [tipoOperacion, setTipoOperacion] = useState<string>(TIPOS_OPERACION.otros);
  /** Tipo de operación DIOT por proveedor (providers.diot_operation_type). */
  const [tiposPorRfc, setTiposPorRfc] = useState<Record<string, string>>({});
  const [cfdis, setCfdis] = useState<CfdiParaDiot[]>([]);
  const [extranjerosDiot, setExtranjerosDiot] = useState<import('@/kontia/services/diotService').TerceroExtranjeroDiot[]>([]);
  const [advertenciasExtranjeras, setAdvertenciasExtranjeras] = useState<string[]>([]);
  const [cuentasAnexo, setCuentasAnexo] = useState<CuentaCatalogo[]>([]);
  const [balanzaAnexo, setBalanzaAnexo] = useState<CuentaBalanza[]>([]);
  const [polizasAnexo, setPolizasAnexo] = useState<PolizaXml[]>([]);
  const [avisoAnexo, setAvisoAnexo] = useState<string | null>(null);
  const [avisoPolizas, setAvisoPolizas] = useState<string | null>(null);
  const [entidadId, setEntidadId] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [analisisRetenciones, setAnalisisRetenciones] =
    useState<AnalisisRetencionesPeriodo | null>(null);
  const [obligacionesRetenciones, setObligacionesRetenciones] = useState<
    ObligacionRetencionResumen[]
  >([]);
  const [avisoRetenciones, setAvisoRetenciones] = useState<string | null>(null);
  const [validacionTxt, setValidacionTxt] = useState<{ nombre: string; registros: number; valido: boolean; errores: string[] } | null>(null);

  // Contador de generación: al cambiar de período, una respuesta vieja no debe
  // escribir el estado (carrera entre la carga de noviembre y la de octubre).
  const cargaActual = useRef(0);

  const cargar = useCallback(async () => {
    const carga = ++cargaActual.current;
    // Limpiar lo del período anterior de inmediato: ni cifras viejas ni parpadeo.
    setAnalisisRetenciones(null);
    setObligacionesRetenciones([]);
    if (!orgId) {
      setCfdis([]);
      setEntidadRfc(null);
      setAnalisisRetenciones(null);
      setObligacionesRetenciones([]);
      return;
    }
    setCargando(true);
    setError(null);
    setAvisoRetenciones(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const entidad = entities.find((e) => e.id === activa) ?? null;
      setEntidadRfc(entidad ? entidad.rfc : null);
      setEntidadId(entidad ? entidad.id : null);
      if (!entidad) {
        setCfdis([]);
        setAnalisisRetenciones(null);
        setObligacionesRetenciones([]);
        return;
      }
      // Tipo de operación DIOT por proveedor (default 85; captura manual).
      const { data: proveedores } = await sb
        .from('providers')
        .select('rfc, diot_operation_type')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id));
      const mapaTipos: Record<string, string> = {};
      for (const p of proveedores ?? []) {
        mapaTipos[String(p.rfc).toUpperCase()] = String(p.diot_operation_type ?? '85');
      }
      setTiposPorRfc(mapaTipos);
      // Anexo 24: catálogo de cuentas y balanza del período.
      try {
        const { data: cuentas } = await sb
          .from('chart_of_accounts')
          .select('account_code, account_name, account_type, sat_grouping_code')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id))
          .eq('is_active', true)
          .order('account_code', { ascending: true });
        setCuentasAnexo(
          (cuentas ?? []).map((c) => ({
            codigo: String(c.account_code),
            nombre: String(c.account_name),
            codigoAgrupador: String(c.sat_grouping_code ?? ''),
            tipo: String(c.account_type),
          }))
        );
        const [anioAnexo, mesAnexo] = periodo.split('-').map(Number);
        const desde = `${anioAnexo}-${String(mesAnexo).padStart(2, '0')}-01`;
        const hasta = new Date(Date.UTC(anioAnexo, mesAnexo, 0)).toISOString().slice(0, 10);
        const datosContables = await cargarDatosContables(String(entidad.id));
        const resultado = calcularBalanza(datosContables, { desde, hasta });
        setBalanzaAnexo(mapearBalanzaAXml(resultado.filas));
        setAvisoAnexo(null);
      } catch (e) {
        setBalanzaAnexo([]);
        setAvisoAnexo(
          `No se pudo preparar la balanza del período: ${(e as Error).message}. El catálogo sí puede generarse.`
        );
      }
      // Pólizas del período (sólo contabilizadas) para el XML Anexo 24.
      try {
        const [anioP, mesP] = periodo.split('-').map(Number);
        const desdeP = `${anioP}-${String(mesP).padStart(2, '0')}-01`;
        const hastaP = new Date(Date.UTC(anioP, mesP, 0)).toISOString().slice(0, 10);
        const { data: asientos } = await sb
          .from('journal_entries')
          .select('id, entry_number, entry_date, concept')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id))
          .eq('status', 'posted')
          .gte('entry_date', desdeP)
          .lte('entry_date', hastaP)
          .order('entry_date', { ascending: true })
          .order('entry_number', { ascending: true });
        const ids = (asientos ?? []).map((a) => String(a.id));
        if (ids.length === 0) {
          setPolizasAnexo([]);
          setAvisoPolizas(null);
        } else {
          const { data: lineas } = await sb
            .from('journal_lines')
            .select('journal_entry_id, line_number, concept, debit, credit, account_id')
            .in('journal_entry_id', ids)
            .order('line_number', { ascending: true });
          const cuentasIds = [...new Set((lineas ?? []).map((l) => String(l.account_id)))];
          const { data: cuentasCont } = await sb
            .from('chart_of_accounts')
            .select('id, account_code, account_name')
            .in('id', cuentasIds);
          const porCuenta = new Map(
            (cuentasCont ?? []).map((c) => [String(c.id), { code: String(c.account_code), name: String(c.account_name) }])
          );
          const polizas: PolizaXml[] = (asientos ?? []).map((a) => {
            const delAsiento = (lineas ?? []).filter((l) => String(l.journal_entry_id) === String(a.id));
            return {
              numUnIdenPol: String(a.entry_number),
              fecha: String(a.entry_date).slice(0, 10),
              concepto: String(a.concept),
              transacciones: delAsiento.map((l) => {
                const cuenta = porCuenta.get(String(l.account_id));
                return {
                  numCta: cuenta?.code ?? '',
                  desCta: cuenta?.name ?? '',
                  concepto: String(l.concept ?? a.concept),
                  debe: Number(l.debit),
                  haber: Number(l.credit),
                };
              }),
            };
          });
          setPolizasAnexo(polizas);
          setAvisoPolizas(null);
        }
      } catch (e) {
        setPolizasAnexo([]);
        setAvisoPolizas(`No se pudieron preparar las pólizas: ${(e as Error).message}`);
      }
      const [anio, mes] = periodo.split('-').map(Number);
      const inicio = new Date(Date.UTC(anio, mes - 1, 1)).toISOString();
      const fin = new Date(Date.UTC(anio, mes, 1)).toISOString();
      const { data, error: errQ } = await sb
        .from('cfdi_documents')
        .select('id, uuid, cfdi_type, sat_status, issue_date, issuer_rfc, issuer_name, subtotal_amount, discount_amount, ieps_amount, iva_base, iva_amount, ret_isr, ret_iva, payment_method')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id))
        .eq('receiver_rfc', String(entidad.rfc))
        .gte('issue_date', inicio)
        .lt('issue_date', fin)
        .order('issue_date', { ascending: true });
      if (errQ) throw new Error(`Leyendo CFDI recibidos: ${errQ.message}`);

      // Relaciones CfdiRelacionados de las notas de crédito del período: sin relación no se netea.
      const relacionadasPorUuid = new Map<string, string[]>();
      const idsE = (data ?? [])
        .filter((cfdi) => String(cfdi.cfdi_type) === 'E')
        .map((cfdi) => String(cfdi.id));
      if (idsE.length > 0) {
        const { data: relaciones } = await sb
          .from('cfdi_relations')
          .select('source_cfdi_id, related_cfdi_uuid')
          .in('source_cfdi_id', idsE);
        const uuidPorId = new Map((data ?? []).map((cfdi) => [String(cfdi.id), String(cfdi.uuid).toUpperCase()]));
        for (const r of relaciones ?? []) {
          const uuid = uuidPorId.get(String(r.source_cfdi_id));
          if (!uuid) continue;
          const arr = relacionadasPorUuid.get(uuid) ?? [];
          arr.push(String(r.related_cfdi_uuid).toUpperCase());
          relacionadasPorUuid.set(uuid, arr);
        }
      }

      setCfdis(
        (data ?? []).map((c) => ({
          uuid: String(c.uuid),
          tipo: String(c.cfdi_type),
          estatusSat: String(c.sat_status),
          fecha: String(c.issue_date),
          emisorRfc: String(c.issuer_rfc),
          emisorNombre: String(c.issuer_name),
          subtotal: Number(c.subtotal_amount),
          descuento: Number(c.discount_amount ?? 0),
        ieps: Number(c.ieps_amount ?? 0),
        ivaBase: c.iva_base == null ? undefined : Number(c.iva_base),
          iva: Number(c.iva_amount),
          retencionIva: Number(c.ret_iva ?? 0),
          retencionIsr: Number(c.ret_isr ?? 0),
          metodoPago: c.payment_method ? String(c.payment_method).trim().toUpperCase() : null,
          relacionados: relacionadasPorUuid.get(String(c.uuid).toUpperCase()) ?? [],
        }))
      );

      // Proveedores extranjeros aprobados: DIOT tipo 05 / operación 07.
      const { data: extDocs } = await sb
        .from('foreign_documents')
        .select('id,counterparty_name,tax_id,country,amount_mxn,tax_base_mxn,iva_amount_mxn,tax_treatment,proposal_id,tax_proposal_id')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id))
        .eq('kind', 'payable')
        .gte('issue_date', inicio)
        .lt('issue_date', fin);
      const idsPropuesta = [...new Set((extDocs ?? []).flatMap((d) => [d.proposal_id, d.tax_proposal_id]).filter(Boolean).map(String))];
      const estadosPropuesta = new Map<string,string>();
      if (idsPropuesta.length > 0) {
        const { data: propuestas } = await sb.from('accounting_proposals').select('id,status').in('id', idsPropuesta);
        for (const p of propuestas ?? []) estadosPropuesta.set(String(p.id), String(p.status));
      }
      const terceros: import('@/kontia/services/diotService').TerceroExtranjeroDiot[] = [];
      const avisosExt: string[] = [];
      for (const d of extDocs ?? []) {
        const originalAprobada = d.proposal_id && estadosPropuesta.get(String(d.proposal_id)) === 'posted';
        if (!originalAprobada) continue;
        if (String(d.tax_treatment ?? '').toLowerCase() === 'none') { avisosExt.push(String(d.counterparty_name) + ': compra extranjera sin IVA; requiere captura manual en la DIOT.'); continue; }
        const ivaAprobado = d.tax_proposal_id && estadosPropuesta.get(String(d.tax_proposal_id)) === 'posted';
        const base = Number(d.tax_base_mxn ?? 0) > 0 ? Number(d.tax_base_mxn) : Number(d.amount_mxn ?? 0);
        terceros.push({ id: String(d.id), nombre: String(d.counterparty_name), taxId: d.tax_id ? String(d.tax_id) : null, pais: d.country ? String(d.country) : null, baseMxn: base, ivaMxn: ivaAprobado ? Number(d.iva_amount_mxn ?? 0) : 0, advertencias: ivaAprobado ? [] : ['IVA pendiente de aprobación: no se incluye en campo 26.'] });
      }
      setExtranjerosDiot(terceros); setAdvertenciasExtranjeras(avisosExt);
      // Retenciones: motor por concepto + estado de las obligaciones del período.
      let avisoRet: string | null = null;
      try {
        const analisis = await cargarAnalisisRetenciones({
          organizationId: orgId,
          legalEntityId: String(entidad.id),
          anio,
          mes,
        });
        if (carga !== cargaActual.current) return; // respuesta de una carga vieja
        setAnalisisRetenciones(analisis);
      } catch (e) {
        setAnalisisRetenciones(null);
        avisoRet = `No se pudo analizar retenciones: ${(e as Error).message}`;
      }
      try {
        const { data: obligaciones, error: errObligaciones } = await sb
          .from('tax_obligations')
          .select('obligation_key, status, calculated_amount')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id))
          .eq('period_year', anio)
          .eq('period_month', mes)
          .in('obligation_key', ['retenciones_iva', 'retenciones_isr']);
        if (errObligaciones) throw new Error(errObligaciones.message);
        const filasObligaciones = (obligaciones ?? []) as Array<Record<string, any>>;
        setObligacionesRetenciones(
          filasObligaciones.map((o) => ({
            key: String(o.obligation_key),
            status: String(o.status),
            calculatedAmountCentavos:
              o.calculated_amount === null || o.calculated_amount === undefined
                ? null
                : Math.round(Number(o.calculated_amount) * 100),
          }))
        );
      } catch (e) {
        setObligacionesRetenciones([]);
        const mensaje = `No se pudieron leer las obligaciones de retenciones: ${(e as Error).message}`;
        avisoRet = avisoRet ? `${avisoRet} · ${mensaje}` : mensaje;
      }
      setAvisoRetenciones(avisoRet);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, periodo]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const { filas, advertencias } = useMemo(() => {
    if (!entidadRfc) return { filas: [] as FilaDiot[], advertencias: [] as string[] };
    return construirDiot(cfdis, {
      rfcReceptor: entidadRfc,
      tipoOperacion,
      tipoOperacionPorRfc: tiposPorRfc,
      tercerosExtranjeros: extranjerosDiot,
      retencionesPpd: (analisisRetenciones?.pagosPpd ?? [])
        .filter((p) => p.incluido && p.origenRetencion !== 'desconocido')
        .map((p) => ({
          rfc: p.emisorRfc,
          nombre: p.emisorNombre,
          retIva: p.retIvaCentavos / 100,
          retIsr: p.retIsrCentavos / 100,
          uuid: p.uuid,
          fechaPago: p.fechaPago,
        })),
    });
  }, [cfdis, extranjerosDiot, entidadRfc, tipoOperacion, tiposPorRfc, analisisRetenciones]);

  const resumen = useMemo(() => resumenDiot(filas), [filas]);
  const validacion = useMemo(() => validarArchivoDiot(filas), [filas]);
  const consistenciaRetenciones = useMemo(() => {
    if (!analisisRetenciones) return null;
    return evaluarConsistenciaDiot({
      documentos: analisisRetenciones.documentos,
      pagosPpd: analisisRetenciones.pagosPpd,
      resumen: analisisRetenciones.resumen,
      filasDiot: filas,
      resumenDiot: {
        proveedores: resumen.proveedores,
        retIva: resumen.retIva,
        retIsr: resumen.retIsr,
      },
      obligaciones: obligacionesRetenciones,
    });
  }, [analisisRetenciones, filas, resumen, obligacionesRetenciones]);

  const validarArchivo = async (file: File | null) => {
    if (!file) return;
    const texto = await file.text();
    const resultado = validarTxtDiot(texto);
    setValidacionTxt({ nombre: file.name, registros: resultado.registros, valido: resultado.valido, errores: resultado.errores });
  };

  const descargar = () => {
    if (!validacion.valido) {
      setError('No se puede descargar: el archivo tiene errores de estructura.');
      return;
    }
    const contenido = generarTxtDiot(filas);
    const blob = new Blob([contenido], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `DIOT_${entidadRfc ?? 'RFC'}_${periodo.replace('-', '')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setAviso(`Archivo generado: ${filas.length} proveedor(es), ${CAMPOS_DIOT} campos por registro.`);
  };

  const cambiarTipoOperacionProveedor = async (rfc: string, tipo: string) => {
    if (!orgId) return;
    setError(null);
    try {
      const sb = getSupabase();
      const { error: err } = await sb
        .from('providers')
        .update({ diot_operation_type: tipo })
        .eq('organization_id', orgId)
        .eq('rfc', rfc);
      if (err) throw new Error(err.message);
      setTiposPorRfc((prev) => ({ ...prev, [rfc.toUpperCase()]: tipo }));
      setAviso(`Tipo de operación de ${rfc} actualizado a ${tipo}.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const descargarAuxiliarCuentas = async () => {
    if (!entidadId || !entidadRfc) return;
    setError(null);
    try {
      const [anio, mes] = periodo.split('-').map(Number);
      const desde = `${anio}-${String(mes).padStart(2, '0')}-01`;
      const hasta = new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
      const datos = await cargarDatosContables(entidadId);
      const resultado = construirAuxiliarCuentas(datos, { desde, hasta });
      if (resultado.errores.length > 0) {
        setError(`No se generó el auxiliar de cuentas: ${resultado.errores.join(' · ')}`);
        return;
      }
      if (resultado.cuentas.length === 0) {
        setError('El período no tiene movimientos contabilizados: no se genera un auxiliar vacío.');
        return;
      }
      const { xml } = generarAuxiliarCuentasXml({
        rfc: entidadRfc,
        anio,
        mes: String(mes).padStart(2, '0'),
        tipoSolicitud: 'FC',
        cuentas: resultado.cuentas,
      });
      descargarArchivoXml(
        nombreArchivoAuxiliarCuentas(entidadRfc, anio, String(mes).padStart(2, '0')),
        xml,
        'Auxiliar de cuentas XML'
      );
      setAviso(
        `Auxiliar de cuentas: ${resultado.cuentas.length} cuenta(s), ${resultado.polizasIncluidas} póliza(s) del período.`
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const descargarAuxiliarFolios = async () => {
    if (!entidadId || !entidadRfc || !orgId) return;
    setError(null);
    try {
      const [anio, mes] = periodo.split('-').map(Number);
      const desde = `${anio}-${String(mes).padStart(2, '0')}-01`;
      const hasta = new Date(Date.UTC(anio, mes, 0)).toISOString().slice(0, 10);
      const datos = await cargarDatosContables(entidadId);

      // UUIDs referenciados por pólizas contabilizadas del período.
      const uuids = new Set<string>();
      for (const poliza of datos.polizas) {
        if (String(poliza.status) !== 'posted') continue;
        const fecha = String(poliza.date).slice(0, 10);
        if (fecha < desde || fecha > hasta) continue;
        for (const linea of poliza.lines) {
          const uuid = String(linea.uuidCfdi ?? '').trim().toUpperCase();
          if (uuid) uuids.add(uuid);
        }
      }
      if (uuids.size === 0) {
        setError(
          'Ninguna póliza del período tiene CFDI vinculado (journal_lines.uuid_cfdi): no se genera un auxiliar de folios vacío. Vincula los CFDI en las pólizas o usa el auxiliar de cuentas.'
        );
        return;
      }

      const sb = getSupabase();
      const lista = [...uuids];
      const cfdis: Array<{ uuid: string; totalAmount: number; issuerRfc: string; paymentForm: string | null }> = [];
      for (let i = 0; i < lista.length; i += 200) {
        const { data, error: errCfdi } = await sb
          .from('cfdi_documents')
          .select('uuid, total_amount, issuer_rfc, payment_form')
          .eq('organization_id', orgId)
          .in('uuid', lista.slice(i, i + 200));
        if (errCfdi) throw new Error(`Leyendo CFDI para folios: ${errCfdi.message}`);
        for (const cfdi of data ?? []) {
          cfdis.push({
            uuid: String(cfdi.uuid),
            totalAmount: Number(cfdi.total_amount),
            issuerRfc: String(cfdi.issuer_rfc ?? ''),
            paymentForm: cfdi.payment_form === null ? null : String(cfdi.payment_form),
          });
        }
      }

      const resultado = construirAuxiliarFolios(datos, cfdis, { desde, hasta });
      if (resultado.errores.length > 0) {
        setError(
          `No se generó el auxiliar de folios: ${resultado.errores.slice(0, 5).join(' · ')}` +
            (resultado.errores.length > 5 ? ` … y ${resultado.errores.length - 5} más.` : '')
        );
        return;
      }
      if (resultado.folios.length === 0) {
        setError('No hay pólizas con CFDI vinculado en el período: el auxiliar de folios saldría vacío.');
        return;
      }
      const { xml } = generarAuxiliarFoliosXml({
        rfc: entidadRfc,
        anio,
        mes: String(mes).padStart(2, '0'),
        tipoSolicitud: 'FC',
        folios: resultado.folios,
      });
      descargarArchivoXml(
        nombreArchivoAuxiliarFolios(entidadRfc, anio, String(mes).padStart(2, '0')),
        xml,
        'Auxiliar de folios XML'
      );
      setAviso(`Auxiliar de folios: ${resultado.folios.length} póliza(s), ${resultado.folios.reduce((n, f) => n + f.comprobantes.length, 0)} comprobante(s).`);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const descargarArchivoXml = (nombre: string, xml: string, queEs: string) => {
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    a.click();
    URL.revokeObjectURL(url);
    setAviso(`${queEs} generado (${nombre}). Borrador sin validación XSD en esta descarga. Use el centro contable para generar el paquete validado.`);
  };

  const descargarCatalogo = () => {
    if (!entidadRfc) return;
    try {
      setError(null);
      const [anio, mes] = periodo.split('-').map(Number);
      const { xml, advertencias } = generarCatalogoCuentasXml({
        rfc: entidadRfc,
        anio,
        mes: String(mes).padStart(2, '0'),
        cuentas: cuentasAnexo,
      });
      descargarArchivoXml(
        nombreArchivoCatalogo(entidadRfc, anio, String(mes).padStart(2, '0')),
        xml,
        'Catálogo de cuentas XML'
      );
      if (advertencias.length > 0) setError(advertencias.join(' · '));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const descargarBalanza = () => {
    if (!entidadRfc) return;
    try {
      setError(null);
      const [anio, mes] = periodo.split('-').map(Number);
      const resultado = generarBalanzaXml({
        rfc: entidadRfc,
        anio,
        mes: String(mes).padStart(2, '0'),
        tipoEnvio: 'N',
        cuentas: balanzaAnexo,
      });
      if (!resultado.cuadra) throw new Error('La balanza no cuadra: revise las pólizas.');
      descargarArchivoXml(
        nombreArchivoBalanza(entidadRfc, anio, String(mes).padStart(2, '0')),
        resultado.xml,
        'Balanza XML'
      );
      if (!resultado.cuadra) {
        setError(
          resultado.advertencias.join(' · ') ||
            'La balanza no cuadra; revisa las pólizas antes de presentarla.'
        );
      }
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const descargarPolizas = () => {
    if (!entidadRfc) return;
    try {
      setError(null);
      const [anio, mes] = periodo.split('-').map(Number);
      const resultado = generarPolizasXml({
        rfc: entidadRfc,
        anio,
        mes: String(mes).padStart(2, '0'),
        tipoSolicitud: 'AF',
        polizas: polizasAnexo,
      });
      if (!resultado.cuadran) {
        setError(
          resultado.advertencias.join(' · ') ||
            'Hay pólizas descuadradas: no se descarga el archivo para presentación.'
        );
        return;
      }
      const validacion = validarXmlPlz(resultado.xml);
      if (!validacion.valido) {
        setError(
          `El XML generado no cumple con la estructura del Anexo 24: ${validacion.errores.join(' · ')}`
        );
        return;
      }
      descargarArchivoXml(
        nombreArchivoPolizas(entidadRfc, anio, String(mes).padStart(2, '0')),
        resultado.xml,
        'Pólizas XML'
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <header>
        <h1 className="font-headline-md font-bold">Declaraciones SAT</h1>
        <p className="font-body-sm text-on-surface-variant mt-1">
          La DIOT se arma con los CFDI recibidos del período. Este archivo es de carga masiva: se
          sube a la plataforma de DIOT del SAT; KONTIA no envía declaraciones.
        </p>
      </header>

      {error && (
        <p className="mt-3 rounded-xl border border-error-container bg-error-container/40 p-space-sm font-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {aviso && (
        <p className="mt-3 rounded-xl border border-emerald-700 bg-emerald-500/10 p-space-sm font-body-sm">
          {aviso}
        </p>
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <div className="grid gap-3 md:grid-cols-4">
          <label className="font-label-xs">
            Período
            <input
              type="month"
              value={periodo}
              onChange={(e) => setPeriodo(e.target.value)}
              className={INPUT}
            />
          </label>
          <label className="font-label-xs">
            Tipo de operación
            <select
              value={tipoOperacion}
              onChange={(e) => setTipoOperacion(e.target.value)}
              className={INPUT}
            >
              {Object.entries(ETIQUETA_OPERACION).map(([valor, etiqueta]) => (
                <option key={valor} value={valor}>
                  {etiqueta}
                </option>
              ))}
            </select>
          </label>
          <div className="font-label-xs">
            RFC declarante
            <p className="mt-1 font-mono font-body-sm">{entidadRfc ?? '—'}</p>
          </div>
          <div className="font-label-xs">
            CFDI recibidos en el período
            <p className="mt-1 font-body-sm tabular-nums">{cfdis.length}</p>
          </div>
        </div>
        <p className="mt-2 font-label-xs text-on-surface-variant">
          El tipo de operación se captura por proveedor (default «Otros 85»); cambiarlo en la tabla
          lo guarda en el proveedor. La DIOT reporta IVA retenido (campo 48); el ISR retenido NO se
          incluye: va en la declaración de retenciones de ISR.
        </p>
      </section>

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          { etiqueta: 'Proveedores', valor: String(resumen.proveedores) },
          { etiqueta: 'Base 16 %', valor: dinero(resumen.base16) },
          { etiqueta: 'IVA acreditable 16 %', valor: dinero(resumen.iva16) },
          { etiqueta: 'IVA retenido (48)', valor: dinero(resumen.retIva) },
          { etiqueta: 'Base 0 %', valor: dinero(resumen.base0) },
        ].map((c) => (
          <div key={c.etiqueta} className="rounded-xl border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
          </div>
        ))}
      </div>

      {resumen.retIsr > 0 && (
        <p className="mt-2 font-label-xs text-amber-800">
          ISR retenido detectado {dinero(resumen.retIsr)}: no forma parte de la DIOT; se reporta en
          la declaración de retenciones de ISR.
        </p>
      )}

      {advertencias.length > 0 && (
        <section className="mt-4 rounded-xl border border-amber-700 bg-amber-500/5 p-space-sm">
          <p className="font-label-xs uppercase tracking-wider text-amber-800">
            Requiere tu revisión antes de presentar ({advertencias.length})
          </p>
          <ul className="mt-1 list-disc pl-5 font-label-xs text-on-surface-variant">
            {advertencias.slice(0, 8).map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
          {advertencias.length > 8 && (
            <p className="mt-1 font-label-xs text-on-surface-variant">
              … y {advertencias.length - 8} advertencia(s) más.
            </p>
          )}
        </section>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-surface-container-high px-3 py-2">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            DIOT por proveedor
          </p>
          <div className="flex items-center gap-2">
            <Badge variant={validacion.valido ? 'success' : 'danger'} size="sm">
              {validacion.valido ? 'estructura válida' : `${validacion.errores.length} error(es)`}
            </Badge>
            <Button size="sm" onClick={descargar} disabled={filas.length === 0}>
              Descargar TXT para SAT
            </Button>
          </div>
        </div>
        {cargando ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        ) : filas.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            No hay CFDI recibidos vigentes en {periodo}. La DIOT se arma sólo con lo que existe:
            no se generan filas vacías.
          </p>
        ) : (
          <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[14%]">RFC</TableHead>
                <TableHead className="w-[28%]">Proveedor</TableHead>
                <TableHead className="w-[12%] hidden md:table-cell">Operación</TableHead>
                <TableHead className="w-[13%] text-right">Base 16 %</TableHead>
                <TableHead className="w-[13%] text-right">IVA acreditable</TableHead>
                <TableHead className="w-[10%] text-right">Ret. IVA</TableHead>
                <TableHead className="w-[10%] text-right hidden lg:table-cell">Base 0 %</TableHead>
                <TableHead className="w-[10%]">Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filas.filter((f) => !f.esExtranjero).map((f) => (
                <TableRow key={f.rfc}>
                  <TableCell className="font-mono text-[11px]">{f.rfc}</TableCell>
                  <TableCell className="truncate" title={f.nombre}>
                    {f.nombre}
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <select
                      value={f.tipoOperacion}
                      onChange={(e) => void cambiarTipoOperacionProveedor(f.rfc, e.target.value)}
                      className="max-w-[130px] rounded-lg border border-outline-variant bg-surface-container-lowest px-1.5 py-1 font-label-xs text-on-surface"
                      title="Tipo de operación DIOT del proveedor"
                    >
                      {(OPERACIONES_POR_TERCERO[f.tipoTercero] ?? []).map((clave) => (
                        <option key={clave} value={clave}>
                          {clave} — {ETIQUETA_OPERACION[clave] ?? clave}
                        </option>
                      ))}
                    </select>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(f.base16)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {dinero(f.iva16Acreditable)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(f.retIvaRetenido)}</TableCell>
                  <TableCell className="text-right tabular-nums hidden lg:table-cell">
                    {dinero(f.base0)}
                  </TableCell>
                  <TableCell>
                    {f.advertencias.length === 0 ? (
                      <Badge variant="success" size="sm">
                        Incluido
                      </Badge>
                    ) : (
                      <Badge variant="warning" size="sm" title={f.advertencias.join(' · ')}>
                        Revisar
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        )}
      </section>

      {analisisRetenciones && (
        <section className="mt-6 rounded-xl border border-outline-variant p-space-md">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-sm font-semibold uppercase tracking-wider">
                Retenciones y consistencia DIOT
              </p>
              <p className="mt-1 font-body-sm text-on-surface-variant">
                Compara el IVA del campo 48 y el ISR retenido contra las reglas aprobadas, concepto
                por concepto. En PPD la retención nace en cada pago (REP), no en la factura. La DIOT
                sólo lleva IVA retenido; el ISR se controla en su obligación.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                variant={
                  consistenciaRetenciones?.estado === 'consistente'
                    ? 'success'
                    : consistenciaRetenciones?.estado === 'error'
                      ? 'danger'
                      : consistenciaRetenciones
                        ? 'warning'
                        : 'neutral'
                }
                size="sm"
              >
                {consistenciaRetenciones?.estado === 'consistente'
                  ? 'Consistencia correcta'
                  : consistenciaRetenciones?.estado === 'error'
                    ? 'Requiere corrección'
                    : 'Requiere revisión'}
              </Badge>
              <Link
                to={`/obligaciones?periodo=${periodo}`}
                className="font-label-xs underline text-on-surface-variant"
              >
                Revisar obligaciones
              </Link>
            </div>
          </div>

          {avisoRetenciones && (
            <p className="mt-2 rounded-lg border border-amber-700 bg-amber-500/5 p-2 font-label-xs text-amber-800">
              {avisoRetenciones}
            </p>
          )}

          <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[
              {
                etiqueta: 'IVA retenido esperado',
                valor: dineroCentavos(analisisRetenciones.resumen.esperadoIvaCentavos),
              },
              {
                etiqueta: 'IVA retenido declarado',
                valor: dineroCentavos(analisisRetenciones.resumen.declaradoIvaCentavos),
              },
              {
                etiqueta: 'ISR retenido esperado',
                valor: dineroCentavos(analisisRetenciones.resumen.esperadoIsrCentavos),
              },
              {
                etiqueta: 'ISR retenido declarado',
                valor: dineroCentavos(analisisRetenciones.resumen.declaradoIsrCentavos),
              },
            ].map((c) => (
              <div key={c.etiqueta} className="rounded-lg border border-outline-variant p-space-sm">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  {c.etiqueta}
                </p>
                <p className="mt-0.5 font-body-sm font-semibold tabular-nums">{c.valor}</p>
              </div>
            ))}
          </div>

          {consistenciaRetenciones && (
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              {consistenciaRetenciones.checks.map((c) => (
                <div
                  key={c.codigo}
                  className="rounded-lg border border-outline-variant p-space-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="font-body-sm font-semibold">{c.titulo}</p>
                    <Badge variant={VARIANTE_CHECK[c.estado]} size="sm">
                      {ETIQUETA_CHECK[c.estado]}
                    </Badge>
                  </div>
                  <p className="mt-1 font-label-xs text-on-surface-variant">{c.detalle}</p>
                  {typeof c.diferenciaCentavos === 'number' &&
                    c.diferenciaCentavos !== 0 && (
                      <p className="mt-1 font-label-xs tabular-nums text-on-surface-variant">
                        Diferencia: {dineroCentavos(c.diferenciaCentavos)}
                      </p>
                    )}
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 grid gap-3 lg:grid-cols-[1.3fr_1fr]">
            <div className="rounded-lg border border-outline-variant p-space-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Detalle por CFDI
                </p>
                <Badge variant="neutral" size="sm">
                  {analisisRetenciones.resumen.documentosConServicios} con servicios ·{' '}
                  {analisisRetenciones.resumen.faltantes} con faltante ·{' '}
                  {analisisRetenciones.resumen.pagosPpdAnalizados} pago(s) PPD
                </Badge>
              </div>
              <ul className="mt-2 max-h-80 space-y-2 overflow-y-auto pr-1">
                {analisisRetenciones.documentos
                  .filter(
                    (d) =>
                      d.incluido &&
                      (d.baseServiciosCentavos > 0 ||
                        d.esperadoIsrCentavos > 0 ||
                        d.esperadoIvaCentavos > 0 ||
                        d.retIsrCentavos > 0 ||
                        d.retIvaCentavos > 0)
                  )
                  .map((d) => (
                    <li key={d.uuid} className="rounded-lg border border-outline-variant/70 p-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-body-sm font-semibold" title={d.emisorNombre}>
                            {d.emisorNombre}
                          </p>
                          <p className="font-mono font-label-xs text-on-surface-variant">
                            {d.emisorRfc} · {d.uuid.slice(0, 8)}…
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={VARIANTE_RETENCION[d.estadoIva]} size="sm">
                            IVA {ETIQUETA_RETENCION[d.estadoIva]}
                          </Badge>
                          <Badge variant={VARIANTE_RETENCION[d.estadoIsr]} size="sm">
                            ISR {ETIQUETA_RETENCION[d.estadoIsr]}
                          </Badge>
                        </div>
                      </div>
                      <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-label-xs tabular-nums text-on-surface-variant">
                        <span>Base servicio: {dineroCentavos(d.baseServiciosCentavos)}</span>
                        <span>IVA esperado: {dineroCentavos(d.esperadoIvaCentavos)}</span>
                        <span>IVA retenido: {dineroCentavos(d.retIvaCentavos)}</span>
                        <span>ISR esperado: {dineroCentavos(d.esperadoIsrCentavos)}</span>
                        <span>ISR retenido: {dineroCentavos(d.retIsrCentavos)}</span>
                        <span>
                          Reglas: {d.reglas.length > 0 ? d.reglas.join(', ') : 'sin regla aprobada'}
                        </span>
                      </div>
                      {d.advertencias.length > 0 && (
                        <p className="mt-1 font-label-xs text-amber-800">
                          {d.advertencias[0]}
                          {d.advertencias.length > 1
                            ? ` · +${d.advertencias.length - 1} advertencia(s)`
                            : ''}
                        </p>
                      )}
                    </li>
                  ))}
              </ul>
              {analisisRetenciones.resumen.documentosConServicios === 0 &&
                analisisRetenciones.resumen.pagosPpdAnalizados === 0 && (
                  <p className="mt-2 font-label-xs text-on-surface-variant">
                    No se detectaron servicios de personas físicas sujetos a retención en el período.
                  </p>
                )}
            </div>

            <div className="rounded-lg border border-outline-variant p-space-sm">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                Lectura fiscal
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-4 font-label-xs text-on-surface-variant">
                <li>
                  Campo 48 = IVA retenido por el contribuyente. Se alimenta del IVA retenido en
                  CFDI PUE y en los pagos PPD del período.
                </li>
                <li>
                  PPD: la base se reporta con el CFDI de ingreso; la retención se reporta con el
                  REP. Nunca se suman las dos bases.
                </li>
                <li>
                  ISR retenido: no se escribe en la DIOT. Debe coincidir con la obligación{' '}
                  <code>retenciones_isr</code>.
                </li>
                <li>
                  Si el motor marca «faltante», el CFDI no trae la retención que exige la regla; no
                  la inventes en la DIOT: corrige el CFDI o regulariza.
                </li>
                <li>
                  Reglas en borrador o conceptos sin clasificar se muestran como observados y no se
                  suman al importe exigible.
                </li>
              </ul>
              {analisisRetenciones.resumen.requierenRevision > 0 ||
              analisisRetenciones.resumen.pagosPpdRequierenRevision > 0 ? (
                <p className="mt-2 rounded-lg border border-amber-700 bg-amber-500/5 p-2 font-label-xs text-amber-800">
                  {analisisRetenciones.resumen.requierenRevision} CFDI y{' '}
                  {analisisRetenciones.resumen.pagosPpdRequierenRevision} pago(s) PPD requieren
                  clasificación, regla aprobada o reimportar el REP. Ve a Clasificación fiscal antes
                  de presentar.
                </p>
              ) : null}
              <Link
                to="/clasificacion"
                className="mt-2 inline-block font-label-xs underline text-on-surface-variant"
              >
                Abrir clasificación fiscal
              </Link>
            </div>
          </div>

          <div className="mt-3 rounded-lg border border-outline-variant p-space-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                Pagos PPD del período — retención al pago
              </p>
              <Badge variant="neutral" size="sm">
                {analisisRetenciones.resumen.pagosPpdAnalizados} pago(s) ·{' '}
                {analisisRetenciones.resumen.pagosPpdFaltantes} con faltante
              </Badge>
            </div>
            {analisisRetenciones.pagosPpd.length === 0 ? (
              <p className="mt-2 font-label-xs text-on-surface-variant">
                Sin complementos de pago PPD vigentes en el período. Las facturas PPD sin pago no
                exigen retención todavía.
              </p>
            ) : (
              <ul className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-1">
                {analisisRetenciones.pagosPpd.map((p) => (
                  <li key={p.id} className="rounded-lg border border-outline-variant/70 p-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-body-sm font-semibold" title={p.emisorNombre}>
                          {p.emisorNombre}
                        </p>
                        <p className="font-mono font-label-xs text-on-surface-variant">
                          {p.emisorRfc} · REP {p.uuid.slice(0, 8)}… · parcialidad{' '}
                          {p.numeroParcialidad || '—'} · {p.fechaPago.slice(0, 10)}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant={VARIANTE_RETENCION[p.estadoIva]} size="sm">
                          IVA {ETIQUETA_RETENCION[p.estadoIva]}
                        </Badge>
                        <Badge variant={VARIANTE_RETENCION[p.estadoIsr]} size="sm">
                          ISR {ETIQUETA_RETENCION[p.estadoIsr]}
                        </Badge>
                      </div>
                    </div>
                    <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 font-label-xs tabular-nums text-on-surface-variant">
                      <span>Base servicio del pago: {dineroCentavos(p.baseServiciosCentavos)}</span>
                      <span>IVA esperado: {dineroCentavos(p.esperadoIvaCentavos)}</span>
                      <span>IVA retenido: {dineroCentavos(p.retIvaCentavos)}</span>
                      <span>ISR esperado: {dineroCentavos(p.esperadoIsrCentavos)}</span>
                      <span>ISR retenido: {dineroCentavos(p.retIsrCentavos)}</span>
                      <span>
                        Origen: {p.origenRetencion === 'rep' ? 'REP' : p.origenRetencion === 'factura' ? 'CFDI (respaldo)' : 'sin desglose'}
                      </span>
                    </div>
                    {p.advertencias.length > 0 && (
                      <p className="mt-1 font-label-xs text-amber-800">
                        {p.advertencias[0]}
                        {p.advertencias.length > 1
                          ? ` · +${p.advertencias.length - 1} advertencia(s)`
                          : ''}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm font-semibold uppercase tracking-wider">
          Contabilidad electrónica (Anexo 24)
        </p>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Descargas individuales de borrador, sin validación XSD ni snapshot consistente en esta pantalla.
          Para generar XML y ZIP validados con evidencia persistida, abra el centro de contabilidad electrónica.
        </p>
        <Link to="/contabilidad/electronica" className="mt-2 inline-block underline">Abrir centro de contabilidad electrónica</Link>
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <div className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Catálogo de cuentas
            </p>
            <p className="font-body-sm tabular-nums mt-1">
              {cuentasAnexo.length} cuenta(s) activa(s) · RFC {entidadRfc ?? '—'}
            </p>
            <Button
              size="sm"
              className="mt-2"
              disabled={cuentasAnexo.length === 0 || !entidadRfc}
              onClick={descargarCatalogo}
            >
              Descargar catálogo XML
            </Button>
          </div>
          <div className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Balanza de comprobación
            </p>
            <p className="font-body-sm tabular-nums mt-1">
              {balanzaAnexo.length} cuenta(s) con movimientos en {periodo}
            </p>
            {avisoAnexo && <p className="font-label-xs text-amber-800 mt-1">{avisoAnexo}</p>}
            <Button
              size="sm"
              className="mt-2"
              disabled={balanzaAnexo.length === 0 || !entidadRfc}
              onClick={descargarBalanza}
            >
              Descargar balanza XML
            </Button>
          </div>
          <div className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Pólizas del período
            </p>
            <p className="font-body-sm tabular-nums mt-1">
              {polizasAnexo.length} póliza(s) contabilizada(s) en {periodo}
            </p>
            {avisoPolizas && <p className="font-label-xs text-amber-800 mt-1">{avisoPolizas}</p>}
            <Button
              size="sm"
              className="mt-2"
              disabled={polizasAnexo.length === 0 || !entidadRfc}
              onClick={descargarPolizas}
            >
              Descargar pólizas XML
            </Button>
          </div>
          <div className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Auxiliar de cuentas
            </p>
            <p className="font-body-sm tabular-nums mt-1">
              Saldos y partidas del período · RFC {entidadRfc ?? '—'}
            </p>
            <p className="mt-1 font-label-xs text-on-surface-variant">
              Bloquea la descarga si hay pólizas descuadradas o cuentas huérfanas.
            </p>
            <Button
              size="sm"
              className="mt-2"
              disabled={!entidadRfc || !entidadId}
              onClick={() => void descargarAuxiliarCuentas()}
            >
              Descargar auxiliar de cuentas XML
            </Button>
          </div>
          <div className="rounded-lg border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              Auxiliar de folios
            </p>
            <p className="font-body-sm tabular-nums mt-1">
              CFDI vinculados por póliza (UUID_CFDI, total, RFC, forma de pago)
            </p>
            <p className="mt-1 font-label-xs text-on-surface-variant">
              Bloquea si un UUID no existe en cfdi_documents.
            </p>
            <Button
              size="sm"
              className="mt-2"
              disabled={!entidadRfc || !entidadId}
              onClick={() => void descargarAuxiliarFolios()}
            >
              Descargar auxiliar de folios XML
            </Button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge variant="success" size="sm">
            Catálogo XML
          </Badge>
          <Badge variant="success" size="sm">
            Balanza XML
          </Badge>
          <Badge variant="success" size="sm">
            Pólizas XML
          </Badge>
          <Badge variant="success" size="sm">
            Auxiliar de cuentas XML
          </Badge>
          <Badge variant="success" size="sm">
            Auxiliar de folios XML
          </Badge>
          <Badge variant="warning" size="sm">
            Firma con FIEL (pendiente)
          </Badge>
        </div>
      </section>

      {orgId && entidadId && entidadRfc && (
        <ComparacionCruzadaIvaIsrPanel
          organizationId={orgId}
          legalEntityId={entidadId}
          rfcEntidad={entidadRfc}
          empresaNombre={activeOrganization?.name ?? null}
          periodo={periodo}
        />
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-sm">
        <h2 className="font-label-sm font-semibold uppercase tracking-wider">Validar archivo antes de subirlo al SAT</h2>
        <p className="mt-1 font-label-xs text-on-surface-variant">{VERSION_LAYOUT_DIOT}. Sube el TXT generado o editado para revisar estructura, catálogos y campos numéricos.</p>
        <input className="mt-2 block w-full font-label-xs" type="file" accept=".txt,text/plain" onChange={(e) => void validarArchivo(e.target.files?.[0] ?? null)} />
        {validacionTxt && (<div className={validacionTxt.valido ? "mt-2 rounded-lg border border-emerald-300 bg-emerald-50 p-2 font-label-xs text-emerald-900" : "mt-2 rounded-lg border border-red-300 bg-red-50 p-2 font-label-xs text-red-800"}>
          <p className="font-semibold">{validacionTxt.nombre}: {validacionTxt.valido ? "válido para revisión" : "con errores"} · {validacionTxt.registros} registro(s)</p>
          {validacionTxt.errores.length > 0 && <ul className="mt-1 list-disc pl-4">{validacionTxt.errores.slice(0, 10).map((e, i) => <li key={i}>{e}</li>)}</ul>}
        </div>)}
        <details className="mt-3"><summary className="cursor-pointer font-label-xs font-semibold">Ver los 54 campos del layout oficial</summary>
          <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-outline-variant"><table className="w-full text-left font-label-xs">
            <thead className="sticky top-0 bg-surface-container-high"><tr><th className="p-2">#</th><th className="p-2">Campo</th><th className="p-2">Tipo</th><th className="p-2">Obligatoriedad</th></tr></thead>
            <tbody>{LAYOUT_DIOT.map((c) => <tr key={c.numero} className="border-t border-outline-variant/60"><td className="p-2 tabular-nums">{c.numero}</td><td className="p-2">{c.nombre}</td><td className="p-2">{c.tipo}</td><td className="p-2">{c.obligatorio}</td></tr>)}</tbody>
          </table></div>
        </details>
      </section>
      {advertenciasExtranjeras.length > 0 && (<section className="mt-4 rounded-xl border border-amber-700 bg-amber-500/5 p-space-sm"><p className="font-label-xs uppercase tracking-wider text-amber-800">Proveedores extranjeros que requieren captura manual ({advertenciasExtranjeras.length})</p><ul className="mt-1 list-disc pl-5 font-label-xs text-on-surface-variant">{advertenciasExtranjeras.slice(0, 8).map((a, i) => <li key={i}>{a}</li>)}</ul></section>)}
      <p className="mt-3 font-label-xs text-on-surface-variant">
        Layout de referencia: {CAMPOS_DIOT} campos por registro. Primeros campos:{' '}
        {NOMBRES_CAMPOS.slice(0, 3).join(' · ')}. El archivo se valida en estructura, pero la
        plataforma del SAT puede rechazarlo por reglas de negocio: revisa antes de presentar.
      </p>
    </div>
  );
}
