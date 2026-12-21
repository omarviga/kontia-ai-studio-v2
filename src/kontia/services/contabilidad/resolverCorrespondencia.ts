// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Resolución de correspondencia bancaria-contable (capa de resolución)
 * ---------------------------------------------------------------------------
 * Resuelve, para un movimiento bancario en una fecha efectiva, la cuenta contable vinculada
 * vía `bank_account_links`. No usa heurísticas de nombre/código: si no hay vínculo, devuelve
 * `sin_correspondencia` explícito.
 *
 * Estados distinguidos:
 *   - `vigente`  : el vínculo activo (valid_to null) cubre la fecha, o es el vínculo inicial
 *                  activo sin historial previo que cubre movimientos anteriores al alta.
 *   - `historica`: un vínculo ya cerrado cubre la fecha (movimientos anteriores a un cambio).
 *   - `sin_correspondencia`: no hay vínculo que cubra la fecha (ni vínculo inicial aplicable).
 *   - `ambigua`  : más de un vínculo aplica (no debería ocurrir; la 0169 lo impide).
 */
export type EstadoCorrespondencia = 'vigente' | 'historica' | 'sin_correspondencia' | 'ambigua';

export interface VinculoResuelto {
  estado: EstadoCorrespondencia;
  accountId: string | null;
  linkId?: string;
  razon?: string;
}

export interface VinculoFlujo {
  id?: string;
  bankAccountId: string;
  accountId: string;
  validFrom: string; // YYYY-MM-DD
  validTo: string | null; // null = vigente
}

/** Normaliza fecha o timestamp ISO a YYYY-MM-DD para comparaciones consistentes. */
function normalizarFechaIso(valor: string): string {
  return String(valor ?? '').trim().slice(0, 10);
}

/** Resuelve la correspondencia de una cuenta bancaria en una fecha efectiva (inclusiva). */
export function resolverCorrespondenciaBancaria(
  links: VinculoFlujo[],
  bankAccountId: string,
  fecha: string
): VinculoResuelto {
  const fechaNorm = normalizarFechaIso(fecha);
  const deCuenta = links
    .filter((l) => l.bankAccountId === bankAccountId)
    .map((l) => ({
      ...l,
      validFromNorm: normalizarFechaIso(l.validFrom),
      validToNorm: l.validTo ? normalizarFechaIso(l.validTo) : null,
    }));

  const aplicables = deCuenta.filter(
    (l) =>
      l.validFromNorm <= fechaNorm &&
      (l.validToNorm === null || l.validToNorm > fechaNorm)
  );

  if (aplicables.length > 1) {
    return {
      estado: 'ambigua',
      accountId: null,
      razon: `${aplicables.length} vínculos cubren la fecha ${fechaNorm}`,
    };
  }

  if (aplicables.length === 1) {
    const link = aplicables[0];
    return {
      estado: link.validToNorm === null ? 'vigente' : 'historica',
      accountId: link.accountId,
      linkId: link.id,
    };
  }

  // Caso real (p. ej. Hielo Polar BBVA 4850): `vincular_cuenta_bancaria` (0170) siempre
  // asigna `valid_from = current_date` y el trigger de la 0169 impide editarlo hacia atrás.
  // Si la cuenta tiene un vínculo INICIAL vigente (sin ningún vínculo previo cerrado)
  // y la fecha del movimiento es anterior a ese alta, se aplica el vínculo vigente sin
  // bloquear ni sobrescribir historial inexistente.
  if (deCuenta.length > 0 && fechaNorm) {
    // Excluye rangos vacíos (valid_from === valid_to) generados al corregir un vínculo el mismo día.
    const conVigencia = deCuenta.filter(
      (l) => l.validToNorm === null || l.validFromNorm < l.validToNorm
    );
    if (conVigencia.length > 0) {
      const ordenados = [...conVigencia].sort((a, b) =>
        a.validFromNorm.localeCompare(b.validFromNorm)
      );
      const primero = ordenados[0];
      const hayActivosMultiples = conVigencia.filter((l) => l.validToNorm === null).length > 1;
      if (!hayActivosMultiples && primero.validToNorm === null && fechaNorm < primero.validFromNorm) {
        return {
          estado: 'vigente',
          accountId: primero.accountId,
          linkId: primero.id,
          razon: `Vínculo activo vigente desde ${primero.validFromNorm}; aplicado a movimiento anterior (${fechaNorm}) sin historial previo.`,
        };
      }
    }
  }

  return { estado: 'sin_correspondencia', accountId: null };
}
