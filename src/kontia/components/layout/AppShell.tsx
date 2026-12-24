// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useQuery } from '@tanstack/react-query';
import { loadSatSetup } from '../../services/satOnboarding';
import { REPORTES } from '../../services/reportes/reportRegistry';
import { Suspense, useEffect, useRef, useState } from 'react';
import { ErrorBoundary } from '../ErrorBoundary';
import { LoadingState } from '../ui/loading';
import { Link, Outlet, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { normalizarEstadoSuscripcion } from '../../lib/subscriptionPolicy';
import { useAuth } from '../../contexts/AuthContext';
import { useActiveEntity } from '../../hooks/useActiveEntity';
import { OrganizationSwitcher } from '../OrganizationSwitcher';
import { EntitySwitcher } from './EntitySwitcher';
import { NotificacionesVencimientos } from './NotificacionesVencimientos';
import { NotificacionesExpedientes } from './NotificacionesExpedientes';
import { SyncSatIndicator } from '../SyncSatIndicator';
import { SupabaseHealthBadge } from './SupabaseHealthBadge';
import { NavIcon } from './NavIcon';
import { iniciarMonitoreo } from '../../services/monitoreoClient';
import { moduloDeRuta } from '../../services/permisos';
import {
  buscarEntidadesPorTexto,
  buscarModulosYSubmodulos,
} from '../../lib/navegacionOperativa';
import { FlujoDiarioBar } from './FlujoDiarioBar';

import {
  Search,
  Menu,
  X,
  ChevronDown,
  ChevronRight,
  LogOut,
  Command,
  Layers3,
  AlertTriangle,
  Star,
} from 'lucide-react';

function readModulePaths(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === 'string') : [];
  } catch {
    return [];
  }
}

function saveModulePaths(key: string, paths: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(paths));
  } catch {
    // Navigation remains available when browser storage is disabled.
  }
}

function ModuleShortcuts({ scope, items, current, renderLink }: {
  scope: string;
  items: NavItem[];
  current: NavItem | undefined;
  renderLink: (item: NavItem) => React.ReactNode;
}) {
  const favoritesKey = `${scope}:favorites`;
  const [favorites, setFavorites] = useState(() => readModulePaths(favoritesKey));
  const path = current?.to;

  useEffect(() => saveModulePaths(favoritesKey, favorites), [favoritesKey, favorites]);

  const links = (paths: string[]) => paths.flatMap((item) => {
    const match = items.find((candidate) => candidate.to === item);
    return match ? [renderLink(match)] : [];
  });
  const favoriteLinks = links(favorites);
  const isFavorite = path ? favorites.includes(path) : false;

  const guardarActual = current ? (
    <button type="button" aria-pressed={isFavorite} className="workspace-nav-link w-full text-left"
      onClick={() => setFavorites((previous) => isFavorite ? previous.filter((item) => item !== current.to) : [...previous, current.to])}>
      <Star size={16} fill={isFavorite ? 'currentColor' : 'none'} aria-hidden="true" />
      {isFavorite ? 'Quitar de favoritos' : 'Guardar módulo actual'}
    </button>
  ) : null;

  return (
    <div className="mb-2 border-b border-outline-variant pb-2">
      {favoriteLinks.length > 0 ? (
        <details className="workspace-section" open>
          <summary><span>Favoritos</span><ChevronDown size={14} /></summary>
          <div>
            {favoriteLinks}
            {guardarActual}
          </div>
        </details>
      ) : (
        guardarActual
      )}
    </div>
  );
}

interface NavItem {
  to: string;
  label: string;
  icon: string;
  /** Términos alternativos para el buscador (p. ej. «facturación» → Facturas). */
  aliases?: string[];
}

/**
 * Navegación principal — 4 grupos operativos.
 * Todas las rutas secundarias siguen disponibles por URL y desde el buscador (Ctrl/Cmd+K).
 */
const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Operación diaria',
    items: [
      { to: '/', label: 'Inicio', icon: 'home', aliases: ['resumen', 'centro de operaciones', 'inteligencia de negocio', 'inteligencia', 'panel'] },
      { to: '/facturas', label: 'Facturas y CFDI', icon: 'inbox', aliases: ['facturación', 'facturacion', 'facturas', 'bandeja', 'comprobantes', 'cfdi', 'ventas', 'emitidas', 'recibidas', 'canceladas'] },
      { to: '/cobranza/ppd', label: 'Pagos PPD y REP', icon: 'receipt_long', aliases: ['ppd', 'rep', 'complementos de pago', 'cobros ppd', 'seguimiento rep', 'monitor rep'] },
      { to: '/gastos', label: 'Gastos y viáticos', icon: 'description', aliases: ['gastos', 'viáticos', 'viaticos', 'colaboradores', 'lisr', 'topes'] },
      { to: '/nomina', label: 'Nómina', icon: 'groups', aliases: ['nómina', 'nomina', 'chekador', 'imss', 'infonavit', 'directorio de empleados', 'empleados', 'personal', 'asistencia', 'sua', 'idse', 'dispersión', 'dispersion'] },
    ],
  },
  {
    title: 'Bancos y tesorería',
    items: [
      { to: '/cuentas', label: 'Cuentas bancarias', icon: 'account_balance_wallet', aliases: ['cuentas', 'cuentas y extractos', 'extractos', 'bancos', 'open banking'] },
      { to: '/conciliacion', label: 'Conciliación bancaria', icon: 'account_balance', aliases: ['conciliación', 'conciliacion', 'movimiento vs cfdi'] },
      { to: '/cartera', label: 'Clientes y cobranza', icon: 'groups', aliases: ['cartera', 'clientes', 'cobranza', 'cuentas por cobrar', 'cxc', 'antigüedad', 'antiguedad', 'cobranza por lote'] },
      { to: '/proveedores', label: 'Proveedores y pagos', icon: 'verified_user', aliases: ['proveedores', 'cuentas por pagar', 'cxp', 'payment run', 'pago masivo', 'aprobación de pagos', 'cuentas de proveedor', 'repse', 'extranjero'] },
    ],
  },
  {
    title: 'Contabilidad e impuestos',
    items: [
      { to: '/contabilidad/electronica', label: 'Pólizas y Anexo 24', icon: 'menu_book', aliases: ['pólizas', 'polizas', 'bandeja inteligente', 'dfn', 'clasificación', 'clasificacion', 'reglas', 'contpaqi', 'coi', 'anexo 24', 'contabilidad electrónica'] },
      { to: '/contabilidad/catalogo', label: 'Catálogo de cuentas', icon: 'account_tree', aliases: ['catálogo', 'catalogo', 'chart of accounts', 'cuentas contables', 'saldos iniciales', 'apertura', 'activos fijos', 'agrupadores sat'] },
      { to: '/contabilidad/cierre', label: 'Cierre y balanza', icon: 'event', aliases: ['cierre', 'cierre mensual', 'balanza', 'balanza de comprobación', 'diagnóstico de cierre', 'periodos y cierres', 'paquete mensual', 'estado de resultados', 'balance general'] },
      { to: '/calculo-601', label: 'Impuestos (ISR/IVA)', icon: 'calculate', aliases: ['impuestos', 'isr', 'iva', 'cálculo 601', 'calculo 601', 'diot', 'declaraciones', 'papeles de trabajo'] },
      { to: '/reportes', label: 'Reportes y SAT', icon: 'assessment', aliases: ['reportes', 'informes', 'obligaciones sat', 'calendario fiscal', 'cumplimiento', 'expedientes fiscales', 'opinión de cumplimiento', 'carta porte'] },
    ],
  },
  {
    title: 'Configuración',
    items: [
      { to: '/configuracion/empresas', label: 'Empresas y RFC', icon: 'business', aliases: ['empresas', 'rfc', 'clientes', 'tipos de cambio'] },
      { to: '/configuracion/conexiones', label: 'Conexión SAT', icon: 'hub', aliases: ['conexiones sat', 'ciec', 'fiel', 'certificados', 'credenciales'] },
      { to: '/configuracion/permisos', label: 'Usuarios y permisos', icon: 'admin_panel_settings', aliases: ['usuarios', 'permisos', 'roles', 'auditoría', 'auditoria'] },
      { to: '/configuracion/importacion', label: 'Importar y seguridad', icon: 'upload_file', aliases: ['importar', 'importación', 'migrar', 'seguridad', 'mfa', '2fa'] },
    ],
  },
];

const ALL_ITEMS = NAV_SECTIONS.flatMap((section) => section.items);

export function AppShell() {
  const { user, activeOrganization, activeLegalEntityId, setActiveLegalEntity, activeRole, membershipsError, signOut, canView } = useAuth();
  const { entities: empresasActivas, entityId: empresaActiva, setEntityId: setEmpresaActiva } = useActiveEntity(activeOrganization?.id ?? null);
  const demoStatus = useQuery({
    queryKey: ['sat-onboarding', activeOrganization?.id],
    enabled: !!activeOrganization?.id,
    queryFn: ({ signal }) => loadSatSetup(activeOrganization!.id, signal),
    retry: false,
    staleTime: 60000,
  });
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [seccionesAbiertas, setSeccionesAbiertas] = useState<Record<string, boolean>>({
    'Operación diaria': true,
    'Bancos y tesorería': true,
    'Contabilidad e impuestos': true,
    Configuración: false,
  });
  const searchRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    setMobileOpen(false);
    setSearch('');
  }, [activeOrganization?.id]);
  useEffect(() => {
    if (activeOrganization?.id) iniciarMonitoreo(activeOrganization.id);
  }, [activeOrganization?.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === 'Escape') {
        setMobileOpen(false);
        setSearch('');
        menuRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!mobileOpen) return;
    sidebarRef.current?.querySelector<HTMLElement>('button, a')?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [mobileOpen]);

  const canNavigate = (item: NavItem) => {
    const report = REPORTES.find((r) => r.ruta === item.to);
    if (report) return report.roles.includes(activeRole as never);
    if (
      [
        '/contabilidad/diagnostico-cierre',
        '/contabilidad/electronica',
        '/polizas',
        '/contabilidad/cierre',
        '/contabilidad/apertura',
        '/clasificacion',
        '/calculo-601',
        '/revision',
      ].includes(item.to)
    )
      return ['owner', 'admin', 'accountant'].includes(activeRole ?? '');
    return Boolean(activeRole);
  };

  const allItems = ALL_ITEMS.filter(canNavigate).filter(
    (item, index, items) => items.findIndex((x) => x.to === item.to) === index
  );
  const current = allItems.find((i) => i.to === location.pathname);
  const esDetallePago = /^\/cobranza\/ppd\/[^/]+$/.test(location.pathname);
  const esAltaCliente = location.pathname === '/clientes/nuevo';
  const esConfigCliente = /^\/clientes\/[^/]+\/configuracion$/.test(location.pathname);
  const etiquetaSecundaria: Record<string, { section: string; label: string }> = {
    '/nomina/chekador': { section: 'Operación diaria', label: 'Chekador' },
    '/nomina/imss': { section: 'Operación diaria', label: 'IMSS e INFONAVIT' },
    '/nomina/calculadora': { section: 'Operación diaria', label: 'Calculadora de nómina' },
    '/nomina/sua': { section: 'Operación diaria', label: 'SUA e IDSE' },
    '/personal': { section: 'Operación diaria', label: 'Personal y asistencia' },
    '/compras/payment-run': { section: 'Bancos y tesorería', label: 'Pago masivo' },
    '/compras/extranjero': { section: 'Bancos y tesorería', label: 'Compras en el extranjero' },
    '/contabilidad/bandeja-inteligente': { section: 'Contabilidad e impuestos', label: 'Bandeja inteligente' },
    '/contabilidad/balanza': { section: 'Contabilidad e impuestos', label: 'Balanza' },
    '/contabilidad/activos-fijos': { section: 'Contabilidad e impuestos', label: 'Activos fijos' },
    '/contabilidad/apertura': { section: 'Contabilidad e impuestos', label: 'Saldos iniciales' },
    '/declaraciones': { section: 'Contabilidad e impuestos', label: 'DIOT y declaraciones' },
    '/obligaciones': { section: 'Contabilidad e impuestos', label: 'Obligaciones SAT' },
    '/fiscal/carta-porte': { section: 'Contabilidad e impuestos', label: 'Carta Porte 3.1' },
    '/configuracion/seguridad': { section: 'Configuración', label: 'Seguridad y MFA' },
  };
  const secundaria = etiquetaSecundaria[location.pathname];
  const currentSection =
    NAV_SECTIONS.find((s) => s.items.some((i) => i.to === location.pathname))?.title ??
    secundaria?.section ??
    (esDetallePago || esAltaCliente || esConfigCliente
      ? 'Bancos y tesorería'
      : 'Espacio de trabajo');
  const currentLabel =
    current?.label ??
    (esAltaCliente
      ? 'Alta de cliente'
      : esConfigCliente
        ? 'Configuración del cliente'
        : esDetallePago
          ? 'Detalle del pago'
          : secundaria?.label ?? 'Detalle');
  const tieneAccesoContable = ['owner', 'admin', 'accountant'].includes(activeRole ?? '');
  const matches = buscarModulosYSubmodulos(search, allItems, tieneAccesoContable);
  const matchedEntities = buscarEntidadesPorTexto(search, empresasActivas);
  const entidadActivaId = activeLegalEntityId ?? empresaActiva ?? '';
  const entidadActivaObj =
    empresasActivas.find((e) => e.id === entidadActivaId) ?? empresasActivas[0] ?? null;
  const displayName =
    (user?.user_metadata?.full_name as string | undefined) ?? user?.email ?? 'Usuario';

  const navLink = (item: NavItem) =>
    !canNavigate(item) ? null : (
      <NavLink
        key={item.to}
        to={item.to}
        end
        onClick={() => {
          setMobileOpen(false);
          setSearch('');
        }}
        className={({ isActive }) => `workspace-nav-link ${isActive ? 'is-active' : ''}`}
      >
        <NavIcon nombre={item.icon} />
        <span className="truncate">{item.label}</span>
        <span className="active-dot" aria-hidden="true" />
      </NavLink>
    );

  return (
    <div className="kontia-workspace">
      {mobileOpen && (
        <button
          aria-label="Cerrar navegación"
          className="workspace-overlay lg:hidden"
          onClick={() => {
            setMobileOpen(false);
            menuRef.current?.focus();
          }}
        />
      )}
      <aside
        ref={sidebarRef}
        onKeyDown={(e) => {
          if (!mobileOpen || e.key !== 'Tab') return;
          const nodes = Array.from(
            sidebarRef.current?.querySelectorAll<HTMLElement>(
              'a, button, summary, input, select, textarea'
            ) ?? []
          ).filter((el) => el.getClientRects().length > 0 && !el.hasAttribute('disabled'));
          const first = nodes[0];
          const last = nodes[nodes.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }}
        id="workspace-navigation"
        aria-label="Navegación principal"
        className={`workspace-sidebar ${mobileOpen ? 'is-open' : ''}`}
      >
        <div className="workspace-brand">
          <div className="workspace-mark">
            <Layers3 size={21} />
          </div>
          <div>
            <strong>
              kontia<span>.</span>
            </strong>
            <small>ERP &amp; CONTABILIDAD</small>
          </div>
          <button
            className="ml-auto lg:hidden"
            aria-label="Cerrar menú"
            onClick={() => {
              setMobileOpen(false);
              menuRef.current?.focus();
            }}
          >
            <X size={20} />
          </button>
        </div>
        <div className="workspace-organization">
          <OrganizationSwitcher />
        </div>
        {membershipsError && (
          <p
            className="mx-3 mb-3 rounded-lg border border-error/25 bg-error-container p-3 font-body-sm text-on-error-container"
            role="alert"
          >
            No se pudieron cargar tus organizaciones: {membershipsError}
          </p>
        )}
        <nav className="workspace-navigation">
          {user && activeOrganization && (
            <ModuleShortcuts
              key={`${user.id}:${activeOrganization.id}`}
              scope={`kontia:modules:${user.id}:${activeOrganization.id}`}
              items={allItems}
              current={current}
              renderLink={navLink}
            />
          )}
          {NAV_SECTIONS.filter((s) => s.items.some(canNavigate)).map((section) => {
            const isActiveSection = section.items.some((i) => i.to === location.pathname);
            const onlySection = section.items.length <= 2 && section.title === 'Operación';
            if (onlySection)
              return (
                <div key={section.title} className="workspace-section pt-1">
                  {section.items.map(navLink)}
                </div>
              );
            return (
              <details
                key={section.title}
                open={Boolean(seccionesAbiertas[section.title]) || isActiveSection}
                onToggle={(e) => {
                  const abierto = e.currentTarget.open;
                  setSeccionesAbiertas((prev) =>
                    prev[section.title] === abierto ? prev : { ...prev, [section.title]: abierto },
                  );
                }}
                className="workspace-section"
              >
                <summary>
                  <span>{section.title}</span>
                  <ChevronDown size={14} />
                </summary>
                <div>{section.items.map(navLink)}</div>
              </details>
            );
          })}
        </nav>
        <div className="workspace-sidebar-footer">
          <span className="workspace-role">
            {(
              {
                owner: 'Propietario',
                admin: 'Administrador',
                accountant: 'Contabilidad',
                treasury: 'Tesorería',
                viewer: 'Consulta',
              } as Record<string, string>
            )[activeRole ?? ''] ?? 'Sin rol'}
          </span>
          <button
            aria-label="Cerrar sesión"
            title="Cerrar sesión"
            onClick={async () => {
              await signOut();
              navigate('/login');
            }}
          >
            <LogOut size={17} />
          </button>
        </div>
      </aside>
      <div className="workspace-body">
        <a className="workspace-skip" href="#workspace-content">
          Saltar al contenido
        </a>
        <header className="workspace-header">
          <button
            ref={menuRef}
            aria-label="Abrir navegación"
            aria-expanded={mobileOpen}
            aria-controls="workspace-navigation"
            className="lg:hidden"
            onClick={() => setMobileOpen((v) => !v)}
          >
            <Menu size={21} />
          </button>
          <div className="workspace-breadcrumb">
            <span>{currentSection}</span>
            <ChevronRight size={13} aria-hidden="true" />
            <strong>{currentLabel}</strong>
          </div>
          <div className="workspace-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={searchRef}
              aria-label="Buscar módulo o RFC"
              type="search"
              placeholder="Buscar módulo o RFC…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (matches[0]) {
                    navigate(matches[0].to);
                    setSearch('');
                  } else if (matchedEntities[0]) {
                    setEmpresaActiva(matchedEntities[0].id);
                    setActiveLegalEntity(matchedEntities[0].id);
                    setSearch('');
                  }
                }
              }}
            />
            <kbd>
              <Command size={11} /> K
            </kbd>
            {search.trim() && (
              <div className="workspace-search-results" aria-label="Resultados de módulos y RFC">
                {matchedEntities.length > 0 && (
                  <div className="mb-1 border-b border-outline-variant/70 pb-1">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-on-surface-variant">
                      Cambiar cliente (RFC)
                    </div>
                    {matchedEntities.map((ent) => (
                      <button
                        key={ent.id}
                        type="button"
                        onClick={() => {
                          setEmpresaActiva(ent.id);
                          setActiveLegalEntity(ent.id);
                          setSearch('');
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2.5 py-2 text-left text-[12.5px] text-on-surface hover:bg-secondary-container hover:text-primary"
                      >
                        <span className="truncate font-medium">
                          {ent.legal_name ?? ent.rfc}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-on-surface-variant">
                          {ent.rfc}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {matches.length > 0 ? (
                  matches.map((item) => (
                    <NavLink key={item.to} to={item.to} onClick={() => setSearch('')}>
                      <span className="truncate">{item.label}</span>
                      <span className="shrink-0 text-[10.5px] text-on-surface-variant">{item.grupo}</span>
                    </NavLink>
                  ))
                ) : matchedEntities.length === 0 ? (
                  <p>No hay módulos ni clientes con ese criterio.</p>
                ) : null}
              </div>
            )}
          </div>
          <SupabaseHealthBadge />
          <SyncSatIndicator />
          <NotificacionesExpedientes />
          <NotificacionesVencimientos />
          {empresasActivas.length > 0 && (
            <label className="workspace-entity" title="Empresa activa — RFC del contribuyente sobre el que trabajas">
              <Layers3 size={14} aria-hidden="true" />
              <select
                aria-label="Empresa activa (RFC)"
                value={activeLegalEntityId ?? empresaActiva ?? ''}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setEmpresaActiva(nextId);
                  setActiveLegalEntity(nextId);
                }}
              >
                {empresasActivas.map((e) => (
                  <option key={e.id} value={e.id}>{e.legal_name} · {e.rfc}</option>
                ))}
              </select>
            </label>
          )}
          <div className="workspace-user" title={displayName}>
            <div className="hidden xl:block">
              <strong>{displayName}</strong>
              <span>{activeOrganization?.name ?? 'Sin organización'}</span>
            </div>
            <span className="workspace-avatar">{displayName.charAt(0).toUpperCase()}</span>
          </div>
        </header>
        <main id="workspace-content" tabIndex={-1} className="workspace-content">
          {(() => {
            const subStatus = demoStatus.data?.window?.subscription_status
              ? normalizarEstadoSuscripcion(demoStatus.data.window.subscription_status, demoStatus.data.window.configured)
              : null;
            if (subStatus === 'suspended' || subStatus === 'cancelled') {
              return (
                <aside
                  role="alert"
                  className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2.5 font-body-sm text-rose-900"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>
                      <strong className="font-semibold">
                        {subStatus === 'cancelled' ? 'Suscripción cancelada' : 'Suscripción suspendida por pago pendiente'}
                      </strong>{' '}
                      · La exportación y consulta de paquetes históricos permanece disponible conforme a la Cláusula 12; las nuevas altas y módulos operativos requieren regularización.
                    </span>
                  </div>
                  <Link to="/configuracion/plan" className="font-semibold underline whitespace-nowrap">
                    Ver plan y pago SPEI
                  </Link>
                </aside>
              );
            }
            if (subStatus === 'past_due') {
              return (
                <aside
                  role="status"
                  className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 font-body-sm text-amber-900"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>
                      <strong className="font-semibold">Mensualidad vencida</strong> · Realiza tu transferencia SPEI para evitar interrupciones en el acceso operativo.
                    </span>
                  </div>
                  <Link to="/configuracion/plan" className="font-semibold underline whitespace-nowrap">
                    Consultar planes
                  </Link>
                </aside>
              );
            }
            return null;
          })()}
          {demoStatus.data?.demo_mode === true && (
            <aside
              role="status"
              className="mb-4 flex items-start gap-2 rounded-lg border border-warning/25 bg-warning-container px-3 py-2.5 font-body-sm text-on-warning-container"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                <strong className="font-semibold">DEMOSTRACIÓN</strong> · Entorno de pruebas. El
                acceso no acredita conexión SAT ni validez fiscal de los documentos.
              </span>
            </aside>
          )}
          <FlujoDiarioBar
            entidadActiva={entidadActivaObj}
            totalEmpresas={empresasActivas.length}
          />
          <ErrorBoundary nombre="este módulo">
            <Suspense fallback={<LoadingState label="Cargando módulo…" />}>
              <Outlet key={`${activeOrganization?.id ?? 'sin-organizacion'}:${activeLegalEntityId ?? 'sin-entidad'}`} />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
