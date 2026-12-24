/**
 * KONTIA — Flujo unificado de conciliación de nómina
 * ---------------------------------------------------------------------------
 * Ejecuta en un solo paso la conciliación real de la nómina contra el banco:
 *   1. Lee las dispersiones ya persistidas de la empresa.
 *   2. Lee los recibos CFDI Nómina 1.2 vigentes (excluye cancelados y filas de
 *      respaldo derivadas de dispersiones para no generar ciclos).
 *   3. Agrupa los CFDI por `fechaPago` (`YYYY-MM-DD`).
 *      - Si ya existe una dispersión conciliada para esa fecha, la respeta.
 *      - Si ya existe una dispersión pendiente/con diferencia para esa fecha,
 *        la vuelve a conciliar sin duplicarla.
 *      - Si no existe dispersión para esa fecha, la construye con
 *        `importarDispersionDesdeRecibos` (idempotente por SHA-256 canónico) y
 *        la concilia contra el cargo bancario de nómina (±5 días, ±$1.00).
 *   4. Reconcilia cualquier otra dispersión pendiente que aún no haya sido
 *      evaluada en este ciclo.
 */
import {
  cargarRecibosNominaPorPeriodo,
  esReciboNominaCancelado,
} from "@/kontia/services/nominaExportService";
import {
  conciliarDispersion,
  conciliarPendientes,
  importarDispersionDesdeRecibos,
  listarDispersiones,
  type ResultadoConciliacionNomina,
} from "@/kontia/services/nominaService";

export interface DetalleFechaConciliacionNomina {
  fechaPago: string;
  accion: "creada_y_conciliada" | "reconciliada_existente" | "ya_conciliada" | "dispersion_sin_cfdi";
  recibos: number;
  total: number;
  estado: ResultadoConciliacionNomina["estado"];
  diferencia: number | null;
  montoBanco: number | null;
  nota: string;
}

export interface ResultadoFlujoConciliacionNomina {
  fechasCfdi: number;
  recibosCfdi: number;
  conciliadas: number;
  conDiferencia: number;
  sinMovimiento: number;
  omitidasYaConciliadas: number;
  detalles: DetalleFechaConciliacionNomina[];
}

export async function ejecutarFlujoConciliacionNomina(params: {
  organizationId: string;
  legalEntityId: string;
  userId?: string | undefined;
  toleranciaDias?: number | undefined;
}): Promise<ResultadoFlujoConciliacionNomina> {
  const tolerancia = params.toleranciaDias ?? 5;

  const [existentes, cargaCfdi] = await Promise.all([
    listarDispersiones(params.legalEntityId),
    cargarRecibosNominaPorPeriodo({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      cargarTodo: true,
    }),
  ]);

  const existentesPorFecha = new Map<string, (typeof existentes)[number][]>();
  for (const d of existentes) {
    const fecha = String(d.period_date).slice(0, 10);
    const lista = existentesPorFecha.get(fecha);
    if (lista) lista.push(d);
    else existentesPorFecha.set(fecha, [d]);
  }

  // Solo recibos reales CFDI Nómina 1.2 vigentes con fecha de pago válida
  const cfdiVigentes = cargaCfdi.recibos.filter(
    (r) =>
      r.origen === "cfdi_dfn" &&
      !esReciboNominaCancelado(r) &&
      /^\d{4}-\d{2}-\d{2}$/.test((r.fechaPago ?? "").slice(0, 10)),
  );

  const porFecha = new Map<string, typeof cfdiVigentes>();
  for (const r of cfdiVigentes) {
    const fecha = r.fechaPago.slice(0, 10);
    const grupo = porFecha.get(fecha);
    if (grupo) grupo.push(r);
    else porFecha.set(fecha, [r]);
  }

  const detalles: DetalleFechaConciliacionNomina[] = [];
  const dispersionesProcesadas = new Set<string>();
  const fechasOrdenadas = [...porFecha.keys()].sort();

  for (const fecha of fechasOrdenadas) {
    const recibos = porFecha.get(fecha) ?? [];
    const dispsFecha = existentesPorFecha.get(fecha) ?? [];
    const totalCfdi = Math.round(recibos.reduce((a, r) => a + (r.neto || 0), 0) * 100) / 100;

    if (dispsFecha.length > 0) {
      for (const d of dispsFecha) {
        dispersionesProcesadas.add(d.id);
        if (d.estado === "conciliado") {
          detalles.push({
            fechaPago: fecha,
            accion: "ya_conciliada",
            recibos: recibos.length,
            total: d.total,
            estado: "conciliado",
            diferencia: d.diferencia,
            montoBanco: d.banco_monto,
            nota: d.nota ?? "Ya estaba conciliada con el banco.",
          });
        } else {
          const res = await conciliarDispersion({
            disbursementId: d.id,
            toleranciaDias: tolerancia,
          });
          detalles.push({
            fechaPago: fecha,
            accion: "reconciliada_existente",
            recibos: recibos.length,
            total: res.total_dispersion,
            estado: res.estado,
            diferencia: res.diferencia,
            montoBanco: res.monto_banco,
            nota: res.nota,
          });
        }
      }
      continue;
    }

    const res = await importarDispersionDesdeRecibos({
      organizationId: params.organizationId,
      legalEntityId: params.legalEntityId,
      recibos: recibos.map((r) => ({
        uuid: r.uuid,
        numEmpleado: r.numEmpleado,
        nombre: r.nombre,
        rfc: r.rfc,
        fechaPago: fecha,
        neto: r.neto,
      })),
      ...(params.userId ? { userId: params.userId } : {}),
      source: "cfdi_nomina_dfn",
    });
    dispersionesProcesadas.add(res.importacion.id);
    detalles.push({
      fechaPago: fecha,
      accion: "creada_y_conciliada",
      recibos: res.recibos,
      total: totalCfdi,
      estado: res.conciliacion.estado,
      diferencia: res.conciliacion.diferencia,
      montoBanco: res.conciliacion.monto_banco,
      nota: res.conciliacion.nota,
    });
  }

  // Concilia cualquier dispersión pendiente que no tuviera CFDI emparejado por fecha
  const pendientesExtra = await conciliarPendientes({
    legalEntityId: params.legalEntityId,
    toleranciaDias: tolerancia,
  });
  for (const res of pendientesExtra) {
    if (dispersionesProcesadas.has(res.disbursement_id)) continue;
    detalles.push({
      fechaPago: String(res.period_date).slice(0, 10),
      accion: "dispersion_sin_cfdi",
      recibos: 0,
      total: res.total_dispersion,
      estado: res.estado,
      diferencia: res.diferencia,
      montoBanco: res.monto_banco,
      nota: res.nota,
    });
  }

  const conciliadas = detalles.filter((d) => d.estado === "conciliado").length;
  const conDiferencia = detalles.filter((d) => d.estado === "diferencia").length;
  const sinMovimiento = detalles.filter((d) => d.estado === "sin_movimiento").length;
  const omitidasYaConciliadas = detalles.filter((d) => d.accion === "ya_conciliada").length;

  return {
    fechasCfdi: fechasOrdenadas.length,
    recibosCfdi: cfdiVigentes.length,
    conciliadas,
    conDiferencia,
    sinMovimiento,
    omitidasYaConciliadas,
    detalles,
  };
}
