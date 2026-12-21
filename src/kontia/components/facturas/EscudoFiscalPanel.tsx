import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Scale,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { DiagnosticoEscudoFiscal } from "@/kontia/services/fiscal/escudoFiscalDrawer";
import type { DeducibilidadCfdiResultado } from "@/kontia/services/contabilidad/motorDeducibilidad";

const fmtMxn = (n: number) =>
  n.toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: 2,
  });

const ETIQUETA_DICTAMEN: Record<
  DeducibilidadCfdiResultado["status"],
  { texto: string; tono: string }
> = {
  DEDUCTIBLE: {
    texto: "Deducible 100%",
    tono: "bg-success-container text-on-success-container",
  },
  PARCIALMENTE_DEDUCIBLE: {
    texto: "Parcialmente deducible",
    tono: "bg-warning-container text-on-warning-container",
  },
  OBSERVADO: {
    texto: "Observado · requiere revisión",
    tono: "bg-warning-container text-on-warning-container",
  },
  NO_DEDUCTIBLE: {
    texto: "No deducible",
    tono: "bg-error-container text-on-error-container",
  },
  NOT_APPLICABLE: {
    texto: "No aplica deducción de gastos",
    tono: "bg-surface-container text-on-surface-variant",
  },
};

function DictamenDeducibilidadResumen({
  dictamen,
}: {
  dictamen: DeducibilidadCfdiResultado | undefined;
}) {
  if (!dictamen || dictamen.status === "NOT_APPLICABLE") return null;

  const meta = ETIQUETA_DICTAMEN[dictamen.status];
  const pct =
    dictamen.porcentajeDeducible !== undefined ? ` (${dictamen.porcentajeDeducible}%)` : "";
  const tieneIvaPpd = (dictamen.ivaDiferidoPpd ?? 0) > 0;
  const acciones = dictamen.accionesCorrectivas ?? [];

  return (
    <div
      aria-label="Dictamen automático de deducibilidad"
      className="mt-3 rounded-lg border border-outline-variant bg-surface p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 font-label-sm font-semibold text-on-surface">
          <Scale className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          Dictamen de deducibilidad LISR / LIVA
        </span>
        <span className={`rounded px-2 py-0.5 font-label-xs font-semibold ${meta.tono}`}>
          {dictamen.status === "PARCIALMENTE_DEDUCIBLE" ? `${meta.texto}${pct}` : meta.texto}
        </span>
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <dt className="font-label-xs text-on-surface-variant">Subtotal deducible</dt>
          <dd className="font-label-sm font-semibold text-on-surface">
            {fmtMxn(dictamen.deductibleAmount)}
          </dd>
        </div>
        <div>
          <dt className="font-label-xs text-on-surface-variant">No deducible</dt>
          <dd className="font-label-sm font-semibold text-on-surface">
            {fmtMxn(dictamen.nonDeductibleAmount)}
          </dd>
        </div>
        <div>
          <dt className="font-label-xs text-on-surface-variant">IVA acreditable</dt>
          <dd className="font-label-sm font-semibold text-on-surface">
            {fmtMxn(dictamen.ivaAccreditable)}
          </dd>
        </div>
        <div>
          <dt className="font-label-xs text-on-surface-variant">
            {tieneIvaPpd ? "IVA pendiente (PPD)" : "IVA no acreditable"}
          </dt>
          <dd className="font-label-sm font-semibold text-on-surface">
            {fmtMxn(tieneIvaPpd ? (dictamen.ivaDiferidoPpd ?? 0) : dictamen.ivaNonAccreditable)}
          </dd>
        </div>
      </dl>

      {acciones.length > 0 && (
        <ul className="mt-2.5 space-y-1 border-t border-outline-variant/60 pt-2">
          {acciones.slice(0, 3).map((acc, idx) => (
            <li
              key={idx}
              className="flex items-start gap-1.5 font-label-xs text-on-surface-variant"
            >
              <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
              <span>{acc}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EscudoFiscalPanel({
  diagnostico,
  cargando,
}: {
  diagnostico: DiagnosticoEscudoFiscal | null;
  cargando: boolean;
}) {
  if (cargando) {
    return (
      <div
        className="mb-3 flex items-center gap-2 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-2.5 font-body-sm text-on-surface-variant"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin shrink-0" />
        <span>Verificando escudo fiscal (efectivo, combustibles, 69-B SAT, UsoCFDI y REP)…</span>
      </div>
    );
  }

  if (!diagnostico) return null;

  if (diagnostico.alertas.length === 0) {
    return (
      <section
        aria-label="Escudo fiscal preventivo"
        className="mb-3 rounded-xl border border-success/35 bg-success-container/20 px-4 py-2.5"
      >
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <p className="font-body-sm text-on-surface">
            Escudo fiscal limpio: sin efectivo mayor a $2,000, sin riesgo en lista 69-B ni PPD sin
            REP.
          </p>
        </div>
        <DictamenDeducibilidadResumen dictamen={diagnostico.dictamenDeducibilidad} />
      </section>
    );
  }

  return (
    <section
      aria-label="Escudo fiscal preventivo"
      className="mb-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert
            className={`h-4 w-4 shrink-0 ${diagnostico.tieneCriticos ? "text-error" : "text-warning"}`}
            aria-hidden="true"
          />
          <h3 className="font-headline-sm">Escudo fiscal preventivo</h3>
        </div>
        <span
          className={`rounded px-2 py-0.5 font-label-xs font-semibold ${
            diagnostico.tieneCriticos
              ? "bg-error-container text-on-error-container"
              : "bg-warning-container text-on-warning-container"
          }`}
        >
          {diagnostico.alertas.length} alerta(s)
        </span>
      </div>

      <ul className="mt-3 space-y-2">
        {diagnostico.alertas.map((a) => {
          const esCritico = a.severidad === "critico";
          return (
            <li
              key={a.codigo}
              className={`flex items-start gap-2 rounded-lg border p-2.5 ${
                esCritico
                  ? "border-error/45 bg-error-container/25"
                  : "border-warning/45 bg-warning-container/20"
              }`}
            >
              {esCritico ? (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-error" aria-hidden="true" />
              ) : (
                <AlertTriangle
                  className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                  aria-hidden="true"
                />
              )}
              <div className="min-w-0">
                <p
                  className={`font-label-sm font-semibold ${esCritico ? "text-error" : "text-warning"}`}
                >
                  {a.titulo}
                </p>
                <p className="mt-0.5 font-body-sm text-on-surface">{a.detalle}</p>
                <p className="mt-1 font-label-xs text-on-surface-variant">{a.fundamento}</p>
                {a.accionCorrectiva && (
                  <p className="mt-1 font-label-xs font-medium text-on-surface">
                    Acción: {a.accionCorrectiva}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <DictamenDeducibilidadResumen dictamen={diagnostico.dictamenDeducibilidad} />
    </section>
  );
}
