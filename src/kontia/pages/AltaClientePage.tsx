// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  FileText,
  Info,
  Save,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { getSupabase } from "@/kontia/lib/supabase";
import { evaluarCapacidadPlan } from "@/kontia/lib/subscriptionPolicy";
import { loadSatSetup, type SatSetupStatus } from "@/kontia/services/satOnboarding";
import { escribirEmpresaActiva } from "@/kontia/hooks/useActiveEntity";
import { validarRfc } from "@/kontia/services/anexo24Service";
import { extraerCsfDeArchivo, type CsfExtraida } from "@/kontia/services/csf/csfParser";
import {
  analizarCsfConIaArchivo,
  analizarCsfConIaTexto,
} from "@/kontia/services/csf/csfAiService";
import {
  sincronizarObligacionesDesdeCsf,
  sincronizarRegimenesYActividadesDesdeCsf,
} from "@/kontia/services/csf/csfSyncService";
import { Button } from "@/kontia/components/ui/button";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Panel, PanelBody } from "@/kontia/components/ui/panel";
import { EstadoBadge } from "@/kontia/components/ui/estado-badge";

type Paso = 1 | 2 | 3 | 4;
type Cliente = {
  rfc: string;
  legalName: string;
  commercialName: string;
  regime: string;
  operationsStart: string;
  postalCode: string;
  street: string;
  colony: string;
  municipality: string;
  state: string;
  economicActivity: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  accountingStart: string;
  payroll: boolean;
  inventory: boolean;
  services: string[];
  notes: string;
};
const VACIO: Cliente = {
  rfc: "",
  legalName: "",
  commercialName: "",
  regime: "601",
  operationsStart: "",
  postalCode: "",
  street: "",
  colony: "",
  municipality: "",
  state: "",
  economicActivity: "",
  contactName: "",
  contactEmail: "",
  contactPhone: "",
  accountingStart: "",
  payroll: false,
  inventory: false,
  services: [],
  notes: "",
};
const REGIMENES: Array<[string, string]> = [
  ["601", "General de Ley Personas Morales"],
  ["603", "Personas Morales con Fines no Lucrativos"],
  ["605", "Sueldos y Salarios"],
  ["606", "Arrendamiento"],
  ["608", "Demás ingresos"],
  ["612", "Personas Físicas con Actividades Empresariales"],
  ["620", "Sociedades Cooperativas"],
  ["621", "Incorporación Fiscal"],
  ["626", "RESICO"],
];
const ACTIVIDADES = [
  "Servicios de contabilidad, auditoría y asesoría fiscal",
  "Servicios de enseñanza",
  "Comercio al por mayor",
  "Comercio al por menor",
  "Servicios profesionales, científicos y técnicos",
  "Industria manufacturera",
  "Construcción",
  "Transporte y almacenamiento",
  "Servicios de alojamiento y preparación de alimentos",
];
const SERVICIOS = ["Contabilidad", "Fiscal", "Nómina", "Auditoría", "Consultoría", "Inventarios"];
const PASOS: Array<{ n: Paso; titulo: string; detalle: string }> = [
  { n: 1, titulo: "Identificación fiscal", detalle: "RFC, régimen y domicilio" },
  { n: 2, titulo: "Contacto y operación", detalle: "Nómina, inventarios y corte" },
  { n: 3, titulo: "Accesos y obligaciones", detalle: "SAT, banco y PAC" },
  { n: 4, titulo: "Servicios y confirmar", detalle: "Equipo y alcance" },
];
const INPUT =
  "h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary";

function iniciales(c: Cliente): string {
  const b = (c.legalName || c.rfc || "CL").trim().split(/\s+/).filter(Boolean);
  return (b.length > 1 ? b[0][0] + b[1][0] : b[0].slice(0, 2)).toUpperCase();
}
function obligaciones(c: Cliente): string[] {
  const l = ["ISR", "IVA", "DIOT", "Contabilidad electrónica"];
  if (c.payroll) l.push("Nómina");
  if (c.regime === "626") l.push("RESICO");
  return l;
}

export default function AltaClientePage() {
  const { activeOrganization, activeRole, user } = useAuth();
  const navigate = useNavigate();
  const org = activeOrganization?.id ?? null;
  const puedeCrear = ["owner", "admin"].includes(activeRole ?? "");
  const [cliente, setCliente] = useState<Cliente>(VACIO);
  const [paso, setPaso] = useState<Paso>(1);
  const [guardadoEn, setGuardadoEn] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [creando, setCreando] = useState(false);
  const [creado, setCreado] = useState<{ id: string; rfc: string; nombre: string } | null>(null);
  const [intentado, setIntentado] = useState(false);
  const [existentes, setExistentes] = useState<
    Array<{ id: string; rfc: string; legal_name: string }>
  >([]);
  const [csfCargada, setCsfCargada] = useState<CsfExtraida | null>(null);
  const [leyendoCsf, setLeyendoCsf] = useState(false);
  const [sincronizarCsf, setSincronizarCsf] = useState(true);
  const [mostrarTextoCsf, setMostrarTextoCsf] = useState(false);
  const [textoCsf, setTextoCsf] = useState("");
  const [satSetup, setSatSetup] = useState<SatSetupStatus | null>(null);
  const clave = org ? "kontia:alta-cliente:" + org : "";

  useEffect(() => {
    if (!org) return;
    let vigente = true;
    try {
      const crudo = localStorage.getItem(clave);
      if (crudo) {
        const d = JSON.parse(crudo) as { cliente?: Partial<Cliente>; guardadoEn?: string };
        if (d.cliente) setCliente((p) => ({ ...p, ...d.cliente }));
        if (d.guardadoEn) setGuardadoEn(d.guardadoEn);
      }
    } catch {
      /* borrador inválido */
    }
    void getSupabase()
      .from("legal_entities")
      .select("id,rfc,legal_name")
      .eq("organization_id", org)
      .order("rfc")
      .then(({ data }) => {
        if (vigente)
          setExistentes((data ?? []) as Array<{ id: string; rfc: string; legal_name: string }>);
      });
    void loadSatSetup(org)
      .then((res) => {
        if (vigente) setSatSetup(res);
      })
      .catch(() => {
        /* fallback transparente si la RPC no está disponible */
      });
    return () => {
      vigente = false;
    };
  }, [org, clave]);

  const cambio = useCallback(
    <K extends keyof Cliente>(campo: K, valor: Cliente[K]) =>
      setCliente((p) => ({ ...p, [campo]: valor })),
    [],
  );
  const rfcDuplicado = useMemo(
    () => existentes.find((e) => e.rfc.toUpperCase() === cliente.rfc.trim().toUpperCase()) ?? null,
    [cliente.rfc, existentes],
  );
  const errores = useMemo(() => {
    const e: Record<string, string> = {};
    if (!cliente.rfc.trim()) e.rfc = "Captura el RFC.";
    else if (!validarRfc(cliente.rfc)) e.rfc = "El RFC no tiene un formato válido.";
    else if (rfcDuplicado) e.rfc = "Ya existe una empresa con este RFC en el despacho.";
    if (cliente.legalName.trim().length < 3) e.legalName = "Captura la razón social.";
    if (!cliente.operationsStart) e.operationsStart = "Captura la fecha de inicio de operaciones.";
    if (cliente.postalCode.trim().length !== 5)
      e.postalCode = "El código postal debe tener 5 dígitos.";
    if (!cliente.street.trim()) e.street = "Captura la calle y número.";
    if (!cliente.municipality.trim()) e.municipality = "Captura el municipio.";
    if (!cliente.economicActivity) e.economicActivity = "Selecciona la actividad económica.";
    return e;
  }, [cliente, rfcDuplicado]);
  const puedePaso1 = Object.keys(errores).length === 0;
  const obligacionesSugeridas = useMemo(() => obligaciones(cliente), [cliente]);
  const capacidadPlan = useMemo(() => {
    const win = satSetup?.window;
    if (!win?.configured && !win?.subscription_status) return null;
    return evaluarCapacidadPlan({
      planCode: win?.plan_code,
      rfcLimitOverride: win?.rfc_limit,
      userLimitOverride: win?.user_limit,
      bankLimitOverride: win?.bank_limit,
      subscriptionStatus: win?.subscription_status,
      enabled: win?.configured,
      rfcsUsados: existentes.length,
    });
  }, [satSetup, existentes.length]);

  const guardar = () => {
    if (!org) return;
    const ahora = new Date().toISOString();
    try {
      localStorage.setItem(clave, JSON.stringify({ cliente, guardadoEn: ahora }));
      setGuardadoEn(ahora);
      setAviso("Borrador guardado en este navegador.");
      setError(null);
    } catch {
      setError("No se pudo guardar el borrador.");
    }
  };

  const aplicarCsfAFormulario = (csf: CsfExtraida, origenEtiqueta: string) => {
    setCsfCargada(csf);
    const regCod = csf.regimenes.find((r) => r.codigoSat)?.codigoSat;
    const tieneNomina = csf.obligaciones.some(
      (o) => o.activa && /sueldos y salarios/i.test(o.descripcion),
    );
    setCliente((prev) => ({
      ...prev,
      rfc: csf.rfc || prev.rfc,
      legalName: csf.razonSocial || prev.legalName,
      commercialName: csf.nombreComercial || prev.commercialName,
      regime: regCod && REGIMENES.some(([id]) => id === regCod) ? regCod : prev.regime,
      operationsStart: csf.fechaInicioOperaciones || prev.operationsStart,
      postalCode: csf.domicilio.codigoPostal || prev.postalCode,
      street: csf.domicilio.calleYNumero || prev.street,
      colony: csf.domicilio.colonia || prev.colony,
      municipality: csf.domicilio.municipio || prev.municipality,
      state: csf.domicilio.entidadFederativa || prev.state,
      economicActivity: csf.actividades[0]?.descripcion || prev.economicActivity,
      payroll: tieneNomina || prev.payroll,
    }));
    setAviso(
      `CSF analizada (${origenEtiqueta} · ${csf.rfc || "RFC pendiente"}): ${csf.regimenes.length} régimen(es), ${csf.actividades.length} actividad(es) y ${csf.obligaciones.filter((o) => o.activa).length} obligación(es) activas.`,
    );
  };

  const cargarCsf = async (file: File) => {
    setLeyendoCsf(true);
    setError(null);
    setAviso(null);
    try {
      const csf = await extraerCsfDeArchivo(file);
      aplicarCsfAFormulario(csf, "local");
    } catch (e) {
      setError(`No se pudo leer la CSF: ${(e as Error).message}`);
    } finally {
      setLeyendoCsf(false);
    }
  };

  const cargarCsfConIa = async (file: File) => {
    setLeyendoCsf(true);
    setError(null);
    setAviso(null);
    try {
      const csf = await analizarCsfConIaArchivo(file, {
        targetRoleHint: "empresa",
        organizationId: org,
      });
      aplicarCsfAFormulario(csf, "IA · Gemini");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLeyendoCsf(false);
    }
  };

  const analizarTextoCsf = async () => {
    const contenido = textoCsf.trim();
    if (!contenido) return;
    setLeyendoCsf(true);
    setError(null);
    setAviso(null);
    const pareceXml = /^<\?xml|^<[a-zA-Z0-9_:-]+[\s>]/i.test(contenido);
    try {
      const csf = await analizarCsfConIaTexto({
        xmlText: pareceXml ? contenido : undefined,
        rawText: pareceXml ? undefined : contenido,
        fileName: pareceXml ? "texto-xml.xml" : "texto-ocr.txt",
        targetRoleHint: "empresa",
        organizationId: org,
      });
      aplicarCsfAFormulario(csf, "IA · Gemini");
      setTextoCsf("");
      setMostrarTextoCsf(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLeyendoCsf(false);
    }
  };

  const actividadesOpciones = useMemo(() => {
    const lista = [...ACTIVIDADES];
    if (cliente.economicActivity && !lista.includes(cliente.economicActivity)) {
      lista.unshift(cliente.economicActivity);
    }
    return lista;
  }, [cliente.economicActivity]);

  const crear = async () => {
    if (!org || !puedeCrear || !puedePaso1) return;
    if (capacidadPlan && !capacidadPlan.puedeCrearRfc) {
      setError(capacidadPlan.motivoBloqueoRfc ?? "Se alcanzó el límite de RFC del plan.");
      return;
    }
    setCreando(true);
    setError(null);
    setAviso(null);
    try {
      const sb = getSupabase();
      const rpc = await sb.rpc("create_onboarding_entity", {
        p_org: org,
        p_rfc: cliente.rfc.trim().toUpperCase(),
        p_name: cliente.legalName.trim(),
        p_regime: cliente.regime,
      });
      if (rpc.error) throw new Error(rpc.error.message);
      const id = String(rpc.data ?? "");
      if (!id) throw new Error("El servidor no devolvió el cliente creado.");
      const perfil = await sb.rpc("save_client_profile", {
        p_entity: id,
        p_payload: {
          commercial_name: cliente.commercialName,
          contact_name: cliente.contactName,
          contact_email: cliente.contactEmail,
          contact_phone: cliente.contactPhone,
          postal_code: cliente.postalCode,
          street: cliente.street,
          colony: cliente.colony,
          municipality: cliente.municipality,
          state: cliente.state,
          economic_activity: cliente.economicActivity,
          operations_start: cliente.operationsStart,
          accounting_start: cliente.accountingStart,
          payroll: cliente.payroll,
          inventory: cliente.inventory,
          services: cliente.services,
          notes: cliente.notes,
          status: "active",
        },
      });
      const avisosPost: string[] = [];
      if (perfil.error) avisosPost.push("Ficha extendida: " + perfil.error.message);
      if (csfCargada && sincronizarCsf && user?.id) {
        const regRes = await sincronizarRegimenesYActividadesDesdeCsf({
          organizationId: org,
          legalEntityId: id,
          actorId: user.id,
          csf: csfCargada,
        });
        avisosPost.push(...regRes.advertencias);
        const obRes = await sincronizarObligacionesDesdeCsf({
          organizationId: org,
          legalEntityId: id,
          actorId: user.id,
          csf: csfCargada,
        });
        avisosPost.push(...obRes.advertencias);
      }
      if (avisosPost.length > 0) setAviso("Empresa creada con notas: " + avisosPost.join(" · "));
      escribirEmpresaActiva(org, id);
      localStorage.removeItem(clave);
      setGuardadoEn(null);
      setCreado({ id, rfc: cliente.rfc.trim().toUpperCase(), nombre: cliente.legalName.trim() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCreando(false);
    }
  };

  if (!org)
    return (
      <Page>
        <PageHeader title="Alta de empresa" description="Selecciona una organización." />
      </Page>
    );
  if (creado)
    return (
      <Page>
        <PageHeader
          eyebrow="Empresas y RFC"
          title="Empresa creada"
          description="La ficha fiscal quedó registrada. Accesos y banco se completan después."
        />
        <Panel>
          <PanelBody className="space-y-4">
            <div className="flex items-center gap-3">
              <span className="grid size-11 place-items-center rounded-full bg-emerald-100 text-emerald-700">
                <BadgeCheck size={24} />
              </span>
              <div>
                <p className="font-label-md font-semibold">{creado.nombre}</p>
                <p className="font-body-sm text-on-surface-variant">
                  {creado.rfc} · {creado.id}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => navigate("/facturas?importar=1")}>Subir primer XML</Button>
              <Button variant="secondary" onClick={() => navigate("/inicio/configuracion-sat")}>
                Conectar SAT
              </Button>
              <Button
                variant="outline"
                onClick={() => navigate("/clientes/" + creado.id + "/configuracion")}
              >
                Completar configuración
              </Button>
              <Button variant="outline" onClick={() => navigate("/inicio/onboarding")}>
                Primeros pasos
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  setCreado(null);
                  setCliente(VACIO);
                  setPaso(1);
                }}
              >
                Dar de alta otra empresa
              </Button>
            </div>
            <p className="font-label-xs text-on-surface-variant">
              La empresa ya quedó seleccionada como activa en todo KONTIA.
            </p>
          </PanelBody>
        </Panel>
      </Page>
    );

  return (
    <Page>
      <PageHeader
        eyebrow="Empresas y RFC del despacho"
        title="Alta de empresa"
        description="Carga el RFC y la ficha fiscal de la empresa (cliente del despacho). Puedes guardar el borrador y completar accesos después."
        actions={
          <div className="flex items-center gap-2">
            {guardadoEn && (
              <span className="font-label-xs text-on-surface-variant">Borrador guardado</span>
            )}
            <Button variant="secondary" size="sm" onClick={guardar}>
              <Save size={14} /> Guardar borrador
            </Button>
          </div>
        }
      />
      {error && (
        <p
          role="alert"
          className="mt-space-sm rounded-lg border border-rose-200 bg-rose-50 px-space-sm py-space-xs font-body-sm text-rose-800"
        >
          {error}
        </p>
      )}
      {aviso && (
        <p
          role="status"
          className="mt-space-sm rounded-lg border border-emerald-200 bg-emerald-50 px-space-sm py-space-xs font-body-sm text-emerald-800"
        >
          {aviso}
        </p>
      )}
      {!puedeCrear && (
        <p className="mt-space-sm rounded-lg border border-amber-200 bg-amber-50 px-space-sm py-space-xs font-body-sm text-amber-800">
          Sólo owner o admin pueden crear clientes. Puedes consultar, pero no confirmar.
        </p>
      )}
      {capacidadPlan?.motivoBloqueoRfc && (
        <div
          role="status"
          className="mt-space-sm flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-space-sm py-space-xs font-body-sm text-amber-900"
        >
          <span>{capacidadPlan.motivoBloqueoRfc}</span>
          <Link to="/configuracion/plan" className="font-semibold underline whitespace-nowrap">
            Ver planes y capacidad
          </Link>
        </div>
      )}
      <div className="mt-space-md grid gap-space-md lg:grid-cols-[190px_minmax(0,1fr)_290px]">
        <nav
          className="rounded-xl border border-outline-variant bg-surface-container-lowest p-2"
          aria-label="Pasos del alta"
        >
          {PASOS.map((p) => {
            const activo = paso === p.n;
            const hecho = paso > p.n;
            return (
              <button
                key={p.n}
                type="button"
                disabled={p.n > paso}
                onClick={() => setPaso(p.n)}
                className={
                  "flex w-full items-start gap-2 rounded-lg p-2 text-left " +
                  (activo
                    ? "bg-primary/10"
                    : hecho
                      ? "text-emerald-800"
                      : "text-on-surface-variant")
                }
              >
                <span
                  className={
                    "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-bold " +
                    (activo
                      ? "bg-primary text-white"
                      : hecho
                        ? "bg-emerald-100 text-emerald-700"
                        : "border border-outline-variant")
                  }
                >
                  {hecho ? "✓" : p.n}
                </span>
                <span>
                  <span className="block font-label-sm">{p.titulo}</span>
                  <span className="block font-label-xs text-on-surface-variant">{p.detalle}</span>
                </span>
              </button>
            );
          })}
        </nav>
        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest shadow-sm">
          <div className="flex items-center justify-between gap-3 border-b border-outline-variant px-space-md py-space-sm">
            <div>
              <h2 className="font-label-md font-semibold">
                {paso === 1
                  ? "1 · Identificación fiscal"
                  : paso === 2
                    ? "2 · Contacto y operación"
                    : paso === 3
                      ? "3 · Accesos y obligaciones"
                      : "4 · Servicios y confirmar"}
              </h2>
              <p className="font-label-xs text-on-surface-variant">
                {paso === 3
                  ? "Se puede completar después de crear el cliente."
                  : "Los campos con * son obligatorios."}
              </p>
            </div>
            <span className="font-label-xs text-on-surface-variant">Paso {paso} de 4</span>
          </div>
          <div className="space-y-space-sm p-space-md">
            {paso === 1 && (
              <>
                <div className="space-y-2 rounded-lg border border-dashed border-primary/40 bg-primary/5 p-space-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-start gap-2">
                      <FileText size={18} className="mt-0.5 shrink-0 text-primary" />
                      <div className="text-xs">
                        <p className="font-semibold text-on-surface">
                          Precargar desde Constancia de Situación Fiscal (PDF / Imagen / XML / OCR)
                        </p>
                        <p className="text-on-surface-variant">
                          {csfCargada
                            ? `Cargada (${csfCargada.origen === "ai" ? "IA · Gemini" : "local"}): ${csfCargada.rfc} · idCIF ${csfCargada.idCif || "—"} · ${csfCargada.obligaciones.filter((o) => o.activa).length} obligación(es) activas`
                            : "Extrae RFC, razón social, régimen SAT, domicilio, actividad económica y obligaciones automáticamente."}
                        </p>
                        {csfCargada?.resumenIa && (
                          <p className="mt-0.5 text-primary">{csfCargada.resumenIa}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {csfCargada && (
                        <label className="flex items-center gap-1.5 text-xs">
                          <input
                            type="checkbox"
                            checked={sincronizarCsf}
                            onChange={(e) => setSincronizarCsf(e.target.checked)}
                          />
                          Sincronizar obligaciones al crear
                        </label>
                      )}
                      <label
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white ${leyendoCsf ? "opacity-60 pointer-events-none" : ""}`}
                      >
                        <Sparkles size={13} />
                        {leyendoCsf ? "Analizando…" : "Analizar con IA"}
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/*"
                          disabled={leyendoCsf}
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void cargarCsfConIa(f);
                            e.currentTarget.value = "";
                          }}
                        />
                      </label>
                      <label
                        className={`inline-flex cursor-pointer items-center rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-xs font-semibold text-on-surface ${leyendoCsf ? "opacity-60 pointer-events-none" : ""}`}
                      >
                        {csfCargada ? "Reemplazar (.pdf local)" : "Cargar CSF (.pdf)"}
                        <input
                          type="file"
                          accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/*"
                          disabled={leyendoCsf}
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void cargarCsf(f);
                            e.currentTarget.value = "";
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        className="text-xs font-semibold text-primary hover:underline"
                        onClick={() => setMostrarTextoCsf((v) => !v)}
                      >
                        {mostrarTextoCsf ? "Ocultar texto" : "Pegar XML / OCR"}
                      </button>
                    </div>
                  </div>
                  {mostrarTextoCsf && (
                    <div className="space-y-2 border-t border-primary/20 pt-2">
                      <textarea
                        rows={4}
                        value={textoCsf}
                        disabled={leyendoCsf}
                        onChange={(e) => setTextoCsf(e.target.value)}
                        placeholder="Pega aquí texto extraído de la CSF, OCR o fragmento XML CFDI para autocompletar con IA…"
                        className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2 font-mono text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                      <div className="flex justify-end gap-2">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={leyendoCsf}
                          onClick={() => {
                            setTextoCsf("");
                            setMostrarTextoCsf(false);
                          }}
                        >
                          Cancelar
                        </Button>
                        <Button
                          size="sm"
                          disabled={leyendoCsf || !textoCsf.trim()}
                          onClick={() => void analizarTextoCsf()}
                        >
                          <Sparkles size={13} /> Analizar texto con IA
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
                <label className="block font-label-xs text-on-surface-variant">
                  RFC *
                  <input
                    value={cliente.rfc}
                    maxLength={13}
                    onChange={(e) => cambio("rfc", e.target.value.toUpperCase())}
                    className={INPUT}
                    placeholder="EKU9003173C9"
                  />
                  {intentado && errores.rfc ? (
                    <span className="mt-1 block text-rose-700">{errores.rfc}</span>
                  ) : (
                    <span className="mt-1 block">
                      12 o 13 caracteres. Se valida el formato antes de crear.
                    </span>
                  )}
                </label>
                {rfcDuplicado && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-space-sm font-body-sm text-amber-900">
                    <p>
                      <strong>Ese RFC ya está dado de alta:</strong> {rfcDuplicado.legal_name} ·{" "}
                      <span className="font-mono-data">{rfcDuplicado.rfc}</span>
                    </p>
                    <div className="mt-2 flex flex-wrap gap-3">
                      <Link
                        to={"/clientes/" + rfcDuplicado.id + "/configuracion"}
                        className="font-label-sm font-semibold underline"
                      >
                        Abrir su configuración
                      </Link>
                      <Link to="/configuracion/empresas" className="font-label-sm underline">
                        Ver todas las empresas
                      </Link>
                    </div>
                  </div>
                )}
                <label className="block font-label-xs text-on-surface-variant">
                  Razón social *
                  <input
                    value={cliente.legalName}
                    onChange={(e) => cambio("legalName", e.target.value)}
                    className={INPUT}
                    placeholder="Como aparece en la Constancia de Situación Fiscal"
                  />
                  {intentado && errores.legalName && (
                    <span className="mt-1 block text-rose-700">{errores.legalName}</span>
                  )}
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Nombre comercial
                  <input
                    value={cliente.commercialName}
                    onChange={(e) => cambio("commercialName", e.target.value)}
                    className={INPUT}
                    placeholder="Opcional"
                  />
                </label>
                <div className="grid gap-space-sm sm:grid-cols-2">
                  <label className="block font-label-xs text-on-surface-variant">
                    Régimen fiscal *
                    <select
                      value={cliente.regime}
                      onChange={(e) => cambio("regime", e.target.value)}
                      className={INPUT}
                    >
                      {REGIMENES.map(([id, nombre]) => (
                        <option key={id} value={id}>
                          {id} · {nombre}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Inicio de operaciones *
                    <input
                      type="date"
                      value={cliente.operationsStart}
                      onChange={(e) => cambio("operationsStart", e.target.value)}
                      className={INPUT}
                    />
                    {intentado && errores.operationsStart && (
                      <span className="mt-1 block text-rose-700">{errores.operationsStart}</span>
                    )}
                  </label>
                </div>
                <div className="grid gap-space-sm sm:grid-cols-2">
                  <label className="block font-label-xs text-on-surface-variant">
                    Código postal *
                    <input
                      value={cliente.postalCode}
                      maxLength={5}
                      inputMode="numeric"
                      onChange={(e) =>
                        cambio("postalCode", e.target.value.replace(/\D/g, "").slice(0, 5))
                      }
                      className={INPUT}
                      placeholder="38000"
                    />
                    {intentado && errores.postalCode && (
                      <span className="mt-1 block text-rose-700">{errores.postalCode}</span>
                    )}
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Calle y número *
                    <input
                      value={cliente.street}
                      onChange={(e) => cambio("street", e.target.value)}
                      className={INPUT}
                    />
                    {intentado && errores.street && (
                      <span className="mt-1 block text-rose-700">{errores.street}</span>
                    )}
                  </label>
                </div>
                <div className="grid gap-space-sm sm:grid-cols-3">
                  <label className="block font-label-xs text-on-surface-variant">
                    Colonia
                    <input
                      value={cliente.colony}
                      onChange={(e) => cambio("colony", e.target.value)}
                      className={INPUT}
                    />
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Municipio *
                    <input
                      value={cliente.municipality}
                      onChange={(e) => cambio("municipality", e.target.value)}
                      className={INPUT}
                    />
                    {intentado && errores.municipality && (
                      <span className="mt-1 block text-rose-700">{errores.municipality}</span>
                    )}
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Estado
                    <input
                      value={cliente.state}
                      onChange={(e) => cambio("state", e.target.value)}
                      className={INPUT}
                    />
                  </label>
                </div>
                <label className="block font-label-xs text-on-surface-variant">
                  Actividad económica *
                  <select
                    value={cliente.economicActivity}
                    onChange={(e) => cambio("economicActivity", e.target.value)}
                    className={INPUT}
                  >
                    <option value="">Selecciona una actividad</option>
                    {actividadesOpciones.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                  {intentado && errores.economicActivity && (
                    <span className="mt-1 block text-rose-700">{errores.economicActivity}</span>
                  )}
                </label>
                <div className="flex gap-2 rounded-lg border border-outline-variant bg-surface-container-low p-space-sm font-body-sm text-on-surface-variant">
                  <Info size={16} className="mt-0.5 shrink-0" />
                  <p>
                    No pedimos FIEL, CSD ni credenciales bancarias. La CIEC se configura en el paso
                    3 con consentimiento.
                  </p>
                </div>
              </>
            )}
            {paso === 2 && (
              <>
                <div className="grid gap-space-sm sm:grid-cols-2">
                  <label className="block font-label-xs text-on-surface-variant">
                    Contacto principal
                    <input
                      value={cliente.contactName}
                      onChange={(e) => cambio("contactName", e.target.value)}
                      className={INPUT}
                      placeholder="Nombre y puesto"
                    />
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Teléfono / WhatsApp
                    <input
                      value={cliente.contactPhone}
                      onChange={(e) => cambio("contactPhone", e.target.value)}
                      className={INPUT}
                      inputMode="tel"
                    />
                  </label>
                </div>
                <label className="block font-label-xs text-on-surface-variant">
                  Correo del contacto
                  <input
                    type="email"
                    value={cliente.contactEmail}
                    onChange={(e) => cambio("contactEmail", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Inicio de contabilidad en KONTIA
                  <input
                    type="date"
                    value={cliente.accountingStart}
                    onChange={(e) => cambio("accountingStart", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <div className="grid gap-space-sm sm:grid-cols-2">
                  <label className="flex items-center gap-2 rounded-lg border border-outline-variant p-space-sm font-body-sm">
                    <input
                      type="checkbox"
                      checked={cliente.payroll}
                      onChange={(e) => cambio("payroll", e.target.checked)}
                    />{" "}
                    Maneja nómina
                  </label>
                  <label className="flex items-center gap-2 rounded-lg border border-outline-variant p-space-sm font-body-sm">
                    <input
                      type="checkbox"
                      checked={cliente.inventory}
                      onChange={(e) => cambio("inventory", e.target.checked)}
                    />{" "}
                    Maneja inventarios
                  </label>
                </div>
                <label className="block font-label-xs text-on-surface-variant">
                  Notas internas
                  <textarea
                    value={cliente.notes}
                    onChange={(e) => cambio("notes", e.target.value)}
                    className={INPUT + " min-h-20 py-2"}
                  />
                </label>
              </>
            )}
            {paso === 3 && (
              <div className="space-y-3">
                <div className="flex gap-3 rounded-lg border border-sky-200 bg-sky-50 p-space-sm">
                  <ShieldCheck size={18} className="mt-0.5 shrink-0 text-sky-800" />
                  <p className="font-body-sm text-sky-900">
                    SAT (CIEC), banco y PAC se configuran después. No se solicitan contraseñas
                    bancarias ni FIEL/CSD.
                  </p>
                </div>
                {[
                  [
                    "SAT · CIEC",
                    "Descarga de CFDI y consulta de opinión. Requiere consentimiento del cliente.",
                  ],
                  [
                    "Banco",
                    "Cuenta y CLABE; el primer estado de cuenta se importa desde Tesorería.",
                  ],
                  ["PAC", "Autorización de timbrado; se configura con el proveedor autorizado."],
                ].map(([t, d]) => (
                  <div key={t} className="rounded-lg border border-outline-variant p-space-sm">
                    <p className="font-label-sm font-semibold">{t}</p>
                    <p className="mt-1 font-body-sm text-on-surface-variant">{d}</p>
                    <span className="mt-2 inline-block rounded-full border border-outline-variant px-2 py-0.5 font-label-xs text-on-surface-variant">
                      Configurar después
                    </span>
                  </div>
                ))}
              </div>
            )}
            {paso === 4 && (
              <>
                <fieldset>
                  <legend className="font-label-xs text-on-surface-variant">
                    Servicios contratados
                  </legend>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {SERVICIOS.map((s) => (
                      <label
                        key={s}
                        className="flex items-center gap-2 rounded-lg border border-outline-variant p-2 font-body-sm"
                      >
                        <input
                          type="checkbox"
                          checked={cliente.services.includes(s)}
                          onChange={(e) =>
                            cambio(
                              "services",
                              e.target.checked
                                ? [...cliente.services, s]
                                : cliente.services.filter((x) => x !== s),
                            )
                          }
                        />{" "}
                        {s}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="rounded-lg border border-outline-variant bg-surface-container-low p-space-sm font-body-sm text-on-surface-variant">
                  <p>
                    <strong className="text-on-surface">Responsable:</strong>{" "}
                    {user?.email ?? "Usuario actual"}
                  </p>
                  <p className="mt-1">
                    <strong className="text-on-surface">Obligaciones sugeridas:</strong>{" "}
                    {obligacionesSugeridas.join(" · ")}
                  </p>
                </div>
                <div className="rounded-lg border border-outline-variant p-space-sm font-label-xs text-on-surface-variant">
                  Se crea la empresa y su ficha fiscal; accesos y banco quedan pendientes.
                </div>
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant px-space-md py-space-sm">
            <Button
              variant="outline"
              size="sm"
              disabled={paso === 1 || creando}
              onClick={() => setPaso((p) => (p - 1) as Paso)}
            >
              <ArrowLeft size={14} /> Atrás
            </Button>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" onClick={guardar}>
                <Save size={14} /> Guardar borrador
              </Button>
              {paso < 4 ? (
                <Button
                  size="sm"
                  onClick={() => {
                    if (paso === 1 && !puedePaso1) {
                      setIntentado(true);
                      return;
                    }
                    setPaso((p) => (p + 1) as Paso);
                  }}
                >
                  Continuar <ArrowRight size={14} />
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={
                    creando ||
                    !puedePaso1 ||
                    !puedeCrear ||
                    Boolean(capacidadPlan && !capacidadPlan.puedeCrearRfc)
                  }
                  onClick={() => void crear()}
                >
                  {creando ? "Creando…" : "Crear cliente"}
                </Button>
              )}
            </div>
          </div>
        </section>
        <aside className="space-y-3">
          <section className="rounded-xl border border-outline-variant bg-surface-container-lowest shadow-sm">
            <div className="border-b border-outline-variant px-space-sm py-space-sm">
              <p className="font-label-sm font-semibold">Ficha del cliente</p>
              <p className="font-label-xs text-on-surface-variant">En vivo</p>
            </div>
            <div className="space-y-3 p-space-sm">
              <div className="flex items-center gap-2">
                <span className="grid size-9 place-items-center rounded-lg bg-primary/10 font-label-sm font-bold text-primary">
                  {iniciales(cliente)}
                </span>
                <div className="min-w-0">
                  <p className="truncate font-label-sm font-semibold">
                    {cliente.legalName || "Cliente sin nombre"}
                  </p>
                  <p className="font-label-xs text-on-surface-variant">
                    {cliente.rfc || "RFC pendiente"}
                  </p>
                </div>
              </div>
              <EstadoBadge estado="borrador" />
              <div>
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Régimen
                </p>
                <p className="font-body-sm">
                  {REGIMENES.find(([id]) => id === cliente.regime)?.[1] ?? "—"}
                </p>
              </div>
              <div>
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Domicilio
                </p>
                <p className="font-body-sm">
                  {cliente.municipality || "—"}
                  {cliente.state ? ", " + cliente.state : ""}
                  {cliente.postalCode ? " · " + cliente.postalCode : ""}
                </p>
              </div>
              <div>
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Obligaciones sugeridas
                </p>
                <p className="font-body-sm">{obligacionesSugeridas.join(" · ")}</p>
              </div>
              <div className="rounded-lg border border-outline-variant bg-surface-container-low p-2 font-label-xs text-on-surface-variant">
                Al crear el cliente podrás completar CIEC, banco, PAC y equipo.
              </div>
            </div>
          </section>
          <p className="px-1 font-label-xs text-on-surface-variant">
            ¿Ya existe?{" "}
            <Link to="/configuracion/empresas" className="text-primary underline">
              Ver Empresas y RFC
            </Link>{" "}
            o{" "}
            <Link to="/ventas/clientes" className="text-primary underline">
              buscarla en Clientes y cartera
            </Link>
          </p>
        </aside>
      </div>
    </Page>
  );
}
