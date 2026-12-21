import { describe, expect, it } from "vitest";
import {
  resolverCorrespondenciaBancaria,
  type VinculoFlujo,
} from "@/kontia/services/contabilidad/resolverCorrespondencia";
import {
  evaluarBloqueoPorFechas,
  verificarVinculoParaFecha,
} from "@/kontia/services/contabilidad/bloqueoSinVinculo";
import { conciliarCuentaBancaria } from "@/kontia/services/contabilidad/conciliacionCuentaBancaria";

const ORG = "org-hielo-polar";
const ENTITY = "entity-hielo-polar";
const BBVA_4850 = "bank-bbva-4850";
const CTA_1120 = "acct-112000100000";
const CTA_ANTERIOR = "acct-112000099999";

describe("Correspondencia bancaria-contable — regresión Hielo Polar BBVA 4850", () => {
  const vinculoInicial: VinculoFlujo[] = [
    {
      id: "link-bbva-4850",
      bankAccountId: BBVA_4850,
      accountId: CTA_1120,
      validFrom: "2026-12-06",
      validTo: null,
    },
  ];

  it("aplica el vínculo inicial vigente desde 2026-12-06 a movimientos de noviembre 2026 sin bloquear", () => {
    const resuelto = resolverCorrespondenciaBancaria(vinculoInicial, BBVA_4850, "2026-11-30");
    expect(resuelto.estado).toBe("vigente");
    expect(resuelto.accountId).toBe(CTA_1120);
    expect(resuelto.linkId).toBe("link-bbva-4850");
    expect(resuelto.razon).toContain("2026-12-06");

    const fechasNov = ["2026-11-01", "2026-11-15", "2026-11-30"];
    const bloqueo = evaluarBloqueoPorFechas(vinculoInicial, BBVA_4850, fechasNov, "BBVA ···· 4850");
    expect(bloqueo.bloqueadaTotal).toBe(false);
    expect(bloqueo.hayBloqueo).toBe(false);
    expect(bloqueo.fechasSinVinculo).toEqual([]);
    expect(bloqueo.mensaje).toBeNull();

    const verificacion = verificarVinculoParaFecha(
      vinculoInicial,
      BBVA_4850,
      "2026-11-10",
      "BBVA ···· 4850",
    );
    expect(verificacion.bloqueado).toBe(false);
    expect(verificacion.accountId).toBe(CTA_1120);
  });

  it("conciliarCuentaBancaria no reporta sin_correspondencia para noviembre cuando el vínculo inicial inicia el 2026-12-06", () => {
    const correspondencia = resolverCorrespondenciaBancaria(
      vinculoInicial,
      BBVA_4850,
      "2026-11-30",
    );
    const resultado = conciliarCuentaBancaria({
      organizationId: ORG,
      legalEntityId: ENTITY,
      bankAccountId: BBVA_4850,
      monedaBanco: "MXN",
      monedaContable: "MXN",
      desde: "2026-11-01",
      hasta: "2026-11-30",
      correspondencia,
      saldoInicialBanco: 10000,
      saldoInicialContable: 10000,
      movimientosBancarios: [
        { id: "tx-1", fecha: "2026-11-12", tipo: "credit", monto: 5000, conciliado: false },
      ],
      movimientosContables: [],
    });
    expect(resultado.estado).not.toBe("sin_correspondencia");
    expect(resultado.saldoBancarioFinal).toBe(15000);
    expect(resultado.diferencia).toBe(5000);
  });

  it("normaliza fechas con timestamp ISO sin falsos negativos", () => {
    const linksIso: VinculoFlujo[] = [
      {
        id: "link-iso",
        bankAccountId: BBVA_4850,
        accountId: CTA_1120,
        validFrom: "2026-12-06T00:00:00+00:00",
        validTo: null,
      },
    ];
    const mismoDia = resolverCorrespondenciaBancaria(linksIso, BBVA_4850, "2026-12-06T18:30:00Z");
    expect(mismoDia.estado).toBe("vigente");
    expect(mismoDia.accountId).toBe(CTA_1120);
  });

  it("sigue bloqueando cuando la cuenta NO tiene ningún vínculo registrado", () => {
    const resuelto = resolverCorrespondenciaBancaria([], BBVA_4850, "2026-11-30");
    expect(resuelto.estado).toBe("sin_correspondencia");
    expect(resuelto.accountId).toBeNull();

    const bloqueo = evaluarBloqueoPorFechas([], BBVA_4850, ["2026-11-10"], "BBVA ···· 4850");
    expect(bloqueo.bloqueadaTotal).toBe(true);
    expect(bloqueo.hayBloqueo).toBe(true);
    expect(bloqueo.mensaje).toContain("BBVA ···· 4850");
  });

  it("preserva el vínculo histórico cerrado y NO lo sobrescribe con el nuevo", () => {
    const links: VinculoFlujo[] = [
      {
        id: "link-old",
        bankAccountId: BBVA_4850,
        accountId: CTA_ANTERIOR,
        validFrom: "2026-01-01",
        validTo: "2026-12-06",
      },
      {
        id: "link-new",
        bankAccountId: BBVA_4850,
        accountId: CTA_1120,
        validFrom: "2026-12-06",
        validTo: null,
      },
    ];
    const nov = resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-11-30");
    expect(nov.estado).toBe("historica");
    expect(nov.accountId).toBe(CTA_ANTERIOR);

    const dic = resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-12-06");
    expect(dic.estado).toBe("vigente");
    expect(dic.accountId).toBe(CTA_1120);
  });

  it("NO aplica el vínculo activo en un hueco entre un vínculo cerrado y el nuevo", () => {
    const links: VinculoFlujo[] = [
      {
        id: "link-old",
        bankAccountId: BBVA_4850,
        accountId: CTA_ANTERIOR,
        validFrom: "2026-01-01",
        validTo: "2026-05-31",
      },
      {
        id: "link-new",
        bankAccountId: BBVA_4850,
        accountId: CTA_1120,
        validFrom: "2026-06-15",
        validTo: null,
      },
    ];
    const hueco = resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-06-05");
    expect(hueco.estado).toBe("sin_correspondencia");
    expect(hueco.accountId).toBeNull();
  });

  it("devuelve sin_correspondencia cuando la cuenta fue desvinculada (solo vínculo cerrado)", () => {
    const links: VinculoFlujo[] = [
      {
        id: "link-closed",
        bankAccountId: BBVA_4850,
        accountId: CTA_ANTERIOR,
        validFrom: "2026-01-01",
        validTo: "2026-10-01",
      },
    ];
    expect(resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-11-15")).toEqual({
      estado: "sin_correspondencia",
      accountId: null,
    });
  });

  it("detecta vínculos ambiguos si dos registros se traslapan", () => {
    const links: VinculoFlujo[] = [
      {
        id: "link-a",
        bankAccountId: BBVA_4850,
        accountId: CTA_ANTERIOR,
        validFrom: "2026-01-01",
        validTo: null,
      },
      {
        id: "link-b",
        bankAccountId: BBVA_4850,
        accountId: CTA_1120,
        validFrom: "2026-11-01",
        validTo: null,
      },
    ];
    const res = resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-11-15");
    expect(res.estado).toBe("ambigua");
    expect(res.accountId).toBeNull();
  });

  it("ignora un vínculo cerrado el mismo día (valid_from === valid_to) al aplicar el vínculo inicial vigente", () => {
    const links: VinculoFlujo[] = [
      {
        id: "link-erroneo-mismo-dia",
        bankAccountId: BBVA_4850,
        accountId: CTA_ANTERIOR,
        validFrom: "2026-12-06",
        validTo: "2026-12-06",
      },
      {
        id: "link-correcto-activo",
        bankAccountId: BBVA_4850,
        accountId: CTA_1120,
        validFrom: "2026-12-06",
        validTo: null,
      },
    ];
    const nov = resolverCorrespondenciaBancaria(links, BBVA_4850, "2026-11-30");
    expect(nov.estado).toBe("vigente");
    expect(nov.accountId).toBe(CTA_1120);
    expect(nov.linkId).toBe("link-correcto-activo");
  });
});
