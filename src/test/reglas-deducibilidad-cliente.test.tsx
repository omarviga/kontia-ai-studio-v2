import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  crearConfigDeducibilidadDefault,
  type ConfigReglasDeducibilidadCliente,
} from "@/kontia/services/contabilidad/reglasDeducibilidadCliente";
import { evaluarDeducibilidadFiscalCfdi } from "@/kontia/services/contabilidad/motorDeducibilidad";
import { evaluarEscudoFiscalPuro } from "@/kontia/services/fiscal/escudoFiscalDrawer";
import {
  agruparSugeridosParaConfirmacionMasiva,
  type CandidatoConfirmacionMasiva,
} from "@/kontia/services/contabilidad/confirmacionMasiva";
import {
  manejarPeticionReglasDeducibilidad,
  reiniciarReglasDeducibilidadParaTests,
} from "@/kontia/server/deducibilidadReglasApi";
import { ConfigReglasDeducibilidadPanel } from "@/kontia/components/contabilidad/ConfigReglasDeducibilidadPanel";
import { invalidarCacheConfigDeducibilidadCliente } from "@/kontia/services/contabilidad/reglasDeducibilidadService";

vi.mock("@/kontia/lib/supabase", () => ({
  getSupabase: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
  }),
}));

const UUID_OK = "22222222-3333-4444-8555-666666666666";

function buildConfig(
  overrides: Partial<ConfigReglasDeducibilidadCliente> = {},
): ConfigReglasDeducibilidadCliente {
  const base = crearConfigDeducibilidadDefault("org-1", "ent-1");
  return {
    ...base,
    ...overrides,
    politica: {
      ...base.politica,
      ...(overrides.politica ?? {}),
    },
    reglas: overrides.reglas ?? base.reglas,
  };
}

describe("Reglas y políticas de deducibilidad personalizadas por cliente", () => {
  beforeEach(() => {
    reiniciarReglasDeducibilidadParaTests();
    invalidarCacheConfigDeducibilidadCliente();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("aplica políticas base del cliente (prorrateo IVA Art. 5 V, flujo de efectivo, auto eléctrico y retención estricta)", () => {
    // 1. Prorrateo de IVA al 60% por actividades gravadas y exentas
    const cfgProrrateo = buildConfig({
      politica: {
        ...crearConfigDeducibilidadDefault("org-1", "ent-1").politica,
        porcentajeAcreditamientoIva: 60,
      },
    });
    const resProrrateo = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      rfcReceptor: "EMP010101BBB",
      regimenEmisor: "601",
      regimenReceptor: "601",
      usoCfdi: "G03",
      subtotal: 10000,
      ivaTrasladado: 1600,
      total: 11600,
      paymentMethod: "PUE",
      paymentForm: "03",
      configCliente: cfgProrrateo,
      conceptos: [{ claveProdServ: "44121600", descripcion: "Papelería", importe: 10000 }],
    });
    expect(resProrrateo.status).toBe("DEDUCTIBLE");
    expect(resProrrateo.deductibleAmount).toBe(10000);
    expect(resProrrateo.ivaAccreditable).toBe(960);
    expect(resProrrateo.ivaNonAccreditable).toBe(640);
    expect(resProrrateo.rulesApplied.some((r) => r.code === "R029")).toBe(true);

    // 2. Flujo de efectivo forzado para PPD sin REP en Persona Moral
    const cfgFlujo = buildConfig({
      politica: {
        ...crearConfigDeducibilidadDefault("org-1", "ent-1").politica,
        modoFlujoEfectivo: "flujo_efectivo",
      },
    });
    const resFlujo = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      rfcReceptor: "EMP010101BBB",
      regimenEmisor: "601",
      regimenReceptor: "601",
      usoCfdi: "G03",
      subtotal: 5000,
      ivaTrasladado: 800,
      total: 5800,
      paymentMethod: "PPD",
      paymentForm: "99",
      repCount: 0,
      configCliente: cfgFlujo,
    });
    expect(resFlujo.status).toBe("OBSERVADO");
    expect(resFlujo.ivaDiferidoPpd).toBe(800);

    // 3. Flotilla eléctrica por defecto eleva tope a $250,000
    const cfgElectrico = buildConfig({
      politica: {
        ...crearConfigDeducibilidadDefault("org-1", "ent-1").politica,
        vehiculoElectricoOHibridoPorDefecto: true,
      },
    });
    const resAuto = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "AGEC010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "I03",
      subtotal: 240000,
      ivaTrasladado: 38400,
      total: 278400,
      paymentMethod: "PUE",
      paymentForm: "03",
      configCliente: cfgElectrico,
      conceptos: [{ claveProdServ: "25101500", descripcion: "Automóvil sedán", importe: 240000 }],
    });
    expect(resAuto.status).toBe("DEDUCTIBLE");

    // 4. Escalado estricto de retención PF -> PM omitida
    const cfgRet = buildConfig({
      politica: {
        ...crearConfigDeducibilidadDefault("org-1", "ent-1").politica,
        bloquearSinRetencionPfPm: true,
      },
    });
    const resRet = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PEPJ800101AAA",
      rfcReceptor: "EMP010101BBB",
      regimenEmisor: "612",
      regimenReceptor: "601",
      usoCfdi: "G03",
      subtotal: 10000,
      ivaTrasladado: 1600,
      total: 11600,
      retIsr: 0,
      retIva: 0,
      paymentMethod: "PUE",
      paymentForm: "03",
      configCliente: cfgRet,
      conceptos: [
        {
          claveProdServ: "80101500",
          descripcion: "Honorarios de consultoría",
          importe: 10000,
          naturaleza: "servicio",
        },
      ],
    });
    expect(resRet.status).toBe("NO_DEDUCTIBLE");
    expect(resRet.bloquearLotePorReglaCliente).toBe(true);
  });

  it("evalúa reglas personalizadas por RFC / ClaveProdServ y respeta precedencia de candados legales SAT", () => {
    const ahora = new Date().toISOString();
    const cfg = buildConfig({
      reglas: [
        {
          id: "r-rfc-nd",
          nombre: "Club deportivo no indispensable",
          criterioTipo: "rfc_emisor",
          criterioValor: "CLUB850101AAA",
          accion: "NO_DEDUCTIBLE",
          porcentajeDeducible: 0,
          aplicaIvaProporcional: true,
          bloquearLoteMasivo: true,
          fundamentoONota: "Art. 27 I LISR · Fuera de objeto social",
          activa: true,
          creadoEn: ahora,
          actualizadoEn: ahora,
        },
        {
          id: "r-clave-parcial",
          nombre: "Uso mixto vehículo 50%",
          criterioTipo: "clave_prodserv",
          criterioValor: "7818",
          accion: "PARCIALMENTE_DEDUCIBLE",
          porcentajeDeducible: 50,
          aplicaIvaProporcional: true,
          bloquearLoteMasivo: true,
          fundamentoONota: "Política interna 50/50",
          activa: true,
          creadoEn: ahora,
          actualizadoEn: ahora,
        },
        {
          id: "r-uso-g03",
          nombre: "Autorizar G03 operativo",
          criterioTipo: "uso_cfdi",
          criterioValor: "G03",
          accion: "DEDUCTIBLE_100",
          porcentajeDeducible: 100,
          aplicaIvaProporcional: true,
          bloquearLoteMasivo: false,
          fundamentoONota: "Política interna",
          activa: true,
          creadoEn: ahora,
          actualizadoEn: ahora,
        },
      ],
    });

    // Regla RFC -> NO_DEDUCTIBLE
    const escudoNd = evaluarEscudoFiscalPuro({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      emisorRfc: "CLUB850101AAA",
      receptorRfc: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 4000,
      ivaTrasladado: 640,
      total: 4640,
      paymentForm: "03",
      paymentMethod: "PUE",
      moneda: "MXN",
      repCount: null,
      configCliente: cfg,
    });
    expect(escudoNd.dictamenDeducibilidad.status).toBe("NO_DEDUCTIBLE");
    expect(escudoNd.bloqueadoParaLote).toBe(true);
    expect(escudoNd.alertas.some((a) => a.codigo === "REGLA_CLIENTE_DEDUCIBILIDAD")).toBe(true);

    // Regla ClaveProdServ -> PARCIALMENTE_DEDUCIBLE 50%
    const resParcial = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "TALL010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 2000,
      ivaTrasladado: 320,
      total: 2320,
      paymentMethod: "PUE",
      paymentForm: "03",
      configCliente: cfg,
      conceptos: [{ claveProdServ: "78181500", descripcion: "Servicio taller", importe: 2000 }],
    });
    expect(resParcial.status).toBe("PARCIALMENTE_DEDUCIBLE");
    expect(resParcial.deductibleAmount).toBe(1000);
    expect(resParcial.ivaAccreditable).toBe(160);

    // Regla DEDUCTIBLE_100 jamás anula un pago en efectivo > $2,000
    const resEfectivo = evaluarDeducibilidadFiscalCfdi({
      cfdiType: "I",
      direccion: "recibida",
      uuid: UUID_OK,
      rfcEmisor: "PROV010101AAA",
      rfcReceptor: "EMP010101BBB",
      usoCfdi: "G03",
      subtotal: 3000,
      ivaTrasladado: 480,
      total: 3480,
      paymentMethod: "PUE",
      paymentForm: "01",
      configCliente: cfg,
    });
    expect(resEfectivo.status).toBe("NO_DEDUCTIBLE");
    expect(resEfectivo.rulesApplied.some((r) => r.code === "R005" && r.result === "FAILED")).toBe(
      true,
    );

    // Bloqueo en confirmación masiva cuando regla marca bloqueadoPorReglaCliente
    const cand: CandidatoConfirmacionMasiva = {
      id: "c-1",
      uuid: UUID_OK,
      direccion: "recibida",
      counterpartyRfc: "CLUB850101AAA",
      counterpartyName: "Club SA",
      issueDate: "2026-12-01",
      total: 4640,
      currency: "MXN",
      cfdiType: "I",
      paymentForm: "03",
      paymentMethod: "PUE",
      cancelado: false,
      yaConfirmado: false,
      clasesDistintasCount: 1,
      status: "suggested",
      confidence: 0.96,
      satGroupingCode: "601.84",
      businessContext: "gasto_general",
      targetSubmodule: "gastos",
      deductibilityStatus: "NO_DEDUCTIBLE",
      bloqueadoPorReglaCliente: true,
    };
    const agrupado = agruparSugeridosParaConfirmacionMasiva([cand]);
    expect(agrupado.totalBloqueados).toBe(1);
    expect(agrupado.totalElegibles).toBe(0);
  });

  it("valida y persiste reglas personalizadas por cliente vía /api/sat/deducibilidad-reglas/config", async () => {
    const getInit = await manejarPeticionReglasDeducibilidad(
      new Request(
        "http://localhost/api/sat/deducibilidad-reglas/config?organizationId=org-1&legalEntityId=ent-1",
      ),
    );
    expect(getInit.status).toBe(200);
    const jsonInit = (await getInit.json()) as {
      ok: boolean;
      config: ConfigReglasDeducibilidadCliente;
    };
    expect(jsonInit.ok).toBe(true);
    expect(jsonInit.config.reglas).toHaveLength(0);

    // Validación rechaza RFC inválido
    const postInvalido = await manejarPeticionReglasDeducibilidad(
      new Request("http://localhost/api/sat/deducibilidad-reglas/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: "org-1",
          legalEntityId: "ent-1",
          reglas: [
            {
              nombre: "Regla mala",
              criterioTipo: "rfc_emisor",
              criterioValor: "MAL",
              accion: "NO_DEDUCTIBLE",
            },
          ],
        }),
      }),
    );
    expect(postInvalido.status).toBe(400);

    // Guardado válido y recarga posterior
    const postOk = await manejarPeticionReglasDeducibilidad(
      new Request("http://localhost/api/sat/deducibilidad-reglas/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: "org-1",
          legalEntityId: "ent-1",
          politica: {
            modoFlujoEfectivo: "flujo_efectivo",
            porcentajeAcreditamientoIva: 75,
            vehiculoElectricoOHibridoPorDefecto: true,
            tratarRestaurantesComoViaticoPorDefecto: false,
            topeCajaChicaMxn: 1500,
            bloquearSinRetencionPfPm: true,
          },
          reglas: [
            {
              id: "r-saved-1",
              nombre: "Consultoría con materialidad obligatoria",
              criterioTipo: "clave_prodserv",
              criterioValor: "8010",
              accion: "OBSERVADO",
              porcentajeDeducible: 0,
              aplicaIvaProporcional: true,
              bloquearLoteMasivo: true,
              fundamentoONota: "Solicitar contrato",
              activa: true,
            },
          ],
        }),
      }),
    );
    expect(postOk.status).toBe(200);

    const getDespues = await manejarPeticionReglasDeducibilidad(
      new Request(
        "http://localhost/api/sat/deducibilidad-reglas/config?organizationId=org-1&legalEntityId=ent-1",
      ),
    );
    const jsonDespues = (await getDespues.json()) as {
      ok: boolean;
      config: ConfigReglasDeducibilidadCliente;
    };
    expect(jsonDespues.config.politica.porcentajeAcreditamientoIva).toBe(75);
    expect(jsonDespues.config.politica.topeCajaChicaMxn).toBe(1500);
    expect(jsonDespues.config.reglas).toHaveLength(1);
    expect(jsonDespues.config.reglas[0]?.criterioValor).toBe("8010");
  });

  it("permite crear regla, probarla en el simulador en vivo y guardarla en ConfigReglasDeducibilidadPanel", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      return manejarPeticionReglasDeducibilidad(new Request(`http://localhost${url}`, init));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ConfigReglasDeducibilidadPanel
        organizationId="org-ui"
        legalEntityId="ent-ui"
        entityRfc="CLI010101AAA"
        entityName="Cliente Prueba SA"
        taxRegime="601"
        puedeEditar={true}
      />,
    );

    await screen.findByText(/Sin reglas personalizadas registradas para Cliente Prueba SA/i);

    fireEvent.click(screen.getByRole("button", { name: /Nueva regla/i }));
    fireEvent.change(screen.getByLabelText(/Nombre de la regla/i), {
      target: { value: "Bloquear proveedor específico" },
    });
    fireEvent.change(screen.getByLabelText(/Valor a coincidir/i), {
      target: { value: "PROV900101AB1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Agregar a la lista/i }));

    expect(await screen.findByText("Bloquear proveedor específico")).toBeTruthy();

    // Probar en vivo con el RFC por defecto PROV900101AB1
    fireEvent.click(screen.getByRole("button", { name: /Probar criterio/i }));
    const simulador = screen.getByLabelText(/Simulador de dictamen/i);
    expect(simulador.textContent).toContain("No deducible");

    // Guardar cambios en servidor
    fireEvent.click(screen.getByRole("button", { name: /Guardar cambios/i }));
    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain(
        "Reglas y políticas guardadas para Cliente Prueba SA",
      );
    });
  });
});
