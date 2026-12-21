// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Contexto de autenticación y multi-tenant
 * ---------------------------------------------------------------------------
 * Resuelve la sesión de Supabase Auth y las membresías del usuario para
 * determinar la organización activa. La organización elegida se persiste en
 * localStorage para sobrevivir recargas.
 *
 * IMPORTANTE: el `select` de membresías NO pide `email` ni `full_name` porque la
 * tabla real no tiene esas columnas; pedirlas devuelve HTTP 400. Los datos de
 * presentación del usuario salen de `auth.users` (user.email / user_metadata).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, supabaseConfig } from '../lib/supabase';
import { getActiveLegalEntityId, setActiveLegalEntityIdGlobal } from '../lib/activeEntity';
import type { Membership, Organization, PlanTier, UserRole, MembershipStatus } from '../types/auth';
import { cargarPermisosMiembro, cargarPermisosEntidad, permisosEfectivos, type PermisoModulo, type PermisoEntidad } from '../services/permisos';

export interface LegalEntityOption {
  id: string;
  legal_name: string;
  rfc: string | null;
}

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  memberships: Membership[];
  activeOrganization: Organization | null;
  /** Entidades legales de la organización activa. */
  legalEntities: LegalEntityOption[];
  /** Entidad legal compartida por todos los módulos. */
  activeLegalEntity: LegalEntityOption | null;
  activeLegalEntityId: string | null;
  setActiveLegalEntity: (entityId: string) => void;
  /** Rol del usuario en la organización activa. */
  activeRole: UserRole | null;
  loading: boolean;
  /** Error de configuración de Supabase (variables de entorno faltantes). */
  configError: string | null;
  /** Error al cargar membresías (RLS sin aplicar, red, etc.). */
  membershipsError: string | null;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUp: (email: string, password: string) => Promise<{ error: Error | null }>;
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  /** true si el usuario tiene factor verificado y la sesión sigue en AAL1. */
  mfaRequired: boolean;
  refreshMfa: () => Promise<void>;
  canView: (module: string) => boolean;
  canEdit: (module: string) => boolean;
  canAccessEntity: (entityId: string, edit?: boolean) => boolean;
  isKontiaAdmin: boolean;
  switchOrganization: (orgId: string) => void;
  refreshMemberships: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const ACTIVE_ORG_KEY = 'kontia_active_org';
const ACTIVE_ENTITY_KEY = 'kontia_active_entity';

interface MembershipRow {
  id: string;
  organization_id: string;
  user_id: string;
  role: string;
  status: string;
  created_at: string;
  organization: {
    id: string;
    name: string;
    plan_tier: string;
    created_at: string;
  } | null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const membershipRequestId=useRef(0);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [activeOrganization, setActiveOrganization] = useState<Organization | null>(null);
  const [legalEntities, setLegalEntities] = useState<LegalEntityOption[]>([]);
  const [activeLegalEntityId, setActiveLegalEntityIdState] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<UserRole | null>(null);
  const [loading, setLoading] = useState(true);
  const [membershipsError, setMembershipsError] = useState<string | null>(null);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [activeMembershipId, setActiveMembershipId] = useState<string | null>(null);
  const [customPermissions, setCustomPermissions] = useState<PermisoModulo[]>([]);
  const [customEntityPermissions, setCustomEntityPermissions] = useState<PermisoEntidad[]>([]);
  const configError = supabaseConfig.isConfigured
    ? null
    : `Faltan variables de entorno: ${supabaseConfig.missing.join(', ')}`;

  const refreshMfa = useCallback(async () => {
    try {
      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (error || !data) return;
      setMfaRequired(data.nextLevel === 'aal2' && data.currentLevel !== 'aal2');
    } catch {
      // Mantiene el estado actual ante errores transitorios de red.
    }
  }, []);

  const applyActiveOrganization = useCallback((list: Membership[]) => {
    if (list.length === 0) {
      setActiveOrganization(null);
      setActiveRole(null);
      setActiveMembershipId(null);
      return;
    }
    const savedOrgId = localStorage.getItem(ACTIVE_ORG_KEY);
    const chosen = list.find((m) => m.organization_id === savedOrgId) ?? list[0];
    setActiveOrganization(chosen.organization);
    setActiveRole(chosen.role);
    setActiveMembershipId(chosen.id);
    localStorage.setItem(ACTIVE_ORG_KEY, chosen.organization_id);
  }, []);

  // Entidad legal activa: una sola para todos los módulos. Antes cada módulo
  // elegía "la primera" con su propio orden (created_at, rfc, id), por eso la
  // misma organización mostraba RFC distintos al cambiar de pantalla.
  useEffect(() => {
    let vivo = true;
    setLegalEntities([]);
    setActiveLegalEntityIdState(null);
    setActiveLegalEntityIdGlobal(null);
    if (!activeOrganization?.id) return;
    void supabase
      .from('legal_entities')
      .select('id, legal_name, rfc')
      .eq('organization_id', activeOrganization.id)
      .order('legal_name', { ascending: true })
      .then(({ data, error }) => {
        if (!vivo) return;
        if (error) {
          setLegalEntities([]);
          return;
        }
        const lista: LegalEntityOption[] = (data ?? []).map((e) => ({
          id: String(e.id),
          legal_name: String(e.legal_name ?? ''),
          rfc: e.rfc ? String(e.rfc) : null,
        }));
        setLegalEntities(lista);
        const clave = ACTIVE_ENTITY_KEY + ':' + activeOrganization.id;
        const claveShell = 'kontia:activeEntity:' + activeOrganization.id;
        const globalActiva = getActiveLegalEntityId();
        const guardada = localStorage.getItem(claveShell) ?? localStorage.getItem(clave);
        const elegida =
          (globalActiva ? lista.find((e) => e.id === globalActiva) : undefined) ??
          lista.find((e) => e.id === guardada) ??
          lista[0] ??
          null;
        setActiveLegalEntityIdState(elegida?.id ?? null);
        setActiveLegalEntityIdGlobal(elegida?.id ?? null);
        if (elegida) {
          localStorage.setItem(clave, elegida.id);
          localStorage.setItem(claveShell, elegida.id);
        }
      });
    const onActiveEntityChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ orgId?: string; entityId?: string }>).detail;
      if (detail?.orgId !== activeOrganization.id || !detail.entityId) return;
      setActiveLegalEntityIdState(detail.entityId);
      setActiveLegalEntityIdGlobal(detail.entityId);
      localStorage.setItem(ACTIVE_ENTITY_KEY + ':' + activeOrganization.id, detail.entityId);
      localStorage.setItem('kontia:activeEntity:' + activeOrganization.id, detail.entityId);
    };
    window.addEventListener('kontia:active-entity-changed', onActiveEntityChanged);
    return () => {
      vivo = false;
      window.removeEventListener('kontia:active-entity-changed', onActiveEntityChanged);
    };
  }, [activeOrganization?.id]);

  useEffect(() => {
    let vivo = true;
    setCustomPermissions([]); setCustomEntityPermissions([]);
    if (!activeOrganization?.id || !activeMembershipId) return;
    void Promise.all([cargarPermisosMiembro(activeOrganization.id, activeMembershipId), cargarPermisosEntidad(activeOrganization.id, activeMembershipId)]).then(([rows, ents]) => { if (vivo) { setCustomPermissions(rows); setCustomEntityPermissions(ents); } }).catch(() => { if (vivo) { setCustomPermissions([]); setCustomEntityPermissions([]); } });
    return () => { vivo = false; };
  }, [activeOrganization?.id, activeMembershipId]);

  const permisos = useMemo(() => permisosEfectivos(activeRole ?? 'viewer', customPermissions), [activeRole, customPermissions]);
  const canView = useCallback((module: string) => permisos[module]?.canView ?? false, [permisos]);
  const canEdit = useCallback((module: string) => permisos[module]?.canEdit ?? false, [permisos]);
  const isKontiaAdmin = Boolean((user?.app_metadata as { kontia_admin?: boolean } | undefined)?.kontia_admin);
  const canAccessEntity = useCallback((entityId: string, edit = false) => {
    const custom = customEntityPermissions.find((p) => p.legalEntityId === entityId);
    if (custom) return edit ? custom.canEdit : custom.canView;
    return edit ? ['owner','admin','accountant','treasury'].includes(activeRole ?? '') : Boolean(activeRole);
  }, [customEntityPermissions, activeRole]);


  const activeLegalEntity = useMemo(
    () => legalEntities.find((e) => e.id === activeLegalEntityId) ?? null,
    [legalEntities, activeLegalEntityId],
  );

  const setActiveLegalEntity = useCallback((entityId: string) => {
    if (!activeOrganization?.id) return;
    if (!legalEntities.some((e) => e.id === entityId)) return;
    const clave = ACTIVE_ENTITY_KEY + ':' + activeOrganization.id;
    const claveShell = 'kontia:activeEntity:' + activeOrganization.id;
    const cambioEstado = activeLegalEntityId !== entityId;
    const cambioStorage =
      localStorage.getItem(clave) !== entityId || localStorage.getItem(claveShell) !== entityId;
    setActiveLegalEntityIdState(entityId);
    setActiveLegalEntityIdGlobal(entityId);
    localStorage.setItem(clave, entityId);
    localStorage.setItem(claveShell, entityId);
    if (cambioEstado || cambioStorage) {
      window.dispatchEvent(new CustomEvent('kontia:active-entity-changed', { detail: { orgId: activeOrganization.id, entityId } }));
    }
  }, [activeOrganization?.id, activeLegalEntityId, legalEntities]);

  const loadMemberships = useCallback(async (userId: string) => {
    const requestId=++membershipRequestId.current;
    const { data, error } = await supabase
      .from('memberships')
      .select(`
        id,
        organization_id,
        user_id,
        role,
        status,
        created_at,
        organization:organizations (
          id,
          name,
          plan_tier,
          created_at
        )
      `)
      .eq('user_id', userId)
      .eq('status', 'active');

    if(requestId!==membershipRequestId.current)return;
    if (error) {
      setMembershipsError(
        `${error.message}${error.code === '42501' ? ' (faltan GRANT o políticas RLS: aplica supabase/migrations/0002_grants_and_rls.sql)' : ''}`
      );
      setMemberships([]);
      applyActiveOrganization([]);
      return;
    }

    setMembershipsError(null);

    const formatted: Membership[] = ((data ?? []) as unknown as MembershipRow[])
      .filter((row) => row.organization !== null)
      .map((row) => ({
        id: row.id,
        organization_id: row.organization_id,
        user_id: row.user_id,
        role: row.role as UserRole,
        status: row.status as MembershipStatus,
        created_at: row.created_at,
        organization: {
          id: row.organization!.id,
          name: row.organization!.name,
          plan_tier: row.organization!.plan_tier as PlanTier,
          created_at: row.organization!.created_at,
        },
      }));

    setMemberships(formatted);
    applyActiveOrganization(formatted);
  }, [applyActiveOrganization]);

  useEffect(() => {
    if (!supabaseConfig.isConfigured) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let latestAuthUserId:string|null|undefined;

    supabase.auth
      .getSession()
      .then(({ data: { session } }) => {
        if (cancelled) return;
        const userId=session?.user?.id??null;
        if(latestAuthUserId!==undefined&&latestAuthUserId!==userId)return;
        latestAuthUserId=userId;
        setSession(session);
        setUser(session?.user ?? null);
        if (session?.user) {
          void Promise.allSettled([loadMemberships(session.user.id), refreshMfa()]).finally(() => {
            if (!cancelled) setLoading(false);
          });
        } else {
          setMfaRequired(false);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (cancelled) return;
      latestAuthUserId=nextSession?.user?.id??null;
      setSession(nextSession);
      setUser(nextSession?.user ?? null);
      if (nextSession?.user) {
        // Supabase awaits this callback: defer DB calls so token refresh can finish.
        const userId=nextSession.user.id;
        setTimeout(()=>{if(!cancelled&&latestAuthUserId===userId)void Promise.allSettled([loadMemberships(userId),refreshMfa()]).finally(()=>{if(!cancelled&&latestAuthUserId===userId)setLoading(false);});},0);
      } else {
        membershipRequestId.current++;
        setLoading(false);
        setMfaRequired(false);
        setCustomPermissions([]);
        setCustomEntityPermissions([]);
        setMemberships([]);
        setMembershipsError(null);
        applyActiveOrganization([]);
      }
    });

    return () => {
      cancelled = true;
      membershipRequestId.current++;
      subscription.unsubscribe();
    };
  }, [loadMemberships, applyActiveOrganization, refreshMfa]);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error: error as Error | null };
  };

  const signUp = async (email: string, password: string) => {
    const { error } = await supabase.auth.signUp({ email, password });
    return { error: error as Error | null };
  };

  const signInWithGoogle = async () => {
    // Supabase exige que `redirectTo` esté allowlisted y, fuera de localhost,
    // que use HTTPS. Normalizamos por si algún host llega como http://.
    const redirect = new URL('/auth/callback', window.location.origin);
    if (redirect.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(redirect.hostname)) {
      redirect.protocol = 'https:';
    }
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: redirect.href },
    });
    return { error: error as Error | null };
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    localStorage.removeItem(ACTIVE_ORG_KEY);
    setMfaRequired(false);
    setCustomPermissions([]);
    setCustomEntityPermissions([]);
    setMembershipsError(null);
    setMemberships([]);
    setActiveOrganization(null);
    setActiveRole(null);
    setActiveMembershipId(null);
    setLegalEntities([]);
    setActiveLegalEntityIdState(null);
    setActiveLegalEntityIdGlobal(null);
  };

  const switchOrganization = (orgId: string) => {
    const match = memberships.find((m) => m.organization_id === orgId);
    if (match) {
      setActiveOrganization(match.organization);
      setActiveRole(match.role);
      setActiveMembershipId(match.id);
      localStorage.setItem(ACTIVE_ORG_KEY, orgId);
    }
  };

  const refreshMemberships = async () => {
    if (user) await loadMemberships(user.id);
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        memberships,
        activeOrganization,
        legalEntities,
        activeLegalEntity,
        activeLegalEntityId,
        setActiveLegalEntity,
        activeRole,
        loading,
        configError,
        membershipsError,
        signIn,
        signUp,
        signInWithGoogle,
        signOut,
      mfaRequired,
      refreshMfa,
      canView,
      canEdit,
      canAccessEntity,
      isKontiaAdmin,
        switchOrganization,
        refreshMemberships,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider');
  return ctx;
}
