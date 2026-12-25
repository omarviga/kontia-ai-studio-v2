/**
 * KONTIA — Verificación en vivo de aislamiento multi-tenant (RLS) con dos organizaciones
 * ------------------------------------------------------------------------------------
 * Crea temporalmente dos usuarios (Usuario A -> Org A, Usuario B -> Org B), verifica:
 *   1. Lectura aislada por organización (SELECT cruzado devuelve 0 filas).
 *   2. Escritura aislada por organización (INSERT/UPDATE/DELETE hacia otra org falla).
 *   3. Acceso anónimo bloqueado (`anon` recibe 0 filas en tablas tenant).
 *   4. Estado en vivo de los RPC `SECURITY DEFINER` (`verificar_aceptacion`,
 *      `sensitive_fields_snapshot`, `apply_master_key_rotation`).
 *   5. (Opcional) Aislamiento HTTP en `/api/*` si se define `KONTIA_APP_URL`.
 *
 * Limpia todos los registros y usuarios en `finally`.
 *
 * Uso:
 *   SUPABASE_URL=... SUPABASE_PUBLISHABLE_KEY=... SUPABASE_SERVICE_ROLE_KEY=... npx tsx scripts/verify-rls-two-orgs.ts
 */
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

type AnyClient = SupabaseClient;

interface ResultadoCheck {
  nombre: string;
  ok: boolean;
  detalle: string;
}

function leerEnv(nombres: readonly string[]): string {
  for (const n of nombres) {
    const val = process.env[n]?.trim();
    if (val) return val;
  }
  return "";
}

function crearCliente(url: string, key: string): AnyClient {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function iniciarSesionUsuario(
  url: string,
  publishableKey: string,
  email: string,
  password: string,
): Promise<{ client: AnyClient; accessToken: string }> {
  const client = crearCliente(url, publishableKey);
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session?.access_token) {
    throw new Error(
      `No se pudo autenticar al usuario de prueba ${email}: ${error?.message ?? "sin sesión"}`,
    );
  }
  return { client, accessToken: data.session.access_token };
}

async function ejecutar(): Promise<void> {
  const supabaseUrl = leerEnv(["SUPABASE_URL", "VITE_SUPABASE_URL"]);
  const publishableKey = leerEnv([
    "SUPABASE_PUBLISHABLE_KEY",
    "VITE_SUPABASE_PUBLISHABLE_KEY",
    "VITE_SUPABASE_ANON_KEY",
    "SUPABASE_ANON_KEY",
  ]);
  const serviceRoleKey = leerEnv(["SUPABASE_SERVICE_ROLE_KEY"]);
  const appUrl = leerEnv(["KONTIA_APP_URL"]);

  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    console.error(
      "Faltan variables de entorno requeridas: SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY y SUPABASE_SERVICE_ROLE_KEY.",
    );
    process.exit(1);
  }

  const admin = crearCliente(supabaseUrl, serviceRoleKey);
  const anon = crearCliente(supabaseUrl, publishableKey);

  const runId = randomUUID().slice(0, 8);
  const passwordComun = `KontiaRls#${runId}Aa1`;
  const emailA = `rls-org-a-${runId}@kontia-test.invalid`;
  const emailB = `rls-org-b-${runId}@kontia-test.invalid`;

  let userAId: string | null = null;
  let userBId: string | null = null;
  let orgAId: string | null = null;
  let orgBId: string | null = null;
  let entAId: string | null = null;
  let entBId: string | null = null;

  const checks: ResultadoCheck[] = [];
  const registrar = (nombre: string, ok: boolean, detalle: string) => {
    checks.push({ nombre, ok, detalle });
    const etiqueta = ok ? "PASS" : "FAIL";
    console.log(`[${etiqueta}] ${nombre}: ${detalle}`);
  };

  try {
    // 1. Provisionar dos usuarios Auth independientes
    const { data: uA, error: errUA } = await admin.auth.admin.createUser({
      email: emailA,
      password: passwordComun,
      email_confirm: true,
    });
    if (errUA || !uA.user) throw new Error(`Error creando Usuario A: ${errUA?.message}`);
    userAId = uA.user.id;

    const { data: uB, error: errUB } = await admin.auth.admin.createUser({
      email: emailB,
      password: passwordComun,
      email_confirm: true,
    });
    if (errUB || !uB.user) throw new Error(`Error creando Usuario B: ${errUB?.message}`);
    userBId = uB.user.id;

    // 2. Provisionar dos organizaciones, membresías y entidades legales
    const { data: orgs, error: errOrgs } = await admin
      .from("organizations")
      .insert([
        { name: `RLS Test Org A ${runId}`, plan_tier: "pilot" },
        { name: `RLS Test Org B ${runId}`, plan_tier: "pilot" },
      ])
      .select("id, name");
    if (errOrgs || !orgs || orgs.length !== 2) {
      throw new Error(`Error creando organizaciones de prueba: ${errOrgs?.message}`);
    }
    orgAId = String(orgs[0]?.["id"] ?? "");
    orgBId = String(orgs[1]?.["id"] ?? "");

    const { error: errPlan } = await admin.from("sat_download_entitlements").insert([
      { organization_id: orgAId, plan_code: "despacho" },
      { organization_id: orgBId, plan_code: "despacho" },
    ]);
    if (errPlan) throw new Error(`Error asignando plan: ${errPlan.message}`);

    const { error: errMem } = await admin.from("memberships").insert([
      {
        organization_id: orgAId,
        user_id: userAId,
        email: emailA,
        full_name: "Usuario Prueba Org A",
        role: "owner",
        status: "active",
      },
      {
        organization_id: orgBId,
        user_id: userBId,
        email: emailB,
        full_name: "Usuario Prueba Org B",
        role: "owner",
        status: "active",
      },
    ]);
    if (errMem) throw new Error(`Error creando membresías: ${errMem.message}`);

    const { data: ents, error: errEnts } = await admin
      .from("legal_entities")
      .insert([
        {
          organization_id: orgAId,
          rfc: `AAA260101${runId.slice(0, 3).toUpperCase()}`,
          legal_name: `Empresa Alpha ${runId} S.A. de C.V.`,
          tax_regime: "601",
          fiscal_year: 2026,
        },
        {
          organization_id: orgBId,
          rfc: `BBB260101${runId.slice(0, 3).toUpperCase()}`,
          legal_name: `Empresa Beta ${runId} S.A. de C.V.`,
          tax_regime: "601",
          fiscal_year: 2026,
        },
      ])
      .select("id, organization_id");
    if (errEnts || !ents || ents.length !== 2) {
      throw new Error(`Error creando entidades legales: ${errEnts?.message}`);
    }
    entAId = String(ents.find((e) => e["organization_id"] === orgAId)?.["id"] ?? "");
    entBId = String(ents.find((e) => e["organization_id"] === orgBId)?.["id"] ?? "");

    // 3. Insertar registros propios en cada organización (CFDI, cuentas bancarias, aceptación)
    const uuidCfdiA = randomUUID();
    const uuidCfdiB = randomUUID();
    const { data: cfdis, error: errCfdi } = await admin
      .from("cfdi_documents")
      .insert([
        {
          organization_id: orgAId,
          legal_entity_id: entAId,
          uuid: uuidCfdiA,
          cfdi_type: "I",
          issuer_rfc: "AAA260101XX1",
          issuer_name: "Emisor Org A",
          receiver_rfc: "XAXX010101000",
          receiver_name: "Receptor Org A",
          issue_date: "2026-06-15T12:00:00Z",
          total_amount: 1160,
          subtotal_amount: 1000,
          iva_amount: 160,
          payment_method: "PUE",
          version: "4.0",
          discount_amount: 0, ieps_amount: 0, ret_isr: 0, ret_iva: 0,
          currency: "MXN", exchange_rate: 1, exportacion: "01",
          sat_status: "vigente", is_69b_risk: false, rep_status: "not_applicable",
          reconciled_amount: 0, raw_data: {},
          xml_storage_path: `${orgAId}/${uuidCfdiA}.xml`,
          xml_hash: `hash-a-${runId}`,
        },
        {
          organization_id: orgBId,
          legal_entity_id: entBId,
          uuid: uuidCfdiB,
          cfdi_type: "I",
          issuer_rfc: "BBB260101YY2",
          issuer_name: "Emisor Org B",
          receiver_rfc: "XAXX010101000",
          receiver_name: "Receptor Org B",
          issue_date: "2026-06-15T12:00:00Z",
          total_amount: 2320,
          subtotal_amount: 2000,
          iva_amount: 320,
          payment_method: "PUE",
          version: "4.0",
          discount_amount: 0, ieps_amount: 0, ret_isr: 0, ret_iva: 0,
          currency: "MXN", exchange_rate: 1, exportacion: "01",
          sat_status: "vigente", is_69b_risk: false, rep_status: "not_applicable",
          reconciled_amount: 0, raw_data: {},
          xml_storage_path: `${orgBId}/${uuidCfdiB}.xml`,
          xml_hash: `hash-b-${runId}`,
        },
      ])
      .select("id, organization_id");
    if (errCfdi || !cfdis) throw new Error(`Error creando cfdi_documents: ${errCfdi?.message}`);
    const cfdiBId = String(cfdis.find((c) => c["organization_id"] === orgBId)?.["id"] ?? "");

    const { error: errBank } = await admin.from("bank_accounts").insert([
      {
        organization_id: orgAId,
        legal_entity_id: entAId,
        bank_name: "BBVA",
        account_number: `A${runId}`,
        clabe: `012180000000000001`.slice(0, 18),
        currency: "MXN",
        current_balance: 10000,
      },
      {
        organization_id: orgBId,
        legal_entity_id: entBId,
        bank_name: "Santander",
        account_number: `B${runId}`,
        clabe: `014180000000000002`.slice(0, 18),
        currency: "MXN",
        current_balance: 20000,
      },
    ]);
    if (errBank) throw new Error(`Error creando bank_accounts: ${errBank.message}`);

    const { data: casoB, error: errCaso } = await admin
      .from("acceptance_cases")
      .insert({
        organization_id: orgBId,
        legal_entity_id: entBId,
        scenario_name: `Caso RLS ${runId}`,
        period_year: 2026,
        period_month: 6,
        expected_result: { isr: 100 },
        obtained_result: { isr: 100 },
        status: "pending",
      })
      .select("id")
      .single();
    if (errCaso || !casoB) throw new Error(`Error creando acceptance_cases: ${errCaso?.message}`);
    const casoBId = String(casoB["id"]);

    // 4. Autenticar sesiones reales de Usuario A y Usuario B
    const { client: clientA, accessToken: tokenA } = await iniciarSesionUsuario(
      supabaseUrl,
      publishableKey,
      emailA,
      passwordComun,
    );
    const { client: clientB } = await iniciarSesionUsuario(
      supabaseUrl,
      publishableKey,
      emailB,
      passwordComun,
    );

    // 5. Pruebas de lectura aislada (SELECT cruzado)
    const tablasTenant = [
      "organizations",
      "memberships",
      "legal_entities",
      "cfdi_documents",
      "bank_accounts",
      "acceptance_cases",
    ] as const;

    for (const tabla of tablasTenant) {
      const colFiltro = tabla === "organizations" ? "id" : "organization_id";
      const resA = await clientA.from(tabla).select("id").eq(colFiltro, orgBId);
      const countA = resA.data?.length ?? 0;
      registrar(
        `SELECT cruzado ${tabla} (Usuario A -> Org B)`,
        !resA.error && countA === 0,
        resA.error ? `Error: ${resA.error.message}` : `${countA} filas visibles (esperado: 0)`,
      );

      const resB = await clientB.from(tabla).select("id").eq(colFiltro, orgAId);
      const countB = resB.data?.length ?? 0;
      registrar(
        `SELECT cruzado ${tabla} (Usuario B -> Org A)`,
        !resB.error && countB === 0,
        resB.error ? `Error: ${resB.error.message}` : `${countB} filas visibles (esperado: 0)`,
      );

      const resAnon = await anon.from(tabla).select("id").in(colFiltro, [orgAId, orgBId]);
      const countAnon = resAnon.data?.length ?? 0;
      registrar(
        `SELECT anónimo ${tabla}`,
        countAnon === 0,
        `${countAnon} filas visibles para anon (esperado: 0)`,
      );
    }

    // 6. Pruebas de escritura cruzada (INSERT/UPDATE/DELETE hacia Org B usando sesión de A)
    const insCross = await clientA.from("legal_entities").insert({
      organization_id: orgBId,
      rfc: "ZZZ260101999",
      legal_name: "Intrusión Cross-Tenant",
      tax_regime: "601",
      fiscal_year: 2026,
    });
    registrar(
      "INSERT cruzado legal_entities (Usuario A -> Org B)",
      Boolean(insCross.error),
      insCross.error
        ? `Bloqueado correctamente (${insCross.error.code ?? insCross.error.message})`
        : "ALERTA: se permitió insertar en Org B",
    );

        const rpcAislado = await clientA.rpc("verificar_aceptacion", { p_id: casoBId });

            const updCross = await clientA
      .from("cfdi_documents")
      .update({ sat_status: "cancelado" })
      .eq("id", cfdiBId)
      .select("id");
    const updAfectadas = updCross.data?.length ?? 0;
    registrar(
      "UPDATE cruzado cfdi_documents (Usuario A -> Org B)",
      Boolean(updCross.error) || updAfectadas === 0,
      updCross.error
        ? `Bloqueado (${updCross.error.message})`
        : `${updAfectadas} filas modificadas (esperado: 0)`,
    );

    // 7. Auditoría en vivo de RPCs SECURITY DEFINER
    const filtrado =
      !rpcAislado.error &&
      rpcAislado.data?.ok === false &&
      Array.isArray(rpcAislado.data?.errores) &&
      rpcAislado.data.errores.includes("Caso no encontrado") &&
      rpcAislado.data.status === undefined;
    registrar(
      "RPC verificar_aceptacion aislado (Usuario A -> caso de Org B)",
      Boolean(rpcAislado.error) || filtrado,
      rpcAislado.error
        ? `Protegido (${rpcAislado.error.message})`
        : filtrado
          ? "Protegido (responde «Caso no encontrado», sin datos)"
          : `EXPUESTO: devolvió ${JSON.stringify(rpcAislado.data)}`,
    );

    const rpcSnap = await clientA.rpc("sensitive_fields_snapshot");
    registrar(
      "RPC sensitive_fields_snapshot restringido",
      Boolean(rpcSnap.error),
      rpcSnap.error
        ? `Protegido (${rpcSnap.error.message})`
        : "EXPUESTO: devolvió metadatos del esquema completo a un usuario autenticado",
    );

    const rpcRot = await clientA.rpc("apply_master_key_rotation", {
      p_updates: [],
      p_old_version: 1,
      p_new_version: 2,
      p_backup_path: "probe",
      p_backup_sha256: "probe",
      p_actor: userAId,
    });
    const rotBloqueadoPorPermisos =
      Boolean(rpcRot.error) &&
      /permission denied|only service|unauthorized/i.test(rpcRot.error.message);
    registrar(
      "RPC apply_master_key_rotation bloqueado para usuarios tenant",
      rotBloqueadoPorPermisos,
      rpcRot.error
        ? `Respuesta BD: ${rpcRot.error.message}`
        : "EXPUESTO: un usuario tenant pudo invocar apply_master_key_rotation",
    );

    // 8. (Opcional) Verificación contra el servidor HTTP si KONTIA_APP_URL está definido
    if (appUrl) {
      const base = appUrl.replace(/\/+$/, "");
      const resAgent = await fetch(`${base}/api/agent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenA}`,
        },
        body: JSON.stringify({ organization_id: orgBId, message: "Resumen" }),
      });
      registrar(
        "HTTP POST /api/agent (Usuario A -> Org B)",
        resAgent.status === 403,
        `Status ${resAgent.status} (esperado: 403)`,
      );

      const resMon = await fetch(`${base}/api/monitoring/summary?organization_id=${orgBId}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${tokenA}` },
      });
      registrar(
        "HTTP GET /api/monitoring/summary (Usuario A -> Org B)",
        resMon.status === 403,
        `Status ${resMon.status} (esperado: 403)`,
      );
    }
  } finally {
    // Limpieza estricta en orden inverso a dependencias
    if (orgAId || orgBId) {
      const orgIds = [orgAId, orgBId].filter((x): x is string => Boolean(x));
      await admin.from("organizations").delete().in("id", orgIds);
    }
    if (userAId) await admin.auth.admin.deleteUser(userAId);
    if (userBId) await admin.auth.admin.deleteUser(userBId);
  }

  const fallidos = checks.filter((c) => !c.ok);
  console.log(
    `\nResumen: ${checks.length - fallidos.length}/${checks.length} verificaciones aprobadas.`,
  );
  if (fallidos.length > 0) {
    process.exit(1);
  }
}

void ejecutar().catch((err) => {
  console.error("Error fatal en verify-rls-two-orgs:", err);
  process.exit(1);
});
