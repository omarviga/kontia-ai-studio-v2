// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Modal de detalle de un CFDI
 * ---------------------------------------------------------------------------
 * Solo lectura. Muestra todo lo que trae `CfdiUnificado` de forma legible.
 * Los campos opcionales (subtotal, IVA, serie, folio, timbre, xmlUrl, pdfUrl,
 * régimen fiscal) se renderizan solo si existen; no rompen si faltan.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X, Copy, Check, ArrowRight, FileText, Building2, User,
  ShieldCheck, Tag, Download,
} from 'lucide-react';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import { PagoDesdeBuzon } from './PagoDesdeBuzon';
import { ContabilizarDesdeBuzon } from './ContabilizarDesdeBuzon';
import type { CfdiUnificado } from '@/kontia/services/contabilidad/adaptadorCfdi';

const TIPO_LABEL: Record<string, string> = {
  I: 'Ingreso', E: 'Egreso', T: 'Traslado', N: 'Nómina', P: 'Pago',
};

const dinero = (n: number | undefined, m: string) =>
  n == null ? '—' : n.toLocaleString('es-MX', { style: 'currency', currency: m || 'MXN', maximumFractionDigits: 2 });

const fmtFecha = (f?: string) => (f ? f.slice(0, 10).split('-').reverse().join('/') : '—');

/** Campos opcionales que podrían venir del adaptador; se renderizan solo si existen. */
type ExtendedCfdi = CfdiUnificado & {
  subtotal?: number;
  iva?: number;
  serie?: string;
  folio?: string;
  usoCfdi?: string;
  metodoPago?: string;
  formaPago?: string;
  tipoCambio?: number;
  emisor: CfdiUnificado['emisor'] & { regimenFiscal?: string };
  receptor: CfdiUnificado['receptor'] & { regimenFiscal?: string };
  timbre?: { fechaTimbrado?: string; noCertificadoSat?: string; selloSat?: string };
  estadoCierre: CfdiUnificado['estadoCierre'] & { fiscal?: string };
  xmlUrl?: string;
  pdfUrl?: string;
};

interface Props {
  cfdi: CfdiUnificado | null;
  onClose: () => void;
  /** Opcional: si se pasa, aparece el botón "Clasificar". */
  onClasificar?: (cfdi: CfdiUnificado) => void;
  /** Opcional: para saber si el CFDI es emitido por la entidad activa. */
  rfcEntidad?: string;
}

export function FacturaDetailModal({ cfdi, onClose, onClasificar, rfcEntidad }: Props) {
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!cfdi) return;
    setCopied(false);
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [cfdi, onClose]);

  if (!cfdi) return null;

  const data = cfdi as ExtendedCfdi;
  const emitida = rfcEntidad
    ? cfdi.emisor.rfc.toUpperCase() === rfcEntidad.toUpperCase()
    : false;
  const contraparte = emitida ? cfdi.receptor : cfdi.emisor;

  async function copyUuid() {
    try {
      await navigator.clipboard.writeText(cfdi!.uuid);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard no disponible */ }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cerrar modal"
        onClick={onClose}
        className="absolute inset-0 bg-black/50 backdrop-blur-[2px]"
      />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="factura-detail-title"
        className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-outline-variant bg-surface shadow-2xl"
      >
        {/* Header */}
        <header className="flex items-start justify-between gap-3 border-b border-outline-variant px-5 py-4">
          <div className="min-w-0">
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <Badge variant={emitida ? 'info' : 'neutral'}>
                {emitida ? 'Emitida' : 'Recibida'}
              </Badge>
              <Badge variant="neutral">{TIPO_LABEL[cfdi.cfdiType] ?? cfdi.cfdiType}</Badge>
              <span className="font-mono text-[11px] text-on-surface-variant">{fmtFecha(cfdi.fecha)}</span>
            </div>
            <h2 id="factura-detail-title" className="truncate font-headline-sm text-on-surface">
              {contraparte.nombre ?? contraparte.rfc}
            </h2>
            <p className="truncate font-mono text-[11px] text-on-surface-variant">{contraparte.rfc}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="rounded-full p-1.5 text-on-surface-variant hover:bg-surface-container focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Monto destacado */}
        <div className="border-b border-outline-variant bg-surface-container-lowest px-5 py-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">Total</p>
              <p className="font-headline-md text-on-surface">
                {dinero(cfdi.total, cfdi.moneda)}{' '}
                <span className="font-label-sm text-on-surface-variant">{cfdi.moneda}</span>
              </p>
              {(data.subtotal != null || data.iva != null) && (
                <p className="mt-0.5 font-body-sm text-on-surface-variant">
                  {data.subtotal != null && <>Subtotal {dinero(data.subtotal, cfdi.moneda)}</>}
                  {data.subtotal != null && data.iva != null && ' · '}
                  {data.iva != null && <>IVA {dinero(data.iva, cfdi.moneda)}</>}
                </p>
              )}
            </div>
            {cfdi.estadoCierre.contable && (
              <Badge variant={cfdi.estadoCierre.contable === 'contabilizada' ? 'success' : 'warning'}>
                {cfdi.estadoCierre.contable === 'contabilizada' ? 'Revisada' : 'Por revisar'}
              </Badge>
            )}
          </div>
        </div>

        {/* Cuerpo scrollable */}
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <PartyCard
              icon={<Building2 />}
              title="Emisor"
              nombre={cfdi.emisor.nombre}
              rfc={cfdi.emisor.rfc}
              extra={data.emisor.regimenFiscal}
              extraLabel="Régimen"
            />
            <PartyCard
              icon={<User />}
              title="Receptor"
              nombre={cfdi.receptor.nombre}
              rfc={cfdi.receptor.rfc}
              extra={data.receptor.regimenFiscal}
              extraLabel="Régimen"
            />
          </div>

          <DetailCard icon={<FileText />} title="Comprobante">
            <Row label="UUID" value={<span className="break-all font-mono text-[12px]">{cfdi.uuid}</span>} />
            <Row label="Tipo" value={TIPO_LABEL[cfdi.cfdiType] ?? cfdi.cfdiType} />
            <Row label="Fecha" value={fmtFecha(cfdi.fecha)} />
            {data.serie && <Row label="Serie" value={data.serie} />}
            {data.folio && <Row label="Folio" value={data.folio} />}
            {data.usoCfdi && <Row label="Uso CFDI" value={data.usoCfdi} />}
            {data.metodoPago && <Row label="Método de pago" value={data.metodoPago} />}
            {data.formaPago && <Row label="Forma de pago" value={data.formaPago} />}
            {data.tipoCambio && <Row label="Tipo de cambio" value={data.tipoCambio.toFixed(4)} />}
          </DetailCard>

          {data.timbre && (
            <DetailCard icon={<ShieldCheck />} title="Timbre fiscal digital">
              {data.timbre.fechaTimbrado && (
                <Row label="Fecha de timbrado" value={fmtFecha(data.timbre.fechaTimbrado)} />
              )}
              {data.timbre.noCertificadoSat && (
                <Row label="No. certificado SAT" value={<span className="font-mono text-[12px]">{data.timbre.noCertificadoSat}</span>} />
              )}
              {data.timbre.selloSat && (
                <Row
                  label="Sello SAT"
                  value={<span className="break-all font-mono text-[10px] text-on-surface-variant">{data.timbre.selloSat.slice(0, 80)}…</span>}
                />
              )}
            </DetailCard>
          )}

          {(cfdi.estadoCierre.contable || data.estadoCierre.fiscal) && (
            <DetailCard icon={<Tag />} title="Estado de cierre">
              {cfdi.estadoCierre.contable && <Row label="Contable" value={cfdi.estadoCierre.contable} />}
              {data.estadoCierre.fiscal && <Row label="Fiscal" value={data.estadoCierre.fiscal} />}
            </DetailCard>
          )}

          {/* Encargo 2026-12-10: contabilizar sin salir del buzón. */}
          <DetailCard icon={<FileText />} title="Contabilidad de esta factura">
            <ContabilizarDesdeBuzon uuid={cfdi.uuid} />
          </DetailCard>

          {/* Encargo 2026-12-10: cobro sin salir del buzón. Solo emitidas. */}
          {emitida && cfdi.cfdiType === 'I' && cfdi.id && (
            <DetailCard icon={<ShieldCheck />} title="Cobro de esta factura">
              <PagoDesdeBuzon
                cfdiId={cfdi.id}
                uuid={cfdi.uuid}
                total={cfdi.total}
                moneda={cfdi.moneda}
                paymentMethod={data.metodoPago ?? null}
              />
            </DetailCard>
          )}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant bg-surface px-5 py-3">
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={copyUuid}>
              {copied ? <Check className="mr-1 h-4 w-4" /> : <Copy className="mr-1 h-4 w-4" />}
              {copied ? 'Copiado' : 'Copiar UUID'}
            </Button>
            {data.xmlUrl && (
              <Button variant="secondary" onClick={() => window.open(data.xmlUrl, '_blank', 'noopener')}>
                <Download className="mr-1 h-4 w-4" /> XML
              </Button>
            )}
            {data.pdfUrl && (
              <Button variant="secondary" onClick={() => window.open(data.pdfUrl, '_blank', 'noopener')}>
                <Download className="mr-1 h-4 w-4" /> PDF
              </Button>
            )}
          </div>
          {onClasificar && (
            <Button variant="primary" onClick={() => { onClose(); onClasificar(cfdi); }}>
              Clasificar <ArrowRight className="ml-1 h-4 w-4" />
            </Button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

/* ─── Subcomponentes ─────────────────────────────────────────────────────── */

function PartyCard({
  icon, title, nombre, rfc, extra, extraLabel,
}: {
  icon: React.ReactNode;
  title: string;
  nombre: string | null | undefined;
  rfc: string;
  extra?: string;
  extraLabel?: string;
}) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3">
      <div className="mb-1 flex items-center gap-1.5 text-on-surface-variant">
        <span className="[&_svg]:h-3.5 [&_svg]:w-3.5">{icon}</span>
        <span className="font-label-xs uppercase tracking-wide">{title}</span>
      </div>
      <p className="font-body-sm font-semibold text-on-surface">{nombre ?? '—'}</p>
      <p className="font-mono text-[11px] text-on-surface-variant">{rfc}</p>
      {extra && <p className="mt-1 font-label-xs text-on-surface-variant">{extraLabel}: {extra}</p>}
    </div>
  );
}

function DetailCard({
  icon, title, children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest">
      <div className="flex items-center gap-1.5 border-b border-outline-variant px-3 py-2 text-on-surface-variant">
        <span className="[&_svg]:h-3.5 [&_svg]:w-3.5">{icon}</span>
        <span className="font-label-xs uppercase tracking-wide">{title}</span>
      </div>
      <dl className="grid gap-1.5 px-3 py-2.5 font-body-sm">{children}</dl>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-2">
      <dt className="col-span-1 text-on-surface-variant">{label}</dt>
      <dd className="col-span-2 text-on-surface">{value}</dd>
    </div>
  );
}