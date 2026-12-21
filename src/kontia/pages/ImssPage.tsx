// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — IMSS e INFONAVIT: rastreo y cálculo de cuotas
 * ---------------------------------------------------------------------------
 * Esta pantalla CALCULA cuotas y las confronta con las emisiones del IMSS.
 * NO presenta nada al IMSS ni al INFONAVIT y NO timbra CFDI (ADR-001):
 * los importes se pagan y se cargan manualmente en IDSE/SUA/SIPARE.
 *
 * Flujo: registro patronal → trabajadores (con SBC) → cálculo mensual o
 * bimestral en borrador → aprobado (vincula la obligación del período) →
 * propuesta contable en borrador (la aprueba un humano en Contabilidad) →
 * contabilizado → conciliación del pago contra el banco.
 * La emisión EMA/EBA se importa con un mapeo de columnas que el usuario
 * confirma: no hay posiciones fijas porque no existe layout oficial público.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import {
  aprobarCalculoBimestral,
  aprobarCalculoMensual,
  conciliarPagoImss,
  confrontarEmision,
  crearCalculoBimestral,
  crearCalculoMensual,
  crearPropuestaImss,
  crearTrabajador,
  desconciliarPagoImss,
  filasReporteBimestral,
  filasReporteMensual,
  guardarCredito,
  guardarRegistroPatronal,
  importarEmision,
  listarCalculosBimestrales,
  listarCalculosMensuales,
  listarConciliacionesPago,
  listarCuentasImss,
  listarCreditos,
  listarDetalleBimestral,
  listarDetalleMensual,
  listarEmisiones,
  listarRegistrosPatronales,
  listarTrabajadores,
  type CalculoBimestral,
  type CalculoMensual,
  type ConciliacionPagoImss,
  type CreditoInfonavit,
  type CuentaImss,
  type DetalleBimestral,
  type DetalleMensual,
  type DiferenciaConfronta,
  type EmisionImss,
  type MovimientoCandidato,
  type RegistroPatronal,
  type TrabajadorImss,
} from '@/kontia/services/imssService';
import { encabezadosDeEmision, type MapeoColumnas } from '@/kontia/services/imssEmisionParser';
import { descargarCsv } from '@/kontia/services/reportes/exportarReporte';
import { factorIntegracion } from '@/kontia/services/imssCalculo';
import { NominaTabs } from '../components/nomina/NominaTabs';

const dinero = (n: number | null | undefined): string =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const fechaCorta = (iso: string | null): string => {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};

const ETIQUETA_ESTADO: Record<string, string> = {
  borrador: 'Borrador',
  aprobado: 'Aprobado',
  contabilizado: 'Contabilizado',
  importada: 'Importada',
  conciliada: 'Conciliada',
  reconciled: 'Conciliado',
  reversed: 'Revertido',
};

/** Destinos del mapeo de emisión con sus alias de encabezado para adivinar la columna. */
const DESTINOS_MAPEO: Array<{ destino: string; etiqueta: string; alias: string[] }> = [
  { destino: 'nss', etiqueta: 'NSS', alias: ['nss'] },
  { destino: 'nombre', etiqueta: 'Nombre', alias: ['nombre', 'trabajador', 'asegurado'] },
  { destino: 'dias', etiqueta: 'Días cotizados', alias: ['dias', 'días'] },
  { destino: 'salarioDiario', etiqueta: 'Salario diario', alias: ['salario diario', 'salario', 'sdi', 'sbc'] },
  { destino: 'cuotaFija', etiqueta: 'Cuota fija (EMA)', alias: ['cuota fija'] },
  { destino: 'excedentePat', etiqueta: 'Excedente patrón (EMA)', alias: ['excedente pat', 'excedente patronal', 'excedente'] },
  { destino: 'excedenteObr', etiqueta: 'Excedente obrero (EMA)', alias: ['excedente obr', 'excedente obrero'] },
  { destino: 'prestDineroPat', etiqueta: 'Prest. dinero patrón (EMA)', alias: ['prestaciones en dinero pat', 'prest dinero pat'] },
  { destino: 'prestDineroObr', etiqueta: 'Prest. dinero obrero (EMA)', alias: ['prestaciones en dinero obr', 'prest dinero obr'] },
  { destino: 'gastosMedPat', etiqueta: 'Gastos méd. patrón (EMA)', alias: ['gastos medicos pat', 'gastos med pat'] },
  { destino: 'gastosMedObr', etiqueta: 'Gastos méd. obrero (EMA)', alias: ['gastos medicos obr', 'gastos med obr'] },
  { destino: 'rtPat', etiqueta: 'Riesgos de trabajo (EMA)', alias: ['riesgos de trabajo', 'rt'] },
  { destino: 'ivPat', etiqueta: 'Invalidez y vida patrón (EMA)', alias: ['invalidez y vida pat', 'iv pat'] },
  { destino: 'ivObr', etiqueta: 'Invalidez y vida obrero (EMA)', alias: ['invalidez y vida obr', 'iv obr'] },
  { destino: 'guarderiasPat', etiqueta: 'Guarderías (EMA)', alias: ['guarderias', 'guarderías'] },
  { destino: 'retiroPat', etiqueta: 'Retiro (EBA)', alias: ['retiro'] },
  { destino: 'ceavPat', etiqueta: 'CEAV patrón (EBA)', alias: ['ceav pat', 'ceav patronal', 'ceav'] },
  { destino: 'ceavObr', etiqueta: 'CEAV obrero (EBA)', alias: ['ceav obr', 'ceav obrero'] },
  { destino: 'aportacionInfonavit', etiqueta: 'Aportación INFONAVIT (EBA)', alias: ['aportacion', 'aportación', 'aportacion infonavit'] },
  { destino: 'amortizacion', etiqueta: 'Amortización (EBA)', alias: ['amortiza', 'amortizacion', 'amortización'] },
  { destino: 'seguroDanos', etiqueta: 'Seguro de daños (EBA)', alias: ['seguro de danos', 'seguro daños', 'seguro'] },
  { destino: 'totalPatron', etiqueta: 'Total patrón', alias: ['total patron', 'total patrón', 'suma patronal'] },
  { destino: 'totalObrero', etiqueta: 'Total obrero', alias: ['total obrero', 'suma obrera'] },
];

const normalizarEncabezado = (texto: string): string =>
  texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm';
const btnPrimario = 'rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-800 disabled:opacity-50';
const btnSecundario = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:opacity-50';
const thCls = 'border-b border-slate-200 px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500';
const tdCls = 'border-b border-slate-100 px-2 py-1.5 text-sm';

/** Selección de cuentas vacía: se comparte para no duplicar claves en los spreads. */
const CUENTAS_SEL_VACIAS = { gastoImss: '', pasivoImss: '', gastoInfonavit: '', pasivoInfonavit: '' };
type CuentasSel = typeof CUENTAS_SEL_VACIAS;

export function ImssPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;

  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const [registro, setRegistro] = useState<RegistroPatronal | null>(null);
  const [trabajadores, setTrabajadores] = useState<TrabajadorImss[]>([]);
  const [creditos, setCreditos] = useState<CreditoInfonavit[]>([]);
  const [mensuales, setMensuales] = useState<CalculoMensual[]>([]);
  const [bimestrales, setBimestrales] = useState<CalculoBimestral[]>([]);
  const [emisiones, setEmisiones] = useState<EmisionImss[]>([]);
  const [cuentas, setCuentas] = useState<CuentaImss[]>([]);
  const [conciliaciones, setConciliaciones] = useState<ConciliacionPagoImss[]>([]);

  // Formularios
  const [claseRiesgo, setClaseRiesgo] = useState('III');
  const [primaRt, setPrimaRt] = useState('2.5984');
  const [acreditacionStps, setAcreditacionStps] = useState(false);
  const [tNss, setTNss] = useState('');
  const [tNombre, setTNombre] = useState('');
  const [tCurp, setTCurp] = useState('');
  const [tRfc, setTRfc] = useState('');
  const [tSalario, setTSalario] = useState('');
  const [tIngreso, setTIngreso] = useState('');
  const [tVacaciones, setTVacaciones] = useState('12');
  const [tVariables, setTVariables] = useState('0');
  const [tCreditoModalidad, setTCreditoModalidad] = useState('');
  const [tCreditoValor, setTCreditoValor] = useState('');
  const [tSeguroDanos, setTSeguroDanos] = useState('0');
  const [tCreditoInicio, setTCreditoInicio] = useState('');
  const [periodoMensual, setPeriodoMensual] = useState('2026-02');
  const [anioBimestral, setAnioBimestral] = useState('2026');
  const [bimestre, setBimestre] = useState('1');

  // Detalle / propuesta / conciliación por cálculo
  const [detalleMensual, setDetalleMensual] = useState<Record<string, DetalleMensual[]>>({});
  const [detalleBimestral, setDetalleBimestral] = useState<Record<string, DetalleBimestral[]>>({});
  const [cuentasSel, setCuentasSel] = useState<Record<string, CuentasSel>>({});
  const [candidatos, setCandidatos] = useState<Record<string, { vencimiento: string; total: number; lista: MovimientoCandidato[] }>>({});
  const [candidatoSel, setCandidatoSel] = useState<Record<string, string>>({});

  // Importación de emisión
  const [tipoEmision, setTipoEmision] = useState<'EMA' | 'EBA'>('EMA');
  const [periodoEmision, setPeriodoEmision] = useState('2026-02');
  const [bimestreEmision, setBimestreEmision] = useState('1');
  const [delimitador, setDelimitador] = useState(';');
  const [nombreArchivo, setNombreArchivo] = useState('');
  const [textoArchivo, setTextoArchivo] = useState('');
  const [encabezados, setEncabezados] = useState<string[]>([]);
  const [mapeo, setMapeo] = useState<Record<string, string>>({});
  const [importando, setImportando] = useState(false);

  // Confronta
  const [confrontaEmisionId, setConfrontaEmisionId] = useState('');
  const [confrontaTipo, setConfrontaTipo] = useState<'mensual' | 'bimestral'>('mensual');
  const [confrontaCalculoId, setConfrontaCalculoId] = useState('');
  const [diferencias, setDiferencias] = useState<DiferenciaConfronta[]>([]);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const { activa: entidad } = await cargarEmpresasYActiva(orgId);
      setLegalEntityId(entidad);
      if (!entidad) return;
      const [regs, trabs, creds, mens, bim, emis, ctas, concs] = await Promise.all([
        listarRegistrosPatronales(orgId, entidad),
        listarTrabajadores(orgId, entidad),
        listarCreditos(orgId, entidad),
        listarCalculosMensuales(orgId, entidad),
        listarCalculosBimestrales(orgId, entidad),
        listarEmisiones(orgId, entidad),
        listarCuentasImss(orgId, entidad),
        listarConciliacionesPago(orgId, entidad),
      ]);
      setRegistro(regs[0] ?? null);
      setTrabajadores(trabs);
      setCreditos(creds);
      setMensuales(mens);
      setBimestrales(bim);
      setEmisiones(emis);
      setCuentas(ctas);
      setConciliaciones(concs);
      if (regs[0]) {
        setClaseRiesgo(regs[0].claseRiesgo);
        setPrimaRt(String(regs[0].primaRt));
        setAcreditacionStps(regs[0].acreditacionStps);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const conError = <T extends unknown[]>(fn: (...args: T) => Promise<void>) =>
    async (...args: T) => {
      setError(null);
      setAviso(null);
      try {
        await fn(...args);
      } catch (e) {
        setError((e as Error).message);
      }
    };

  const guardarRegistro = conError(async () => {
    if (!orgId || !legalEntityId) return;
    const r = await guardarRegistroPatronal({
      organizationId: orgId,
      legalEntityId,
      claseRiesgo: claseRiesgo as RegistroPatronal['claseRiesgo'],
      primaRt: Number(primaRt),
      acreditacionStps,
    });
    setRegistro(r);
    setAviso(`Registro patronal guardado: clase ${r.claseRiesgo}, prima ${r.primaRt} %.`);
  });

  const altaTrabajador = conError(async () => {
    if (!orgId || !legalEntityId) return;
    const t = await crearTrabajador({
      organizationId: orgId,
      legalEntityId,
      nss: tNss,
      curp: tCurp || null,
      rfc: tRfc || null,
      nombre: tNombre,
      salarioDiario: Number(tSalario),
      fechaIngreso: tIngreso,
      diasVacaciones: Number(tVacaciones),
      promedioVariablesDiario: Number(tVariables) || 0,
    });
    if (tCreditoModalidad) {
      await guardarCredito({
        organizationId: orgId,
        legalEntityId,
        trabajadorId: t.id,
        modalidad: tCreditoModalidad as 'porcentaje' | 'cuota_fija' | 'factor_vsm',
        valor: Number(tCreditoValor),
        seguroDanos: Number(tSeguroDanos) || 0,
        fechaInicio: tCreditoInicio || tIngreso,
      });
    }
    setAviso(`Trabajador dado de alta: SBC $${t.sbc.toFixed(2)}${t.sbcTopeAplicado ? ' (tope 25 UMA aplicado)' : ''}.`);
    setTNss('');
    setTNombre('');
    setTCurp('');
    setTRfc('');
    setTSalario('');
    setTIngreso('');
    setTCreditoModalidad('');
    setTCreditoValor('');
    await cargar();
  });

  const crearMensual = conError(async () => {
    if (!orgId || !legalEntityId) return;
    const c = await crearCalculoMensual({ organizationId: orgId, legalEntityId, periodo: `${periodoMensual}-01` });
    setAviso(`Cálculo mensual ${periodoMensual} creado en borrador: total ${dinero(c.total)}.`);
    await cargar();
  });

  const crearBimestral = conError(async () => {
    if (!orgId || !legalEntityId) return;
    const c = await crearCalculoBimestral({ organizationId: orgId, legalEntityId, anio: Number(anioBimestral), bimestre: Number(bimestre) });
    setAviso(`Cálculo bimestral ${bimestre} de ${anioBimestral} creado en borrador: total ${dinero(c.total)}.`);
    await cargar();
  });

  const verDetalleMensual = conError(async (id: string) => {
    const d = await listarDetalleMensual(id);
    setDetalleMensual((prev) => ({ ...prev, [id]: d }));
  });

  const verDetalleBimestral = conError(async (id: string) => {
    const d = await listarDetalleBimestral(id);
    setDetalleBimestral((prev) => ({ ...prev, [id]: d }));
  });

  const exportarMensual = conError(async (c: CalculoMensual) => {
    const d = detalleMensual[c.id] ?? (await listarDetalleMensual(c.id));
    descargarCsv(filasReporteMensual(c, d), `imss-mensual-${c.periodo.slice(0, 7)}.csv`);
  });

  const exportarBimestral = conError(async (c: CalculoBimestral) => {
    const d = detalleBimestral[c.id] ?? (await listarDetalleBimestral(c.id));
    descargarCsv(filasReporteBimestral(c, d), `imss-bimestral-${c.anio}-b${c.bimestre}.csv`);
  });

  const crearPropuesta = (tipo: 'mensual' | 'bimestral', calculoId: string) =>
    conError(async () => {
      if (!orgId) return;
      const sel = cuentasSel[calculoId] ?? CUENTAS_SEL_VACIAS;
      if (!sel.gastoImss || !sel.pasivoImss) throw new Error('Selecciona las cuentas de gasto y pasivo IMSS.');
      const proposalId = await crearPropuestaImss({
        organizationId: orgId,
        calculoTipo: tipo,
        calculoId,
        cuentas: { gastoImss: sel.gastoImss, pasivoImss: sel.pasivoImss, gastoInfonavit: sel.gastoInfonavit || null, pasivoInfonavit: sel.pasivoInfonavit || null },
      });
      setAviso(`Propuesta contable creada en borrador (${proposalId.slice(0, 8)}…). La aprueba un humano en Contabilidad; nada se contabiliza solo.`);
      await cargar();
    })();

  const buscarMovimientos = (tipo: 'mensual' | 'bimestral', calculoId: string) =>
    conError(async () => {
      if (!orgId || !legalEntityId) return;
      const r = await conciliarPagoImss({ organizationId: orgId, legalEntityId, calculoTipo: tipo, calculoId });
      // Ojo: con discriminante booleano, `if (r.conciliado) return;` NO estrecha
      // la rama else en TypeScript; por eso se compara explícitamente con false.
      if (r.conciliado === false) {
        const { vencimiento, total, candidatos: lista, sugerido } = r;
        setCandidatos((prev) => ({ ...prev, [calculoId]: { vencimiento, total, lista } }));
        if (sugerido) setCandidatoSel((prev) => ({ ...prev, [calculoId]: sugerido.id }));
        if (!lista.length) setAviso('Sin movimientos de cargo en el banco ±5 días del vencimiento.');
      }
    })();

  const conciliar = (tipo: 'mensual' | 'bimestral', calculoId: string) =>
    conError(async () => {
      if (!orgId || !legalEntityId) return;
      const bancoId = candidatoSel[calculoId];
      if (!bancoId) throw new Error('Selecciona un movimiento bancario.');
      const r = await conciliarPagoImss({ organizationId: orgId, legalEntityId, calculoTipo: tipo, calculoId, bankTransactionId: bancoId });
      if (r.conciliado) {
        setAviso('Pago conciliado contra el banco (importe exacto).');
        await cargar();
      }
    })();

  const leerArchivoEmision = async (file: File) => {
    setError(null);
    setAviso(null);
    const texto = await file.text();
    setNombreArchivo(file.name);
    setTextoArchivo(texto);
    const heads = encabezadosDeEmision(texto, delimitador);
    setEncabezados(heads);
    const mapeoInicial: Record<string, string> = {};
    for (const d of DESTINOS_MAPEO) {
      const hallado = heads.find((h) => d.alias.includes(normalizarEncabezado(h)));
      if (hallado) mapeoInicial[d.destino] = hallado;
    }
    mapeoInicial.nss = mapeoInicial.nss ?? '';
    setMapeo(mapeoInicial);
  };

  const importar = conError(async () => {
    if (!orgId || !legalEntityId) return;
    if (!textoArchivo) throw new Error('Selecciona primero el archivo EMA/EBA.');
    const mapeoFinal: MapeoColumnas = {};
    for (const [destino, valor] of Object.entries(mapeo)) {
      if (!valor.trim()) continue;
      mapeoFinal[destino] = /^\d+$/.test(valor.trim()) ? Number(valor.trim()) : valor.trim();
    }
    setImportando(true);
    try {
      const e = await importarEmision({
        organizationId: orgId,
        legalEntityId,
        tipo: tipoEmision,
        periodo: `${periodoEmision}-01`,
        bimestre: tipoEmision === 'EBA' ? Number(bimestreEmision) : null,
        nombreArchivo,
        textoArchivo,
        delimitador,
        mapeoColumnas: mapeoFinal,
      });
      setAviso(`Emisión ${e.tipo} importada (${e.archivoNombre}). Revisa el mapeo antes de confrontar.`);
      setTextoArchivo('');
      setNombreArchivo('');
      await cargar();
    } finally {
      setImportando(false);
    }
  });

  const confrontar = conError(async () => {
    if (!confrontaEmisionId || !confrontaCalculoId) throw new Error('Selecciona la emisión y el cálculo a confrontar.');
    const filas = await confrontarEmision({ emisionId: confrontaEmisionId, calculoTipo: confrontaTipo, calculoId: confrontaCalculoId });
    setDiferencias(filas);
    const conDiferencia = filas.filter((f) => f.estado === 'diferencia').length;
    setAviso(`Confronta lista: ${filas.length} conceptos comparados, ${conDiferencia} con diferencia.`);
    await cargar();
  });

  const fiPreview = tVacaciones !== '' ? factorIntegracion(Number(tVacaciones) || 0) : null;

  if (cargando) return <div className="p-6 text-sm text-slate-500">Cargando módulo IMSS…</div>;

  return (
    <div className="space-y-6 p-4 md:p-6">
      <header>
        <h1 className="text-2xl font-bold text-slate-900">IMSS e INFONAVIT</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Rastreo y cálculo de cuotas obrero-patronales y RCV/INFONAVIT. KONTIA no presenta nada al IMSS ni al
          INFONAVIT y no timbra CFDI: los importes se pagan y se cargan manualmente en IDSE, SUA o SIPARE. Toda
          propuesta contable nace en borrador y requiere aprobación humana.
        </p>
        <div className="mt-4">
          <NominaTabs />
        </div>
        {error && <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        {aviso && <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{aviso}</p>}
        {!legalEntityId && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
            Esta organización aún no tiene una entidad legal; crea una antes de usar el módulo IMSS.
          </p>
        )}
      </header>

      {/* Registro patronal */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Registro patronal</h2>
        <p className="text-sm text-slate-500">Clase de riesgo y prima vigente de la empresa (art. 72 LSS). La correspondencia clase ↔ actividad se configura aparte; aquí se captura la clase declarada.</p>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <label className="text-sm">Clase de riesgo
            <select className={inputCls} value={claseRiesgo} onChange={(e) => setClaseRiesgo(e.target.value)}>
              {['I', 'II', 'III', 'IV', 'V'].map((c) => <option key={c} value={c}>Clase {c}</option>)}
            </select>
          </label>
          <label className="text-sm">Prima de riesgo (%)
            <input className={inputCls} value={primaRt} onChange={(e) => setPrimaRt(e.target.value)} inputMode="decimal" />
          </label>
          <label className="flex items-end gap-2 text-sm">
            <input type="checkbox" checked={acreditacionStps} onChange={(e) => setAcreditacionStps(e.target.checked)} />
            Acreditación STPS (factor 2.2)
          </label>
          <div className="flex items-end">
            <button className={btnPrimario} onClick={() => void guardarRegistro()} disabled={!legalEntityId}>Guardar registro patronal</button>
          </div>
        </div>
        {registro && (
          <p className="mt-2 text-sm text-slate-600">
            Vigente: clase {registro.claseRiesgo}, prima {registro.primaRt} %, factor {registro.factorPrima}
            {registro.acreditacionStps ? ' (con acreditación STPS)' : ''}.
            Primas medias: I 0.54355 % · II 1.13065 % · III 2.59840 % · IV 4.65325 % · V 7.58875 %.
          </p>
        )}
      </section>

      {/* Trabajadores */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Trabajadores</h2>
        <p className="text-sm text-slate-500">El SBC se calcula al dar de alta (salario × factor de integración + variables, tope 25 UMA, piso SM) y queda guardado para auditarlo.</p>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <label className="text-sm">NSS (11 dígitos)<input className={inputCls} value={tNss} onChange={(e) => setTNss(e.target.value)} inputMode="numeric" /></label>
          <label className="text-sm">Nombre<input className={inputCls} value={tNombre} onChange={(e) => setTNombre(e.target.value)} /></label>
          <label className="text-sm">CURP<input className={inputCls} value={tCurp} onChange={(e) => setTCurp(e.target.value)} /></label>
          <label className="text-sm">RFC<input className={inputCls} value={tRfc} onChange={(e) => setTRfc(e.target.value)} /></label>
          <label className="text-sm">Salario diario ($)<input className={inputCls} value={tSalario} onChange={(e) => setTSalario(e.target.value)} inputMode="decimal" /></label>
          <label className="text-sm">Fecha de ingreso<input type="date" className={inputCls} value={tIngreso} onChange={(e) => setTIngreso(e.target.value)} /></label>
          <label className="text-sm">Días de vacaciones (año en curso)
            <input className={inputCls} value={tVacaciones} onChange={(e) => setTVacaciones(e.target.value)} inputMode="numeric" />
            {fiPreview !== null && <span className="text-xs text-slate-500">Factor de integración: {fiPreview.toFixed(4)}</span>}
          </label>
          <label className="text-sm">Promedio variables diario ($)<input className={inputCls} value={tVariables} onChange={(e) => setTVariables(e.target.value)} inputMode="decimal" /></label>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <label className="text-sm">Crédito INFONAVIT
            <select className={inputCls} value={tCreditoModalidad} onChange={(e) => setTCreditoModalidad(e.target.value)}>
              <option value="">Sin crédito</option>
              <option value="porcentaje">Porcentaje del SBC</option>
              <option value="cuota_fija">Cuota fija mensual ($)</option>
              <option value="factor_vsm">Factor VSM</option>
            </select>
          </label>
          {tCreditoModalidad && (
            <>
              <label className="text-sm">Valor ({tCreditoModalidad === 'porcentaje' ? 'tanto por uno, p. ej. 0.25' : tCreditoModalidad === 'cuota_fija' ? '$ mensuales' : 'veces UMI'})
                <input className={inputCls} value={tCreditoValor} onChange={(e) => setTCreditoValor(e.target.value)} inputMode="decimal" />
              </label>
              <label className="text-sm">Seguro de daños mensual ($)<input className={inputCls} value={tSeguroDanos} onChange={(e) => setTSeguroDanos(e.target.value)} inputMode="decimal" /></label>
              <label className="text-sm">Inicio del crédito<input type="date" className={inputCls} value={tCreditoInicio} onChange={(e) => setTCreditoInicio(e.target.value)} /></label>
            </>
          )}
          <div className="flex items-end">
            <button className={btnPrimario} onClick={() => void altaTrabajador()} disabled={!legalEntityId}>Dar de alta trabajador</button>
          </div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><th className={thCls}>NSS</th><th className={thCls}>Nombre</th><th className={thCls}>Salario diario</th><th className={thCls}>FI</th><th className={thCls}>SBC</th><th className={thCls}>Ingreso</th><th className={thCls}>Crédito</th><th className={thCls}>Estado</th></tr></thead>
            <tbody>
              {trabajadores.map((t) => {
                const credito = creditos.find((c) => c.trabajadorId === t.id && c.activo);
                return (
                  <tr key={t.id}>
                    <td className={tdCls}>{t.nss}</td>
                    <td className={tdCls}>{t.nombre}</td>
                    <td className={tdCls}>{dinero(t.salarioDiario)}</td>
                    <td className={tdCls}>{t.factorIntegracion.toFixed(4)}</td>
                    <td className={tdCls}>{dinero(t.sbc)}{t.sbcTopeAplicado ? ' (tope)' : ''}</td>
                    <td className={tdCls}>{fechaCorta(t.fechaIngreso)}</td>
                    <td className={tdCls}>{credito ? `${credito.modalidad} · ${credito.valor}` : '—'}</td>
                    <td className={tdCls}>{t.activo ? 'Activo' : 'Inactivo'}</td>
                  </tr>
                );
              })}
              {!trabajadores.length && <tr><td className={tdCls} colSpan={8}>Sin trabajadores registrados.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Vacaciones LFT: año 1: 12 días · 2: 14 · 3: 16 · 4: 18 · 5: 20 · 6–10: 22 · 11–15: 24 · 16–20: 26 · 21–25: 28 · 26+: configurable (no verificado).
        </p>
      </section>

      {/* Cálculos mensuales */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Cálculos mensuales (cuotas IMSS)</h2>
        <p className="text-sm text-slate-500">Vencen el día 17 del mes siguiente. Al aprobar se vincula la obligación «imss» del período.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">Período<input type="month" className={inputCls} value={periodoMensual} onChange={(e) => setPeriodoMensual(e.target.value)} /></label>
          <button className={btnPrimario} onClick={() => void crearMensual()} disabled={!legalEntityId}>Crear cálculo mensual</button>
        </div>
        <div className="mt-4 space-y-3">
          {mensuales.map((c) => (
            <CalculoMensualCard
              key={c.id}
              calculo={c}
              detalle={detalleMensual[c.id]}
              cuentas={cuentas}
              cuentasSel={cuentasSel[c.id] ?? CUENTAS_SEL_VACIAS}
              onCuentasSel={(sel) => setCuentasSel((prev) => ({ ...prev, [c.id]: { ...CUENTAS_SEL_VACIAS, ...prev[c.id], ...sel } }))}
              candidatos={candidatos[c.id]}
              candidatoSel={candidatoSel[c.id] ?? ''}
              onCandidatoSel={(v) => setCandidatoSel((prev) => ({ ...prev, [c.id]: v }))}
              conciliaciones={conciliaciones.filter((r) => r.calculoTipo === 'mensual' && r.calculoId === c.id)}
              onVerDetalle={() => void verDetalleMensual(c.id)}
              onExportar={() => void exportarMensual(c)}
              onAprobar={() => void conError(async () => { await aprobarCalculoMensual(c.id); setAviso('Cálculo mensual aprobado y obligación vinculada.'); await cargar(); })()}
              onCrearPropuesta={() => void crearPropuesta('mensual', c.id)}
              onBuscarMovimientos={() => void buscarMovimientos('mensual', c.id)}
              onConciliar={() => void conciliar('mensual', c.id)}
              onDesconciliar={(id) => void conError(async () => { await desconciliarPagoImss(id); setAviso('Conciliación deshecha; el movimiento vuelve a «matched».'); await cargar(); })()}
            />
          ))}
          {!mensuales.length && <p className="text-sm text-slate-500">Sin cálculos mensuales todavía.</p>}
        </div>
      </section>

      {/* Cálculos bimestrales */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Cálculos bimestrales (RCV e INFONAVIT)</h2>
        <p className="text-sm text-slate-500">Retiro 2 %, CEAV, aportación 5 % y amortización del crédito. Vencen el día 17 del mes siguiente al bimestre (ene/mar/may/jul/sep/nov).</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">Año<input className={inputCls} value={anioBimestral} onChange={(e) => setAnioBimestral(e.target.value)} inputMode="numeric" /></label>
          <label className="text-sm">Bimestre
            <select className={inputCls} value={bimestre} onChange={(e) => setBimestre(e.target.value)}>
              {[1, 2, 3, 4, 5, 6].map((b) => <option key={b} value={b}>{b} ({['ene–feb', 'mar–abr', 'may–jun', 'jul–ago', 'sep–oct', 'nov–dic'][b - 1]})</option>)}
            </select>
          </label>
          <button className={btnPrimario} onClick={() => void crearBimestral()} disabled={!legalEntityId}>Crear cálculo bimestral</button>
        </div>
        <div className="mt-4 space-y-3">
          {bimestrales.map((c) => (
            <CalculoBimestralCard
              key={c.id}
              calculo={c}
              detalle={detalleBimestral[c.id]}
              cuentas={cuentas}
              cuentasSel={cuentasSel[c.id] ?? CUENTAS_SEL_VACIAS}
              onCuentasSel={(sel) => setCuentasSel((prev) => ({ ...prev, [c.id]: { ...CUENTAS_SEL_VACIAS, ...prev[c.id], ...sel } }))}
              candidatos={candidatos[c.id]}
              candidatoSel={candidatoSel[c.id] ?? ''}
              onCandidatoSel={(v) => setCandidatoSel((prev) => ({ ...prev, [c.id]: v }))}
              conciliaciones={conciliaciones.filter((r) => r.calculoTipo === 'bimestral' && r.calculoId === c.id)}
              onVerDetalle={() => void verDetalleBimestral(c.id)}
              onExportar={() => void exportarBimestral(c)}
              onAprobar={() => void conError(async () => { await aprobarCalculoBimestral(c.id); setAviso('Cálculo bimestral aprobado y obligación vinculada.'); await cargar(); })()}
              onCrearPropuesta={() => void crearPropuesta('bimestral', c.id)}
              onBuscarMovimientos={() => void buscarMovimientos('bimestral', c.id)}
              onConciliar={() => void conciliar('bimestral', c.id)}
              onDesconciliar={(id) => void conError(async () => { await desconciliarPagoImss(id); setAviso('Conciliación deshecha; el movimiento vuelve a «matched».'); await cargar(); })()}
            />
          ))}
          {!bimestrales.length && <p className="text-sm text-slate-500">Sin cálculos bimestrales todavía.</p>}
        </div>
      </section>

      {/* Importar EMA/EBA */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Importar EMA / EBA</h2>
        <p className="text-sm text-slate-500">
          La emisión (EMI-1 mensual o EMI-2 bimestral) se descarga de IDSE, Buzón IMSS o SIPARE. No existe layout oficial
          público de los .TXT: confirma el mapeo de columnas antes de importar; el archivo se identifica por su SHA-256
          para no importarlo dos veces. Un trabajador puede tener varios renglones: se suman por NSS.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">Tipo
            <select className={inputCls} value={tipoEmision} onChange={(e) => setTipoEmision(e.target.value as 'EMA' | 'EBA')}>
              <option value="EMA">EMA (mensual)</option>
              <option value="EBA">EBA (bimestral)</option>
            </select>
          </label>
          <label className="text-sm">Período<input type="month" className={inputCls} value={periodoEmision} onChange={(e) => setPeriodoEmision(e.target.value)} /></label>
          {tipoEmision === 'EBA' && (
            <label className="text-sm">Bimestre
              <select className={inputCls} value={bimestreEmision} onChange={(e) => setBimestreEmision(e.target.value)}>
                {[1, 2, 3, 4, 5, 6].map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
          )}
          <label className="text-sm">Delimitador
            <select className={inputCls} value={delimitador} onChange={(e) => setDelimitador(e.target.value)}>
              <option value=";">Punto y coma (;)</option>
              <option value=",">Coma (,)</option>
              <option value={'\t'}>Tabulador</option>
              <option value="|">Pipe (|)</option>
            </select>
          </label>
          <label className="text-sm">Archivo EMA/EBA
            <input type="file" className={inputCls} accept=".txt,.csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void leerArchivoEmision(f); }} />
          </label>
        </div>
        {encabezados.length > 0 && (
          <div className="mt-3">
            <p className="text-sm font-medium text-slate-700">Mapeo de columnas (confírmalo antes de importar; vacío = no se importa esa columna)</p>
            <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-3">
              {DESTINOS_MAPEO.map((d) => (
                <label key={d.destino} className="text-sm">{d.etiqueta}
                  <select className={inputCls} value={mapeo[d.destino] ?? ''} onChange={(e) => setMapeo((prev) => ({ ...prev, [d.destino]: e.target.value }))}>
                    <option value="">— no importar —</option>
                    {encabezados.map((h, i) => <option key={`${i}-${h}`} value={h}>{h}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <button className={`${btnPrimario} mt-3`} onClick={() => void importar()} disabled={importando || !textoArchivo}>Importar emisión</button>
          </div>
        )}
        <div className="mt-4 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><th className={thCls}>Tipo</th><th className={thCls}>Período</th><th className={thCls}>Archivo</th><th className={thCls}>Estado</th><th className={thCls}>Importada</th></tr></thead>
            <tbody>
              {emisiones.map((e) => (
                <tr key={e.id}>
                  <td className={tdCls}>{e.tipo}{e.bimestre ? ` · bimestre ${e.bimestre}` : ''}</td>
                  <td className={tdCls}>{e.periodo.slice(0, 7)}</td>
                  <td className={tdCls}>{e.archivoNombre}</td>
                  <td className={tdCls}>{ETIQUETA_ESTADO[e.estado] ?? e.estado}</td>
                  <td className={tdCls}>{fechaCorta(e.createdAt)}</td>
                </tr>
              ))}
              {!emisiones.length && <tr><td className={tdCls} colSpan={5}>Sin emisiones importadas.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {/* Confronta */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-lg font-semibold text-slate-900">Confronta (cálculo vs emisión)</h2>
        <p className="text-sm text-slate-500">Compara por NSS y por concepto lo calculado contra lo que propone el IMSS en la EMA/EBA.</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">Emisión
            <select className={inputCls} value={confrontaEmisionId} onChange={(e) => setConfrontaEmisionId(e.target.value)}>
              <option value="">Selecciona…</option>
              {emisiones.map((e) => <option key={e.id} value={e.id}>{e.tipo} · {e.periodo.slice(0, 7)} · {e.archivoNombre}</option>)}
            </select>
          </label>
          <label className="text-sm">Tipo de cálculo
            <select className={inputCls} value={confrontaTipo} onChange={(e) => { setConfrontaTipo(e.target.value as 'mensual' | 'bimestral'); setConfrontaCalculoId(''); }}>
              <option value="mensual">Mensual</option>
              <option value="bimestral">Bimestral</option>
            </select>
          </label>
          <label className="text-sm">Cálculo
            <select className={inputCls} value={confrontaCalculoId} onChange={(e) => setConfrontaCalculoId(e.target.value)}>
              <option value="">Selecciona…</option>
              {confrontaTipo === 'mensual'
                ? mensuales.map((c) => <option key={c.id} value={c.id}>{c.periodo.slice(0, 7)} · {dinero(c.total)}</option>)
                : bimestrales.map((c) => <option key={c.id} value={c.id}>B{c.bimestre} {c.anio} · {dinero(c.total)}</option>)}
            </select>
          </label>
          <button className={btnPrimario} onClick={() => void confrontar()}>Confrontar</button>
        </div>
        {diferencias.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full border-collapse">
              <thead><tr><th className={thCls}>NSS</th><th className={thCls}>Concepto</th><th className={thCls}>Calculado</th><th className={thCls}>Emisión</th><th className={thCls}>Diferencia</th><th className={thCls}>Estado</th></tr></thead>
              <tbody>
                {diferencias.map((d) => (
                  <tr key={d.id} className={d.estado === 'diferencia' ? 'bg-amber-50' : ''}>
                    <td className={tdCls}>{d.nss}</td>
                    <td className={tdCls}>{d.concepto}</td>
                    <td className={tdCls}>{dinero(d.montoCalculado)}</td>
                    <td className={tdCls}>{dinero(d.montoEmision)}</td>
                    <td className={tdCls}>{dinero(d.diferencia)}</td>
                    <td className={tdCls}>{d.estado === 'coincide' ? 'Coincide' : 'Diferencia'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

interface BaseCardProps {
  cuentas: CuentaImss[];
  cuentasSel: CuentasSel;
  onCuentasSel: (sel: Partial<{ gastoImss: string; pasivoImss: string; gastoInfonavit: string; pasivoInfonavit: string }>) => void;
  candidatos?: { vencimiento: string; total: number; lista: MovimientoCandidato[] };
  candidatoSel: string;
  onCandidatoSel: (v: string) => void;
  conciliaciones: ConciliacionPagoImss[];
  onVerDetalle: () => void;
  onExportar: () => void;
  onAprobar: () => void;
  onCrearPropuesta: () => void;
  onBuscarMovimientos: () => void;
  onConciliar: () => void;
  onDesconciliar: (id: string) => void;
}

function SelectorCuenta({ etiqueta, cuentas, valor, onChange }: { etiqueta: string; cuentas: CuentaImss[]; valor: string; onChange: (v: string) => void }) {
  return (
    <label className="text-sm">{etiqueta}
      <select className={inputCls} value={valor} onChange={(e) => onChange(e.target.value)}>
        <option value="">Selecciona…</option>
        {cuentas.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name} ({c.type})</option>)}
      </select>
    </label>
  );
}

function BloquePropuestaConciliacion(props: BaseCardProps & { esBimestral: boolean; aprobado: boolean; tienePropuesta: boolean }) {
  return (
    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <SelectorCuenta etiqueta="Gasto IMSS (Debe)" cuentas={props.cuentas} valor={props.cuentasSel.gastoImss} onChange={(v) => props.onCuentasSel({ gastoImss: v })} />
        <SelectorCuenta etiqueta="Pasivo IMSS (Haber)" cuentas={props.cuentas} valor={props.cuentasSel.pasivoImss} onChange={(v) => props.onCuentasSel({ pasivoImss: v })} />
        {props.esBimestral && (
          <>
            <SelectorCuenta etiqueta="Gasto INFONAVIT (Debe)" cuentas={props.cuentas} valor={props.cuentasSel.gastoInfonavit} onChange={(v) => props.onCuentasSel({ gastoInfonavit: v })} />
            <SelectorCuenta etiqueta="Pasivo INFONAVIT (Haber)" cuentas={props.cuentas} valor={props.cuentasSel.pasivoInfonavit} onChange={(v) => props.onCuentasSel({ pasivoInfonavit: v })} />
          </>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={btnSecundario} onClick={props.onCrearPropuesta} disabled={!props.aprobado || props.tienePropuesta}>
          {props.tienePropuesta ? 'Propuesta ya creada (borrador)' : 'Crear propuesta contable (borrador)'}
        </button>
        <button className={btnSecundario} onClick={props.onBuscarMovimientos} disabled={!props.aprobado}>Buscar movimientos de pago</button>
      </div>
      {props.candidatos && (
        <div className="rounded-lg bg-slate-50 p-3 text-sm">
          <p>Vencimiento: {fechaCorta(props.candidatos.vencimiento)} · Total a pagar: {dinero(props.candidatos.total)}</p>
          {props.candidatos.lista.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <label className="text-sm">Movimiento bancario (cargo exacto)
                <select className={inputCls} value={props.candidatoSel} onChange={(e) => props.onCandidatoSel(e.target.value)}>
                  {props.candidatos.lista.map((m) => <option key={m.id} value={m.id}>{m.transactionDate} · {dinero(m.amount)} · {m.description}</option>)}
                </select>
              </label>
              <button className={btnPrimario} onClick={props.onConciliar}>Conciliar pago</button>
            </div>
          ) : (
            <p className="mt-1 text-slate-500">Sin movimientos de cargo en el banco ±5 días del vencimiento.</p>
          )}
        </div>
      )}
      {props.conciliaciones.map((r) => (
        <p key={r.id} className="text-sm text-slate-600">
          Pago {ETIQUETA_ESTADO[r.status] ?? r.status} el {fechaCorta(r.reconciledAt)}
          {r.status === 'reconciled' && (
            <button className="ml-3 underline" onClick={() => props.onDesconciliar(r.id)}>Desconciliar</button>
          )}
        </p>
      ))}
    </div>
  );
}

function CalculoMensualCard(props: BaseCardProps & { calculo: CalculoMensual; detalle?: DetalleMensual[] }) {
  const { calculo: c, detalle, ...resto } = props;
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-slate-900">
          {c.periodo.slice(0, 7)} · Total {dinero(c.total)} (patrón {dinero(c.totalPatron)} / obrero {dinero(c.totalObrero)})
        </p>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{ETIQUETA_ESTADO[c.status] ?? c.status}</span>
      </div>
      <p className="text-sm text-slate-500">
        Cuota fija {dinero(c.cuotaFija)} · Excedente {dinero(c.excedentePat + c.excedenteObr)} · RT {dinero(c.rtPat)} · IV {dinero(c.ivPat + c.ivObr)} · Guarderías {dinero(c.guarderiasPat)}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className={btnSecundario} onClick={props.onVerDetalle}>Ver detalle</button>
        <button className={btnSecundario} onClick={props.onExportar}>Exportar CSV</button>
        {c.status === 'borrador' && <button className={btnPrimario} onClick={props.onAprobar}>Aprobar cálculo</button>}
      </div>
      {detalle && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><th className={thCls}>NSS</th><th className={thCls}>SBC</th><th className={thCls}>Días</th><th className={thCls}>Cuota fija</th><th className={thCls}>RT</th><th className={thCls}>Total patrón</th><th className={thCls}>Total obrero</th></tr></thead>
            <tbody>
              {detalle.map((d) => (
                <tr key={d.trabajadorId}>
                  <td className={tdCls}>{d.nss}</td>
                  <td className={tdCls}>{dinero(d.sbc)}</td>
                  <td className={tdCls}>{d.diasCotizados}</td>
                  <td className={tdCls}>{dinero(d.cuotaFija)}</td>
                  <td className={tdCls}>{dinero(d.rtPat)}</td>
                  <td className={tdCls}>{dinero(d.totalPatron)}</td>
                  <td className={tdCls}>{dinero(d.totalObrero)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <BloquePropuestaConciliacion {...resto} esBimestral={false} aprobado={c.status !== 'borrador'} tienePropuesta={Boolean(c.proposalId)} />
    </div>
  );
}

function CalculoBimestralCard(props: BaseCardProps & { calculo: CalculoBimestral; detalle?: DetalleBimestral[] }) {
  const { calculo: c, detalle, ...resto } = props;
  return (
    <div className="rounded-xl border border-slate-200 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium text-slate-900">
          Bimestre {c.bimestre} de {c.anio} · Total {dinero(c.total)} (patrón {dinero(c.totalPatron)} / obrero {dinero(c.totalObrero)})
        </p>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{ETIQUETA_ESTADO[c.status] ?? c.status}</span>
      </div>
      <p className="text-sm text-slate-500">
        Retiro {dinero(c.retiroPat)} · CEAV {dinero(c.ceavPat + c.ceavObr)} · Aportación {dinero(c.aportacionInfonavit)} · Amortizaciones {dinero(c.amortizaciones)} · Seguro de daños {dinero(c.seguroDanos)}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className={btnSecundario} onClick={props.onVerDetalle}>Ver detalle</button>
        <button className={btnSecundario} onClick={props.onExportar}>Exportar CSV</button>
        {c.status === 'borrador' && <button className={btnPrimario} onClick={props.onAprobar}>Aprobar cálculo</button>}
      </div>
      {detalle && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full border-collapse">
            <thead><tr><th className={thCls}>NSS</th><th className={thCls}>SBC</th><th className={thCls}>Días</th><th className={thCls}>Retiro</th><th className={thCls}>CEAV</th><th className={thCls}>Amortización</th><th className={thCls}>Total patrón</th><th className={thCls}>Total obrero</th></tr></thead>
            <tbody>
              {detalle.map((d) => (
                <tr key={d.trabajadorId}>
                  <td className={tdCls}>{d.nss}</td>
                  <td className={tdCls}>{dinero(d.sbc)}</td>
                  <td className={tdCls}>{d.diasCotizados}</td>
                  <td className={tdCls}>{dinero(d.retiroPat)}</td>
                  <td className={tdCls}>{dinero(d.ceavPat + d.ceavObr)}</td>
                  <td className={tdCls}>{dinero(d.amortizacion)}</td>
                  <td className={tdCls}>{dinero(d.totalPatron)}</td>
                  <td className={tdCls}>{dinero(d.totalObrero)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <BloquePropuestaConciliacion {...resto} esBimestral aprobado={c.status !== 'borrador'} tienePropuesta={Boolean(c.proposalId)} />
    </div>
  );
}
