// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Registry de proveedores de Open Banking
 * ---------------------------------------------------------------------------
 * Resuelve el proveedor activo por configuración, con el sandbox como valor por omisión. Así el
 * pipeline funciona hoy sin credenciales y se cambia a Belvo sin tocar el código de negocio:
 *
 *   KONTIA_OPENBANKING_PROVIDER=belvo
 *   BELVO_SECRET_ID=...
 *   BELVO_SECRET_PASSWORD=...
 *   BELVO_WEBHOOK_TOKEN=...        (opcional; token Basic/Bearer configurado en el dashboard)
 *
 * Si se pide Belvo sin credenciales, falla con un mensaje explícito en lugar de intentar una
 * conexión que no puede funcionar.
 */
import type { NombreProveedorOpenBanking, OpenBankingProvider } from './contrato';
import { sandboxProvider } from './sandbox';
import { crearBelvoProvider } from './belvo';

function leerEntorno(clave: string): string {
  try {
    return String((import.meta as unknown as { env?: Record<string, string> }).env?.[clave] ?? '');
  } catch {
    return '';
  }
}

export function resolverProveedor(nombre?: NombreProveedorOpenBanking): OpenBankingProvider {
  const desdeEntorno = leerEntorno('KONTIA_OPENBANKING_PROVIDER');
  const elegido: string = nombre ?? (desdeEntorno || 'sandbox');

  if (elegido === 'sandbox') return sandboxProvider;

  if (elegido === 'belvo') {
    const secretId = leerEntorno('BELVO_SECRET_ID');
    const secretPassword = leerEntorno('BELVO_SECRET_PASSWORD');
    if (!secretId || !secretPassword) {
      throw new Error(
        'Proveedor «belvo» seleccionado pero faltan credenciales: configura BELVO_SECRET_ID y ' +
          'BELVO_SECRET_PASSWORD (sandbox y producción usan credenciales distintas).'
      );
    }
    return crearBelvoProvider({
      secretId,
      secretPassword,
      baseUrl: leerEntorno('BELVO_API_URL') || undefined,
      webhookToken: leerEntorno('BELVO_WEBHOOK_TOKEN') || undefined,
    });
  }

  throw new Error(`Proveedor de Open Banking desconocido: «${elegido}».`);
}
