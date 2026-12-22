// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
const SalesReceiptsPage = lazyRetry(() => import('./pages/SalesReceiptsPage'));
const OperationGuidePage = lazyRetry(() => import('./pages/OperationGuidePage'));
const OnboardingPage = lazyRetry(() => import('./pages/OnboardingPage'));
const RepsePage = lazyRetry(() => import('./pages/RepsePage'));
import {OrganizationQueryBoundary} from './components/OrganizationQueryBoundary';
const SatSetupPage = lazyRetry(() => import('./pages/SatSetupPage'));
import {SatOnboardingGate} from './components/SatOnboardingGate';
const EquityChangesPage = lazyRetry(() => import('./pages/EquityChangesPage'));
const MonthlyClosePage = lazyNamed(() => import('./pages/MonthlyClosePage'), 'MonthlyClosePage');
const PersonalPage = lazyNamed(() => import('./pages/PersonalPage'), 'PersonalPage');
import {AccountingAccess} from './components/AccountingAccess';
const CarteraPage = lazyRetry(() => import('./pages/CarteraPage'));
const AltaClientePage = lazyRetry(() => import('./pages/AltaClientePage'));
const ConfiguracionClientePage = lazyRetry(() => import('./pages/ConfiguracionClientePage'));
const EmpresasPage = lazyRetry(() => import('./pages/EmpresasPage'));
const PlanesPage = lazyRetry(() => import('./pages/PlanesPage'));
const ContabilidadElectronicaPage = lazyRetry(() => import('./pages/ContabilidadElectronicaPage'));
import { lazy } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

/**
 * Carga perezosa con reintento: si un módulo no carga (p. ej. un chunk viejo
 * tras un despliegue), recarga una vez para traer el index.html nuevo; si
 * vuelve a fallar, deja que el error suba en vez de quedarse en blanco.
 */
const CHUNK_RELOAD_KEY = 'kontia:recarga-chunk';

function lazyRetry<T extends React.ComponentType<unknown>>(loader: () => Promise<{ default: T }>) {
  return lazy(() =>
    loader()
      .then((m) => {
        // Carga correcta: se olvida la marca para que un futuro despliegue pueda volver a recargar.
        if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(CHUNK_RELOAD_KEY);
        return m;
      })
      .catch((e: unknown) => {
        if (typeof sessionStorage !== 'undefined' && !sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
          sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
          window.location.reload();
        }
        throw e;
      })
  );
}

/** Carga perezosa de páginas: cada módulo se descarga solo cuando se visita. */
function lazyNamed(loader: () => Promise<Record<string, unknown>>, name: string) {
  return lazyRetry(async () => {
    const m = await loader();
    return { default: m[name] as React.ComponentType };
  });
}
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from './contexts/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AdminShell } from './components/AdminShell';
import { AppShell } from './components/layout/AppShell';
import { LoginPage } from './pages/LoginPage';
import { AuthPage } from './pages/AuthPage';
import { AuthCallbackPage, PasswordLinkRedirect } from './pages/AuthCallbackPage';
const CiecConnectionPage = lazyNamed(() => import('./pages/CiecConnectionPage'), 'CiecConnectionPage');
const RevisionConceptosPage = lazyNamed(() => import('./pages/RevisionConceptosPage'), 'RevisionConceptosPage');
const AuditoriaPage = lazyNamed(() => import('./pages/AuditoriaPage'), 'AuditoriaPage');
const NominaPage = lazyNamed(() => import('./pages/NominaPage'), 'NominaPage');
const CalculadoraNominaPage = lazyNamed(() => import('./pages/CalculadoraNominaPage'), 'CalculadoraNominaPage');
const ImssPage = lazyNamed(() => import('./pages/ImssPage'), 'ImssPage');
const CartaPortePage = lazyNamed(() => import('./pages/CartaPortePage'), 'CartaPortePage');
const SuaPage = lazyNamed(() => import('./pages/SuaPage'), 'SuaPage');
const NominaIsrPage = lazyNamed(() => import('./pages/NominaIsrPage'), 'NominaIsrPage');
const PermisosPage = lazyNamed(() => import('./pages/PermisosPage'), 'PermisosPage');
const OwnerCrmPanel = lazyNamed(() => import('./components/owner-crm-panel'), 'OwnerCrmPanel');
const PanelVentasPage = lazyNamed(() => import('./pages/PanelVentasPage'), 'PanelVentasPage');
import { MfaChallengePage } from './pages/MfaChallengePage';
const SeguridadPage = lazyNamed(() => import('./pages/SeguridadPage'), 'SeguridadPage');
const ImportacionDatosPage = lazyNamed(() => import('./pages/ImportacionDatosPage'), 'ImportacionDatosPage');
const CuentasPorDefectoPage = lazyRetry(() => import('./pages/CuentasPorDefectoPage'));
const CierreMensualPage = lazyRetry(() => import('./pages/CierreMensualPage'));
const CopiarCatalogoPage = lazyRetry(() => import('./pages/CopiarCatalogoPage'));
const ProveedorCuentasPage = lazyNamed(() => import('./pages/ProveedorCuentasPage'), 'ProveedorCuentasPage');
const CollectionRunPage = lazyNamed(() => import('./pages/CollectionRunPage'), 'CollectionRunPage');
const PaymentRunPage = lazyNamed(() => import('./pages/PaymentRunPage'), 'PaymentRunPage');
const MonitoreoPage = lazyNamed(() => import('./pages/MonitoreoPage'), 'MonitoreoPage');
const ReporteImpuestosExtranjerosPage = lazyNamed(() => import('./pages/ReporteImpuestosExtranjerosPage'), 'ReporteImpuestosExtranjerosPage');
const TiposCambioPage = lazyNamed(() => import('./pages/TiposCambioPage'), 'TiposCambioPage');
const DocumentosExtranjerosPage = lazyNamed(() => import('./pages/DocumentosExtranjerosPage'), 'DocumentosExtranjerosPage');
const SaludPage = lazyNamed(() => import('./pages/SaludPage'), 'SaludPage');
const PlantillasPage = lazyNamed(() => import('./pages/PlantillasPage'), 'PlantillasPage');
const AntiguedadPage = lazyNamed(() => import('./pages/AntiguedadPage'), 'AntiguedadPage');
const ActivosFijosPage = lazyNamed(() => import('./pages/ActivosFijosPage'), 'ActivosFijosPage');
const CalculadoraFinancieraPage = lazyNamed(() => import('./pages/CalculadoraFinancieraPage'), 'CalculadoraFinancieraPage');
const RazonesFinancierasPage = lazyNamed(() => import('./pages/RazonesFinancierasPage'), 'RazonesFinancierasPage');
const AsistentePage = lazyNamed(() => import('./pages/AsistentePage'), 'AsistentePage');
const NominaChekadorPage = lazyNamed(() => import('./pages/NominaChekadorPage'), 'NominaChekadorPage');
const CobranzaPage = lazyNamed(() => import('./pages/CobranzaPage'), 'CobranzaPage');
const CobrosPuePage = lazyRetry(() => import('./pages/CobrosPuePage'));
const PagosPpdHubPage = lazyRetry(() => import('./pages/PagosPpdHubPage'));
const CobroDetallePage = lazyRetry(() => import('./pages/CobroDetallePage'));
const ConciliacionPage = lazyNamed(() => import('./pages/ConciliacionPage'), 'ConciliacionPage');
const AperturaPage = lazyNamed(() => import('./pages/AperturaPage'), 'AperturaPage');
const CatalogoCuentasPage = lazyRetry(() => import('./pages/CatalogoCuentasPage'));
const BalanzaPage = lazyNamed(() => import('./pages/BalanzaPage'), 'BalanzaPage');
const BalanceGeneralPage = lazyNamed(() => import('./pages/BalanceGeneralPage'), 'BalanceGeneralPage');
const CierrePage = lazyNamed(() => import('./pages/CierrePage'), 'CierrePage');
const EstadoResultadosPage = lazyNamed(() => import('./pages/EstadoResultadosPage'), 'EstadoResultadosPage');
const OpenBankingPage = lazyNamed(() => import('./pages/OpenBankingPage'), 'OpenBankingPage');
const CuentasPage = lazyNamed(() => import('./pages/CuentasPage'), 'CuentasPage');
const DashboardPage = lazyNamed(() => import('./pages/DashboardPage'), 'DashboardPage');
const ProveedoresPage = lazyNamed(() => import('./pages/ProveedoresPage'), 'ProveedoresPage');
const CarteraHubPage = lazyRetry(() => import('./pages/CarteraHubPage'));
const ProveedoresHubPage = lazyRetry(() => import('./pages/ProveedoresHubPage'));
const CierreHubPage = lazyRetry(() => import('./pages/CierreHubPage'));
const TableroHubPage = lazyRetry(() => import('./pages/TableroHubPage'));
const PolizasPage = lazyNamed(() => import('./pages/PolizasPage'), 'PolizasPage');
const InventariosPage = lazyNamed(() => import('./pages/InventariosPage'), 'InventariosPage');
const GastosPage = lazyNamed(() => import('./pages/GastosPage'), 'GastosPage');
const DeclaracionesPage = lazyNamed(() => import('./pages/DeclaracionesPage'), 'DeclaracionesPage');
const InformesPage = lazyRetry(() => import('./pages/InformesPage'));
const FlujoEfectivoPage = lazyRetry(() => import('./pages/FlujoEfectivoPage'));
const BandejaCfdiPage = lazyRetry(() => import('./pages/BandejaCfdiPage'));
const FacturasPage = lazyRetry(() => import('./pages/FacturasPage'));
const BandejaInteligentePage = lazyRetry(() => import('./pages/BandejaInteligentePage'));
const PaqueteMensualPage = lazyRetry(() => import('./pages/PaqueteMensualPage'));
const LegalPage = lazyRetry(() => import('./pages/LegalPage'));
const CentroOperacionesPage = lazyRetry(() => import('./pages/CentroOperacionesPage'));
const ModeloFiscalPage = lazyRetry(() => import('./pages/ModeloFiscalPage'));
const CertificadosPage = lazyRetry(() => import('./pages/CertificadosPage'));
const ClasificacionPage = lazyRetry(() => import('./pages/ClasificacionPage'));
const Calculo601Page = lazyRetry(() => import('./pages/Calculo601Page'));
const ReportesPage = lazyRetry(() => import('./pages/ReportesPage'));
const CfdiEmitidosPage = lazyRetry(() => import('./pages/CfdiEmitidosPage'));
const CfdiRecibidosPage = lazyRetry(() => import('./pages/CfdiRecibidosPage'));
const ExpedientesCorreccionPage = lazyRetry(() => import('./pages/ExpedientesCorreccionPage'));
const LibroPage = lazyRetry(() => import('./pages/LibroPage'));
const CfdiRetencionesPage = lazyRetry(() => import('./pages/CfdiRetencionesPage'));
import { ReporteViewer } from './components/reportes/ReporteViewer';
const ObligacionesPage = lazyNamed(() => import('./pages/ObligacionesPage'), 'ObligacionesPage');
const CalendarioPage = lazyNamed(() => import('./pages/CalendarioPage'), 'CalendarioPage');
const InteligenciaPage = lazyRetry(() => import('./pages/InteligenciaPage'));
import PortalPublicoPage from './pages/PortalPublicoPage';
import { NAV_ALIASES } from './lib/navAliases';
import { NotFoundPage } from './pages/NotFoundPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60,
      refetchOnWindowFocus: false,
    },
  },
});

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <PasswordLinkRedirect />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/mfa" element={<MfaChallengePage />} />
            <Route path="/auth" element={<AuthPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            {/* Páginas legales PÚBLICAS: Google exige que la política de privacidad
                y los términos sean accesibles sin login para la verificación de marca. */}
            <Route path="/terminos" element={<LegalPage tipo="terminos" />} />
            <Route path="/privacidad" element={<LegalPage tipo="privacidad" />} />
            {/* Portal público del dueño: solo lectura con token, fuera del shell y del login */}
            <Route path="/portal/:token" element={<PortalPublicoPage />} />

            {/* Panel privado del CRM de propietarios (pruebas y conversión): fuera del
                workspace de clientes y restringido al claim `kontia_admin` vía AdminShell. */}
            <Route element={<ProtectedRoute />}>
              <Route element={<AdminShell />}>
                <Route path="/panel" element={<OwnerCrmPanel />} />
              </Route>
            </Route>

            {/* Consola de ventas y cobranza del administrador (despachos, cargos, pagos).
                Conservada fuera del workspace de clientes, con acceso privado. */}
            <Route element={<ProtectedRoute />}>
              <Route path="/panel/ventas" element={<PanelVentasPage />} />
            </Route>

            {/* Alias aditivos del rediseño de navegación: redirigen a la ruta canónica y no
                sustituyen ni sombrean ninguna pantalla existente. */}
            {NAV_ALIASES.map((alias) => (
              <Route key={alias.from} path={alias.from} element={<Navigate to={alias.to} replace />} />
            ))}

            <Route element={<ProtectedRoute />}>
              <Route element={<OrganizationQueryBoundary/>}>
              <Route path="/inicio/configuracion-sat" element={<SatSetupPage/>}/>
              <Route element={<SatOnboardingGate/>}>
              <Route element={<AppShell />}>
                <Route path="/" element={<OperationGuidePage />} />
                <Route path="/tablero" element={<TableroHubPage />} />
                <Route path="/asistente" element={<AsistentePage />} />
                <Route path="/inicio/operacion" element={<OperationGuidePage/>}/>
                <Route path="/inicio/onboarding" element={<OnboardingPage/>}/>

                {/* Módulo 1 — funcionalidad existente, ahora dentro del shell */}
                <Route path="/conciliacion" element={<ConciliacionPage />} />
                <Route path="/cuentas" element={<CuentasPage />} />
                <Route path="/polizas" element={<Navigate to="/contabilidad/electronica" replace />} />
            <Route path="/clasificacion" element={<Navigate to="/contabilidad/bandeja-inteligente" replace />} />
            <Route path="/calculo-601" element={<Calculo601Page />} />
            <Route path="/reportes" element={<ReportesPage />} />
            <Route path="/reportes/antiguedad" element={<Navigate to="/cartera?tab=antiguedad" replace />} />
            <Route path="/reportes/impuestos-extranjeros" element={<ReporteImpuestosExtranjerosPage />} />
            <Route path="/clientes/nuevo" element={<AltaClientePage />} />
            <Route path="/configuracion/empresas" element={<EmpresasPage />} />
            <Route path="/configuracion/plan" element={<PlanesPage />} />
            <Route path="/clientes/:entityId/configuracion" element={<ConfiguracionClientePage />} />
            <Route path="/ventas/clientes" element={<Navigate to="/cartera?tab=clientes" replace />} />
            <Route path="/compras/pagos" element={<Navigate to="/proveedores?tab=cxp" replace />} />
            <Route path="/compras/payment-run" element={<PaymentRunPage />} />
            <Route path="/proveedores/cuentas-bancarias" element={<Navigate to="/proveedores?tab=cuentas" replace />} />
            <Route path="/cobranza/lote" element={<Navigate to="/cartera?tab=lote" replace />} />
            <Route path="/compras/extranjero" element={<DocumentosExtranjerosPage />} />
            <Route path="/compras/moneda-extranjera" element={<Navigate to="/compras/extranjero" replace />} />
            <Route path="/contabilidad/electronica" element={<AccountingAccess><ContabilidadElectronicaPage /></AccountingAccess>} />
            <Route path="/contabilidad/catalogo" element={<CatalogoCuentasPage />} />
            <Route path="/contabilidad/balanza" element={<ReporteViewer reportId="balanza"><BalanzaPage /></ReporteViewer>} />
            <Route path="/contabilidad/razones-financieras" element={<RazonesFinancierasPage />} />
            <Route path="/contabilidad/calculadora-financiera" element={<CalculadoraFinancieraPage />} />
            <Route path="/contabilidad/activos-fijos" element={<ActivosFijosPage />} />
            <Route path="/contabilidad/plantillas" element={<PlantillasPage />} />
            <Route path="/contabilidad/cierre" element={<CierreHubPage />} />
            <Route path="/contabilidad/cambios-capital" element={<ReporteViewer reportId="cambios-capital"><EquityChangesPage /></ReporteViewer>} />
            <Route path="/contabilidad/diagnostico-cierre" element={<Navigate to="/contabilidad/cierre?tab=diagnostico" replace />} />
            <Route path="/contabilidad/estado-resultados" element={<ReporteViewer reportId="estado-resultados"><EstadoResultadosPage /></ReporteViewer>} />
            <Route path="/contabilidad/balance-general" element={<ReporteViewer reportId="balance-general"><BalanceGeneralPage /></ReporteViewer>} />

            <Route path="/open-banking" element={<OpenBankingPage />} />
            <Route path="/contabilidad/apertura" element={<AperturaPage />} />
                <Route path="/cobranza" element={<Navigate to="/cartera?tab=cxc" replace />} />
        <Route path="/cobranza/registro" element={<SalesReceiptsPage />} />
        <Route path="/cobranza/pue" element={<CobrosPuePage />} />
        <Route path="/cobranza/ppd" element={<PagosPpdHubPage />} />
        <Route path="/cobranza/ppd/:collectionId" element={<CobroDetallePage />} />
            <Route path="/proveedores" element={<ProveedoresHubPage />} />
            <Route path="/cartera" element={<CarteraHubPage />} />
                <Route path="/compras/repse" element={<RepsePage/>}/>

                {/* Revisión fiscal: conceptos persistidos, hallazgos y revisiones auditables */}
                <Route path="/revision" element={<Navigate to="/contabilidad/cierre?tab=revision" replace />} />
            <Route path="/nomina" element={<NominaPage />} />
            <Route path="/nomina/calculadora" element={<CalculadoraNominaPage />} />
            <Route path="/nomina/chekador" element={<NominaChekadorPage />} />
            <Route path="/nomina/imss" element={<ImssPage />} />
            <Route path="/nomina/sua" element={<SuaPage />} />
            <Route path="/nomina/isr" element={<NominaIsrPage />} />
            <Route path="/personal" element={<PersonalPage />} />

                {/* Facturación: el flujo real de CFDI vive en la bandeja unificada */}
                <Route path="/facturacion" element={<Navigate to="/facturas" replace />} />
                <Route path="/gastos" element={<GastosPage />} />
              <Route path="/inventarios" element={<InventariosPage />} />
              <Route path="/declaraciones" element={<DeclaracionesPage />} />
            <Route path="/informes" element={<Navigate to="/facturas?tab=recibidas" replace />} />
            <Route path="/reportes/cfdi-emitidos" element={<Navigate to="/facturas?tab=emitidas" replace />} />
            <Route path="/reportes/cfdi-recibidos" element={<Navigate to="/facturas?tab=recibidas" replace />} />
            <Route path="/reportes/cfdi-correcciones" element={<ExpedientesCorreccionPage />} />
            <Route path="/reportes/libro" element={<ReporteViewer reportId="libro"><LibroPage /></ReporteViewer>} />
            <Route path="/reportes/cfdi-retenciones" element={<ReporteViewer reportId="cfdi-retenciones"><CfdiRetencionesPage /></ReporteViewer>} />
            <Route path="/flujo-efectivo" element={<ReporteViewer reportId="flujo-efectivo"><FlujoEfectivoPage /></ReporteViewer>} />
            <Route path="/facturas" element={<FacturasPage />} />
            <Route path="/bandeja-cfdi" element={<Navigate to="/facturas" replace />} />
            <Route path="/bandeja-inteligente" element={<Navigate to="/contabilidad/bandeja-inteligente" replace />} />
            <Route path="/contabilidad/bandeja-inteligente" element={<BandejaInteligentePage />} />
            <Route path="/paquete-mensual" element={<Navigate to="/contabilidad/cierre?tab=paquete" replace />} />
            <Route path="/centro-operaciones" element={<Navigate to="/?tab=empresas" replace />} />
            <Route path="/rep" element={<Navigate to="/cobranza/ppd?tab=monitor" replace />} />
            <Route path="/rep/cobros" element={<Navigate to="/cobranza/ppd?tab=complementos" replace />} />
            <Route path="/fiscal/carta-porte" element={<CartaPortePage />} />
              <Route path="/obligaciones" element={<ObligacionesPage />} />
              <Route path="/calendario" element={<CalendarioPage />} />
                <Route path="/inteligencia" element={<Navigate to="/?tab=inteligencia" replace />} />
                <Route
                  path="/configuracion/conexiones"
                  element={<SatSetupPage />}
                />
                <Route path="/configuracion/conexiones/ciec" element={<CiecConnectionPage/>}/>
                <Route path="/configuracion/modelo-fiscal" element={<ModeloFiscalPage />} />
            <Route path="/configuracion/certificados" element={<CertificadosPage />} />
            <Route path="/configuracion/auditoria" element={<AuditoriaPage />} />
            <Route path="/configuracion/salud" element={<SaludPage />} />
            <Route path="/configuracion/importacion" element={<ImportacionDatosPage />} />
            <Route path="/configuracion/cuentas-por-defecto" element={<CuentasPorDefectoPage />} />
            <Route path="/contabilidad/cierre-mensual" element={<Navigate to="/contabilidad/cierre?tab=guiado" replace />} />
            <Route path="/configuracion/copiar-catalogo" element={<Navigate to="/contabilidad/catalogo" replace />} />
            <Route path="/configuracion/monitoreo" element={<MonitoreoPage />} />
            <Route path="/configuracion/seguridad" element={<SeguridadPage />} />
            <Route path="/configuracion/permisos" element={<PermisosPage />} />
            <Route path="/configuracion/tipos-cambio" element={<TiposCambioPage />} />
            <Route path="*" element={<NotFoundPage />} />
              </Route>
              </Route>
              </Route>
            </Route>

          </Routes>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  );
}




