import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Building2, Check, KeyRound, Landmark, Save, ShieldCheck } from "lucide-react";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { Button } from "@/kontia/components/ui/button";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import {
  agregarCuentaBancaria,
  cargarConfiguracion,
  CONFIG_VACIA,
  guardarCiec,
  guardarConfiguracionCliente,
  guardarUbicacionEmpresa,
  type ClienteConfig,
  type ConfiguracionCliente,
} from "@/kontia/services/clientConfigService";
import { ConfigReglasDeducibilidadPanel } from "@/kontia/components/contabilidad/ConfigReglasDeducibilidadPanel";

type Tab = "ficha" | "sat" | "banco" | "pac" | "deducibilidad";
const INPUT =
  "h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary";
const TABS: Array<{ id: Tab; label: string }> = [
  { id: "ficha", label: "Ficha" },
  { id: "deducibilidad", label: "Reglas fiscales" },
  { id: "sat", label: "SAT · CIEC" },
  { id: "banco", label: "Banco" },
  { id: "pac", label: "PAC" },
];

export default function ConfiguracionClientePage() {
  const { entityId = "" } = useParams<{ entityId: string }>();
  const { activeOrganization, activeRole, canAccessEntity } = useAuth();
  const navigate = useNavigate();
  const org = activeOrganization?.id ?? null;
  const puedeVerEntidad = !entityId || canAccessEntity(entityId, false);
  const puedeEditar =
    ["owner", "admin", "accountant", "treasury"].includes(activeRole ?? "") &&
    (!entityId || canAccessEntity(entityId, true));
  const [tab, setTab] = useState<Tab>(() => {
    if (typeof window === "undefined") return "ficha";
    const t = new URLSearchParams(window.location.search).get("tab");
    return t === "sat" || t === "banco" || t === "pac" || t === "deducibilidad" ? t : "ficha";
  });
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [config, setConfig] = useState<ConfiguracionCliente | null>(null);
  const [ficha, setFicha] = useState<ClienteConfig>(CONFIG_VACIA);
  const [ciec, setCiec] = useState({ password: "", consent: false });
  const [banco, setBanco] = useState({
    bankName: "",
    accountNumber: "",
    clabe: "",
    currency: "MXN",
  });
  const [ubicacion, setUbicacion] = useState({ latitud: "", longitud: "" });

  const cargar = useCallback(async () => {
    if (!org || !entityId) return;
    if (!puedeVerEntidad) {
      setConfig(null);
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      const data = await cargarConfiguracion(org, entityId);
      setConfig(data);
      setFicha(data.perfil);
      setUbicacion({
        latitud: data.entidad.latitud?.toString() ?? "",
        longitud: data.entidad.longitud?.toString() ?? "",
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [org, entityId, puedeVerEntidad]);
  useEffect(() => {
    void cargar();
  }, [cargar]);

  const guardar = async () => {
    if (!entityId) return;
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      await guardarConfiguracionCliente(entityId, ficha);
      setAviso("Ficha guardada.");
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };
  const guardarCredencial = async () => {
    if (!org || !config) return;
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      await guardarCiec(org, config.entidad.id, config.entidad.rfc, ciec.password, ciec.consent);
      setCiec({ password: "", consent: false });
      setAviso("CIEC guardada cifrada. La autenticación con el SAT se valida al usarla.");
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };
  const agregarBanco = async () => {
    if (!config) return;
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      await agregarCuentaBancaria(config.entidad.id, banco);
      setBanco({ bankName: "", accountNumber: "", clabe: "", currency: "MXN" });
      setAviso("Cuenta bancaria agregada.");
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };
  const guardarUbicacion = async () => {
    const lat = Number(ubicacion.latitud);
    const lon = Number(ubicacion.longitud);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      setError("Latitud o longitud inválida.");
      return;
    }
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      await guardarUbicacionEmpresa(entityId, lat, lon);
      setAviso("Ubicación del establecimiento guardada.");
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };
  const setF = (campo: keyof ClienteConfig, valor: string | boolean) =>
    setFicha((p) => ({ ...p, [campo]: valor }));

  if (!org)
    return (
      <Page>
        <PageHeader title="Configuración del cliente" description="Selecciona una organización." />
      </Page>
    );
  if (!puedeVerEntidad)
    return (
      <Page>
        <PageHeader title="Configuración del cliente" />
        <p role="alert" className="rounded-lg bg-rose-50 p-3 font-body-sm text-rose-800">
          Tu cuenta no tiene acceso a la configuración de esta empresa cliente.
        </p>
        <Link to="/ventas/clientes" className="mt-3 inline-block underline">
          Volver a Clientes y cartera
        </Link>
      </Page>
    );
  if (cargando)
    return (
      <Page>
        <PageHeader title="Configuración del cliente" description="Cargando ficha…" />
      </Page>
    );
  if (error && !config)
    return (
      <Page>
        <PageHeader title="Configuración del cliente" />
        <p role="alert" className="rounded-lg bg-rose-50 p-3 font-body-sm text-rose-800">
          {error}
        </p>
        <Link to="/ventas/clientes" className="mt-3 inline-block underline">
          Volver a Clientes y cartera
        </Link>
      </Page>
    );
  if (!config) return null;

  const tieneCiec = config.credenciales.some((c) => c.type === "ciec" && c.stored);
  const estado = [
    config.perfilExiste,
    tieneCiec,
    config.cuentas.length > 0,
    Boolean(ficha.pacProvider),
  ].filter(Boolean).length;

  return (
    <Page>
      <PageHeader
        eyebrow="Configuración del cliente"
        title={config.entidad.legalName}
        description={
          config.entidad.rfc +
          " · régimen " +
          config.entidad.taxRegime +
          " · " +
          estado +
          " de 4 bloques configurados"
        }
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => navigate("/ventas/clientes")}>
              <ArrowLeft size={14} /> Clientes y cartera
            </Button>
            {tab !== "deducibilidad" && (
              <Button size="sm" onClick={guardar} disabled={guardando || !puedeEditar}>
                <Save size={14} /> {guardando ? "Guardando…" : "Guardar ficha"}
              </Button>
            )}
          </div>
        }
      />
      {error && (
        <p
          role="alert"
          className="mt-space-sm rounded-lg bg-rose-50 p-3 font-body-sm text-rose-800"
        >
          {error}
        </p>
      )}
      {aviso && (
        <p
          role="status"
          className="mt-space-sm rounded-lg bg-emerald-50 p-3 font-body-sm text-emerald-800"
        >
          {aviso}
        </p>
      )}
      {!puedeEditar && (
        <p className="mt-space-sm rounded-lg bg-amber-50 p-3 font-body-sm text-amber-800">
          Tu rol puede consultar la configuración, pero no modificarla.
        </p>
      )}
      <div className="mt-space-md grid gap-space-md lg:grid-cols-[210px_minmax(0,1fr)]">
        <nav
          className="rounded-xl border border-outline-variant bg-surface-container-lowest p-2"
          aria-label="Configuración del cliente"
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={
                "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left font-label-sm " +
                (tab === t.id ? "bg-primary/10 text-primary" : "text-on-surface-variant")
              }
            >
              <span>{t.label}</span>
              {t.id === "sat" && tieneCiec ? (
                <Check size={14} />
              ) : t.id === "banco" && config.cuentas.length > 0 ? (
                <Check size={14} />
              ) : t.id === "pac" && ficha.pacProvider ? (
                <Check size={14} />
              ) : null}
            </button>
          ))}
        </nav>
        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md shadow-sm">
          {tab === "ficha" && (
            <div className="space-y-space-sm">
              <h2 className="font-label-md font-semibold">Ficha fiscal y operativa</h2>
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="block font-label-xs text-on-surface-variant">
                  Nombre comercial
                  <input
                    value={ficha.commercialName}
                    onChange={(e) => setF("commercialName", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Inicio de contabilidad
                  <input
                    type="date"
                    value={ficha.accountingStart}
                    onChange={(e) => setF("accountingStart", e.target.value)}
                    className={INPUT}
                  />
                </label>
              </div>
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="block font-label-xs text-on-surface-variant">
                  Contacto principal
                  <input
                    value={ficha.contactName}
                    onChange={(e) => setF("contactName", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Teléfono / WhatsApp
                  <input
                    value={ficha.contactPhone}
                    onChange={(e) => setF("contactPhone", e.target.value)}
                    className={INPUT}
                  />
                </label>
              </div>
              <label className="block font-label-xs text-on-surface-variant">
                Correo del contacto
                <input
                  type="email"
                  value={ficha.contactEmail}
                  onChange={(e) => setF("contactEmail", e.target.value)}
                  className={INPUT}
                />
              </label>
              <div className="grid gap-space-sm sm:grid-cols-3">
                <label className="block font-label-xs text-on-surface-variant">
                  Código postal
                  <input
                    value={ficha.postalCode}
                    maxLength={5}
                    onChange={(e) =>
                      setF("postalCode", e.target.value.replace(/\D/g, "").slice(0, 5))
                    }
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Calle y número
                  <input
                    value={ficha.street}
                    onChange={(e) => setF("street", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Colonia
                  <input
                    value={ficha.colony}
                    onChange={(e) => setF("colony", e.target.value)}
                    className={INPUT}
                  />
                </label>
              </div>
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="block font-label-xs text-on-surface-variant">
                  Municipio
                  <input
                    value={ficha.municipality}
                    onChange={(e) => setF("municipality", e.target.value)}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Estado
                  <input
                    value={ficha.state}
                    onChange={(e) => setF("state", e.target.value)}
                    className={INPUT}
                  />
                </label>
              </div>
              <div className="rounded-lg border border-outline-variant bg-surface-container-low p-space-sm">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-label-sm font-semibold">Ubicación del establecimiento</h3>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void guardarUbicacion()}
                    disabled={guardando || !puedeEditar}
                  >
                    <Save size={14} /> Guardar ubicación
                  </Button>
                </div>
                <p className="mt-1 font-label-xs text-on-surface-variant">
                  Latitud y longitud del establecimiento laboral habitual, para calcular la
                  distancia a los viáticos (criterio de 50 km).
                </p>
                <div className="mt-2 grid gap-space-sm sm:grid-cols-2">
                  <label className="block font-label-xs text-on-surface-variant">
                    Latitud
                    <input
                      type="number"
                      step="any"
                      min={-90}
                      max={90}
                      value={ubicacion.latitud}
                      onChange={(e) => setUbicacion((p) => ({ ...p, latitud: e.target.value }))}
                      className={INPUT}
                    />
                  </label>
                  <label className="block font-label-xs text-on-surface-variant">
                    Longitud
                    <input
                      type="number"
                      step="any"
                      min={-180}
                      max={180}
                      value={ubicacion.longitud}
                      onChange={(e) => setUbicacion((p) => ({ ...p, longitud: e.target.value }))}
                      className={INPUT}
                    />
                  </label>
                </div>
              </div>
              <label className="block font-label-xs text-on-surface-variant">
                Actividad económica
                <input
                  value={ficha.economicActivity}
                  onChange={(e) => setF("economicActivity", e.target.value)}
                  className={INPUT}
                />
              </label>
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="flex items-center gap-2 font-body-sm">
                  <input
                    type="checkbox"
                    checked={ficha.payroll}
                    onChange={(e) => setF("payroll", e.target.checked)}
                  />{" "}
                  Maneja nómina
                </label>
                <label className="flex items-center gap-2 font-body-sm">
                  <input
                    type="checkbox"
                    checked={ficha.inventory}
                    onChange={(e) => setF("inventory", e.target.checked)}
                  />{" "}
                  Maneja inventarios
                </label>
              </div>
              <label className="block font-label-xs text-on-surface-variant">
                Notas internas
                <textarea
                  value={ficha.notes}
                  onChange={(e) => setF("notes", e.target.value)}
                  className={INPUT + " min-h-20 py-2"}
                />
              </label>
            </div>
          )}
          {tab === "sat" && (
            <div className="space-y-space-sm">
              <div className="flex gap-3 rounded-lg border border-sky-200 bg-sky-50 p-space-sm">
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-sky-800" />
                <p className="font-body-sm text-sky-900">
                  La CIEC se guarda cifrada y sólo se usa con tu consentimiento. No se solicitan
                  FIEL, CSD ni llaves privadas.
                </p>
              </div>
              {tieneCiec ? (
                <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-body-sm text-emerald-900">
                  <Check size={16} /> Credencial CIEC almacenada para {config.entidad.rfc}.
                </div>
              ) : (
                <p className="font-body-sm text-on-surface-variant">Aún no hay CIEC configurada.</p>
              )}
              <label className="block font-label-xs text-on-surface-variant">
                Contraseña CIEC
                <input
                  type="password"
                  value={ciec.password}
                  autoComplete="new-password"
                  onChange={(e) => setCiec((p) => ({ ...p, password: e.target.value }))}
                  className={INPUT}
                />
              </label>
              <label className="flex items-start gap-2 font-body-sm">
                <input
                  type="checkbox"
                  checked={ciec.consent}
                  onChange={(e) => setCiec((p) => ({ ...p, consent: e.target.checked }))}
                />{" "}
                Autorizo a KONTIA a almacenar cifrada esta credencial y usarla para consultar los
                comprobantes del RFC {config.entidad.rfc}.
              </label>
              <Button
                size="sm"
                onClick={() => void guardarCredencial()}
                disabled={guardando || !ciec.password || !ciec.consent || !puedeEditar}
              >
                <KeyRound size={14} /> Guardar CIEC
              </Button>
              <p className="font-label-xs text-on-surface-variant">
                La consulta de autocompletado RFC/SAT no tiene API pública confiable; la ficha se
                captura manualmente. La CIEC sirve para el portal del SAT cuando exista un RFC real.
              </p>
            </div>
          )}
          {tab === "banco" && (
            <div className="space-y-space-sm">
              <h2 className="font-label-md font-semibold">Cuentas bancarias</h2>
              {config.cuentas.length ? (
                config.cuentas.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between rounded-lg border border-outline-variant p-3"
                  >
                    <div>
                      <p className="font-label-sm">
                        {c.bankName} · {c.accountNumber}
                      </p>
                      <p className="font-label-xs text-on-surface-variant">
                        CLABE {c.clabe ?? "sin CLABE"} · {c.currency}
                      </p>
                    </div>
                    <span className="font-label-xs font-semibold text-emerald-800">Activa</span>
                  </div>
                ))
              ) : (
                <p className="font-body-sm text-on-surface-variant">Sin cuentas registradas.</p>
              )}
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="block font-label-xs text-on-surface-variant">
                  Banco
                  <input
                    value={banco.bankName}
                    onChange={(e) => setBanco((p) => ({ ...p, bankName: e.target.value }))}
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Cuenta
                  <input
                    value={banco.accountNumber}
                    onChange={(e) => setBanco((p) => ({ ...p, accountNumber: e.target.value }))}
                    className={INPUT}
                  />
                </label>
              </div>
              <div className="grid gap-space-sm sm:grid-cols-2">
                <label className="block font-label-xs text-on-surface-variant">
                  CLABE (18 dígitos)
                  <input
                    value={banco.clabe}
                    maxLength={18}
                    onChange={(e) =>
                      setBanco((p) => ({
                        ...p,
                        clabe: e.target.value.replace(/\D/g, "").slice(0, 18),
                      }))
                    }
                    className={INPUT}
                  />
                </label>
                <label className="block font-label-xs text-on-surface-variant">
                  Moneda
                  <select
                    value={banco.currency}
                    onChange={(e) => setBanco((p) => ({ ...p, currency: e.target.value }))}
                    className={INPUT}
                  >
                    <option>MXN</option>
                    <option>USD</option>
                  </select>
                </label>
              </div>
              <Button
                size="sm"
                onClick={() => void agregarBanco()}
                disabled={guardando || !puedeEditar || !banco.bankName || !banco.accountNumber}
              >
                <Landmark size={14} /> Agregar cuenta
              </Button>
              <p className="font-label-xs text-on-surface-variant">
                No se piden contraseñas de banca en línea. El estado de cuenta se importa desde
                Tesorería.
              </p>
            </div>
          )}
          {tab === "deducibilidad" && (
            <ConfigReglasDeducibilidadPanel
              organizationId={org}
              legalEntityId={config.entidad.id}
              entityRfc={config.entidad.rfc}
              entityName={config.entidad.legalName}
              taxRegime={config.entidad.taxRegime}
              puedeEditar={puedeEditar}
            />
          )}
          {tab === "pac" && (
            <div className="space-y-space-sm">
              <h2 className="font-label-md font-semibold">PAC / timbrado</h2>
              <div className="flex gap-3 rounded-lg border border-outline-variant bg-surface-container-low p-space-sm">
                <Building2 size={18} className="mt-0.5 shrink-0" />
                <p className="font-body-sm text-on-surface-variant">
                  KONTIA no timbra ni custodia CSD. Registra el proveedor autorizado y la referencia
                  de autorización que otorgó el cliente.
                </p>
              </div>
              <label className="block font-label-xs text-on-surface-variant">
                Proveedor autorizado (PAC)
                <input
                  value={ficha.pacProvider}
                  onChange={(e) => setF("pacProvider", e.target.value)}
                  className={INPUT}
                  placeholder="Ej. SW, Facturama…"
                />
              </label>
              <label className="block font-label-xs text-on-surface-variant">
                Referencia de autorización
                <input
                  value={ficha.pacAuthorizationRef}
                  onChange={(e) => setF("pacAuthorizationRef", e.target.value)}
                  className={INPUT}
                />
              </label>
              <label className="block font-label-xs text-on-surface-variant">
                Notas SAT / PAC
                <textarea
                  value={ficha.satNotes}
                  onChange={(e) => setF("satNotes", e.target.value)}
                  className={INPUT + " min-h-20 py-2"}
                />
              </label>
              <p className="font-label-xs text-on-surface-variant">
                No se solicitan certificados de sello ni contraseñas de e.firma.
              </p>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}
