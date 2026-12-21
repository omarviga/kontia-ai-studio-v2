/**
 * KONTIA — Radar 69-B (Fase 3, "escudo fiscal")
 * ---------------------------------------------------------------------------
 * Lógica pura: cruza los CFDI recibidos del período contra el resultado vigente de los listados
 * del Art. 69-B del CFF y mide cuánto del gasto está concentrado en proveedores con riesgo.
 *
 * Reglas:
 *  · Sólo cuentan compras: CFDI tipo I, receptor = RFC propio, no cancelados.
 *  · Riesgo vigente = `definitivo` o `presunto`. `desvirtuado` y `sentencia_favorable` NO son
 *    riesgo actual (marcarlos sería un falso positivo con consecuencias legales).
 *  · La concentración se mide sobre el total de compras del conjunto recibido.
 *  · Semáforo: alto si el gasto en proveedores `definitivo` alcanza 10 % o más; medio si hay
 *    cualquier proveedor con riesgo vigente por debajo de ese umbral; bajo si no hay riesgo.
 */
import type { Resultado69B } from '@/kontia/shared69b/listas69b';
import type { CfdiInforme } from '@/kontia/services/informesCfdiService';

export type NivelRadar = 'bajo' | 'medio' | 'alto';
export type SituacionRadar = 'definitivo' | 'presunto';

export interface ProveedorRadar {
  rfc: string;
  nombre: string;
  situacion: SituacionRadar;
  /** Compras con ese proveedor en el conjunto analizado. */
  monto: number;
  /** Porcentaje del total de compras (0–100, un decimal). */
  pctCompras: number;
  fechaVigente: string | null;
  explicacion: string;
}

export interface ResultadoRadar69B {
  comprasTotal: number;
  comprasConRiesgo: number;
  comprasDefinitivo: number;
  pctRiesgo: number;
  nivel: NivelRadar;
  proveedores: ProveedorRadar[];
  /** Proveedores que estuvieron en listados pero desvirtuaron o ganaron sentencia (no es riesgo). */
  historicos: Array<{ rfc: string; nombre: string; situacion: string; monto: number }>;
  mensaje: string;
  advertencias: string[];
}

const redondear2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const redondear1 = (n: number): number => Math.round((Number(n) || 0) * 10) / 10;
const dinero = (n: number): string =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

/**
 * Calcula el radar. `riesgos` es el mapa RFC → resultado de `cargarRiesgo69B`; los RFC ausentes
 * se tratan como sin registro (limpio).
 */
export function radar69B(entrada: {
  cfdis: CfdiInforme[];
  riesgos: Map<string, Resultado69B>;
  rfcPropio: string;
}): ResultadoRadar69B {
  const propio = String(entrada.rfcPropio ?? '').trim().toUpperCase();
  const advertencias: string[] = [];
  const porRfc = new Map<string, { nombre: string; monto: number }>();
  let comprasTotal = 0;

  for (const cfdi of entrada.cfdis ?? []) {
    if (cfdi.tipo !== 'I') continue;
    if (String(cfdi.receiverRfc).toUpperCase() !== propio) continue;
    if (String(cfdi.estatusSat).toLowerCase().includes('cancelado')) continue;
    const rfc = String(cfdi.issuerRfc).toUpperCase();
    if (!rfc) continue;
    const monto = Number(cfdi.total) || 0;
    if (monto <= 0) continue;
    comprasTotal = redondear2(comprasTotal + monto);
    const previo = porRfc.get(rfc) ?? { nombre: String(cfdi.issuerNombre ?? ''), monto: 0 };
    previo.monto = redondear2(previo.monto + monto);
    if (!previo.nombre) previo.nombre = String(cfdi.issuerNombre ?? '');
    porRfc.set(rfc, previo);
  }

  const proveedores: ProveedorRadar[] = [];
  const historicos: ResultadoRadar69B['historicos'] = [];
  let comprasDefinitivo = 0;

  for (const [rfc, datos] of porRfc) {
    const riesgo = entrada.riesgos.get(rfc);
    if (!riesgo) continue;
    if (riesgo.definitivo || riesgo.presunto) {
      const situacion: SituacionRadar = riesgo.definitivo ? 'definitivo' : 'presunto';
      if (riesgo.definitivo) comprasDefinitivo = redondear2(comprasDefinitivo + datos.monto);
      proveedores.push({
        rfc,
        nombre: riesgo.historial[0]?.nombre || datos.nombre || rfc,
        situacion,
        monto: datos.monto,
        pctCompras: comprasTotal > 0 ? redondear1((datos.monto / comprasTotal) * 100) : 0,
        fechaVigente: riesgo.fechaVigente,
        explicacion: riesgo.explicacion,
      });
    } else if (riesgo.estuvoEnListados) {
      historicos.push({
        rfc,
        nombre: riesgo.historial[0]?.nombre || datos.nombre || rfc,
        situacion: riesgo.situacionVigente ?? 'desvirtuado',
        monto: datos.monto,
      });
    }
  }

  proveedores.sort(
    (a, b) =>
      (a.situacion === b.situacion ? 0 : a.situacion === 'definitivo' ? -1 : 1) || b.monto - a.monto
  );
  const comprasConRiesgo = redondear2(
    proveedores.reduce((acc, p) => redondear2(acc + p.monto), 0)
  );
  const pctRiesgo = comprasTotal > 0 ? redondear1((comprasConRiesgo / comprasTotal) * 100) : 0;
  const pctDefinitivo = comprasTotal > 0 ? redondear1((comprasDefinitivo / comprasTotal) * 100) : 0;

  let nivel: NivelRadar = 'bajo';
  if (proveedores.length > 0) nivel = comprasDefinitivo > 0 && pctDefinitivo >= 10 ? 'alto' : 'medio';

  let mensaje: string;
  if (nivel === 'bajo') {
    mensaje = 'Riesgo bajo: no hay compras del período en proveedores con riesgo vigente del 69-B.';
  } else if (nivel === 'alto') {
    mensaje = `Riesgo alto: ${pctDefinitivo} % de las compras (${dinero(comprasDefinitivo)}) están en proveedores con estatus Definitivo del 69-B.`;
  } else {
    const nombres = proveedores.map((p) => p.nombre || p.rfc).join(', ');
    mensaje = `Riesgo medio: ${proveedores.length} proveedor(es) con riesgo vigente (${nombres}) por ${dinero(comprasConRiesgo)}.`;
  }

  if (comprasTotal === 0) {
    advertencias.push('No hay CFDI recibidos vigentes en el período: el radar no tiene compras que analizar.');
  }
  if (nivel === 'alto') {
    advertencias.push('Las operaciones con proveedores en la lista Definitiva no producen efecto fiscal: revisar la deducción y el acreditamiento con el contador.');
  }
  advertencias.push('El cruce usa el último listado sincronizado del SAT; un contribuyente puede haber desvirtuado o ganado sentencia después de esa fecha.');

  return {
    comprasTotal,
    comprasConRiesgo,
    comprasDefinitivo,
    pctRiesgo,
    nivel,
    proveedores,
    historicos,
    mensaje,
    advertencias,
  };
}
