// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cliente de la API de SW (Smarter Web) para recuperar XML por UUID
 * ---------------------------------------------------------------------------
 * CONTRATO VERIFICADO EN LA DOCUMENTACIÓN PÚBLICA (2026-10-20)
 *
 *   POST {base}/v2/security/authenticate
 *     body: { user, password }
 *     → { data: { token, expires_in }, status: 'success' }
 *
 *   GET {base}/datawarehouse/v1/live/{uuid}
 *     Authorization: Bearer <token>
 *     → { data: { records: [ { uuid, urlXml, urlPDF, ... } ] }, status: 'success' }
 *
 *   Si el UUID no existe, no está bien escrito o NO fue timbrado con la cuenta autenticada, la
 *   respuesta sigue siendo `status: success` con `records: []`. Eso NO es un error de red: es un
 *   «no encontrado» que el llamador debe reportar como tal.
 *
 * ADVERTENCIA HONESTA
 *
 * El datawarehouse de SW contiene los CFDI **timbrados con SW**. Si los comprobantes a recuperar
 * fueron timbrados con otro PAC (p. ej. MAS0810247C0), la API responderá `records: []`. El cliente
 * distingue «no encontrado» de «error» para no confundir al usuario.
 */

export interface SwCredenciales {
  user: string;
  password: string;
  /** Por omisión: https://api.sw.com.mx (producción). Pruebas: https://api.test.sw.com.mx */
  baseUrl?: string;
  /** Token infinito opcional: si existe, no se autentica con usuario/contraseña. */
  tokenInfinito?: string;
  fetchImpl?: typeof fetch;
}

export interface SwToken {
  token: string;
  expiresIn: number;
}

export interface SwRegistroXml {
  uuid: string;
  urlXml: string;
  urlPdf: string | null;
  emisorRfc: string;
  receptorRfc: string;
  fecha: string;
  total: number | null;
  estado: string;
  version: string;
}

const BASE_PRODUCCION = 'https://api.sw.com.mx';

export class SwClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly user: string;
  private readonly password: string;
  private token: string | null;
  private expiraEn: number;

  constructor(credenciales: SwCredenciales) {
    this.baseUrl = (credenciales.baseUrl ?? BASE_PRODUCCION).replace(/\/$/, '');
    this.fetchImpl = credenciales.fetchImpl ?? fetch;
    this.user = credenciales.user;
    this.password = credenciales.password;
    this.token = credenciales.tokenInfinito ?? null;
    // Un token infinito no expira; uno normal se renueva con margen.
    this.expiraEn = credenciales.tokenInfinito ? Number.MAX_SAFE_INTEGER : 0;
  }

  /** Autentica y guarda el token en memoria. */
  async autenticar(): Promise<SwToken> {
    if (this.user === '' || this.password === '') {
      throw new Error('SW requiere SW_USER y SW_PASSWORD (o SW_TOKEN para token infinito).');
    }
    const respuesta = await this.fetchImpl(`${this.baseUrl}/v2/security/authenticate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ user: this.user, password: this.password }),
    });
    const cuerpo = (await respuesta.json()) as {
      status?: string;
      message?: string;
      data?: { token?: string; expires_in?: number };
    };
    if (!respuesta.ok || cuerpo.status !== 'success' || !cuerpo.data?.token) {
      throw new Error(
        `SW autenticación falló (HTTP ${respuesta.status}): ${cuerpo.message ?? 'sin detalle'}`
      );
    }
    this.token = cuerpo.data.token;
    this.expiraEn = Date.now() + (cuerpo.data.expires_in ?? 7200) * 1000;
    return { token: this.token, expiresIn: cuerpo.data.expires_in ?? 7200 };
  }

  private async tokenVigente(): Promise<string> {
    if (this.token && Date.now() < this.expiraEn - 60_000) return this.token;
    const { token } = await this.autenticar();
    return token;
  }

  /**
   * Recupera el registro del XML por UUID.
   *
   * @returns el registro, o `null` si SW no lo tiene en su datawarehouse (no es error).
   */
  async recuperarPorUuid(uuid: string): Promise<SwRegistroXml | null> {
    const token = await this.tokenVigente();
    const respuesta = await this.fetchImpl(
      `${this.baseUrl}/datawarehouse/v1/live/${encodeURIComponent(uuid)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      }
    );
    const cuerpo = (await respuesta.json()) as {
      status?: string;
      message?: string;
      data?: { records?: Array<Record<string, unknown>> };
    };
    if (!respuesta.ok || cuerpo.status !== 'success') {
      throw new Error(
        `SW consulta falló (HTTP ${respuesta.status}): ${cuerpo.message ?? 'sin detalle'}`
      );
    }
    const registros = cuerpo.data?.records ?? [];
    if (registros.length === 0) return null;
    const r = registros[0];
    const texto = (v: unknown) => (typeof v === 'string' ? v : '');
    const numero = (v: unknown) => {
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? n : null;
    };
    return {
      uuid: texto(r.uuid) || uuid,
      urlXml: texto(r.urlXml),
      urlPdf: texto(r.urlPDF) || null,
      emisorRfc: texto(r.emisorRfc),
      receptorRfc: texto(r.receptorRfc),
      fecha: texto(r.fecha),
      total: numero(r.total),
      estado: texto(r.status),
      version: texto(r.version),
    };
  }

  /** Descarga el XML desde la URL firmada que devuelve SW. */
  async descargarXml(urlXml: string): Promise<string> {
    if (!/^https:\/\//.test(urlXml)) {
      throw new Error('SW devolvió una urlXml que no es HTTPS; se rechaza por seguridad.');
    }
    const respuesta = await this.fetchImpl(urlXml, { method: 'GET' });
    if (!respuesta.ok) {
      throw new Error(`No se pudo descargar el XML (HTTP ${respuesta.status}).`);
    }
    const contenido = await respuesta.text();
    if (!contenido.includes('<cfdi:Comprobante') && !contenido.includes('<Comprobante')) {
      throw new Error('La descarga no parece un CFDI XML.');
    }
    return contenido;
  }
}
