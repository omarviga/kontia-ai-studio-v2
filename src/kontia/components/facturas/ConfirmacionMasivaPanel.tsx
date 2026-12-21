import { useState } from "react";
import { CheckCheck, ChevronDown, ChevronUp, Loader2, Lock, ShieldCheck } from "lucide-react";
import { Panel, PanelHeader } from "@/kontia/components/ui/panel";
import { Button } from "@/kontia/components/ui/button";
import { Badge } from "@/kontia/components/ui/badge";
import type {
  GrupoSugeridoSimilar,
  ResultadoAgrupacionMasiva,
} from "@/kontia/services/contabilidad/confirmacionMasiva";

const dinero = (n: number, moneda: string) =>
  n.toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    maximumFractionDigits: 2,
  });

export function ConfirmacionMasivaPanel({
  resultado,
  cargando = false,
  confirmandoKey = null,
  onConfirmarGrupo,
  onConfirmarTodosSimilares,
  titulo = "Confirmación masiva de sugeridos similares (con candados)",
  descripcion = "Solo agrupa CFDIs con regla firme o memoria confirmada (≥85%), sin mezcla de conceptos, sin modo sombra, sin 69-B ni efectivo > $2,000.",
}: {
  resultado: ResultadoAgrupacionMasiva | null;
  cargando?: boolean;
  confirmandoKey?: string | null;
  onConfirmarGrupo: (grupo: GrupoSugeridoSimilar) => void;
  onConfirmarTodosSimilares?: () => void;
  titulo?: string;
  descripcion?: string;
}) {
  const [verBloqueados, setVerBloqueados] = useState(false);

  if (cargando) {
    return (
      <Panel>
        <PanelHeader title={titulo} description={descripcion} />
        <div className="flex items-center gap-2 px-5 py-4 font-body-sm text-on-surface-variant">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Analizando sugeridos similares y aplicando candados fiscales…</span>
        </div>
      </Panel>
    );
  }

  if (!resultado) return null;

  const { gruposSimilares, gruposUnitarios, bloqueados, totalElegibles, totalBloqueados } =
    resultado;
  const totalEnSimilares = gruposSimilares.reduce((acc, g) => acc + g.count, 0);

  if (totalElegibles === 0 && totalBloqueados === 0) return null;

  return (
    <Panel>
      <PanelHeader
        title={titulo}
        description={descripcion}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="success">{totalElegibles} elegible(s)</Badge>
            <Badge variant="warning">
              <Lock className="mr-1 inline h-3 w-3" />
              {totalBloqueados} con candado
            </Badge>
            {onConfirmarTodosSimilares && totalEnSimilares >= 2 && (
              <Button
                size="sm"
                variant="primary"
                disabled={confirmandoKey !== null}
                onClick={onConfirmarTodosSimilares}
              >
                {confirmandoKey === "__ALL_SIMILARS__" ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCheck className="mr-1.5 h-3.5 w-3.5" />
                )}
                Confirmar todos ({totalEnSimilares})
              </Button>
            )}
          </div>
        }
      />

      <div className="space-y-4 px-5 py-4">
        {gruposSimilares.length > 0 ? (
          <div className="space-y-2">
            <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">
              Lotes similares listos ({gruposSimilares.length} grupo(s))
            </p>
            <ul className="space-y-2">
              {gruposSimilares.map((g) => (
                <li
                  key={g.key}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-body-md font-semibold text-on-surface">
                        {g.counterpartyName}
                      </span>
                      <span className="font-mono text-xs text-on-surface-variant">
                        {g.counterpartyRfc}
                      </span>
                      <Badge variant="info">{g.count} similares</Badge>
                      {g.advertenciasPpdCount > 0 && (
                        <Badge variant="warning">
                          {g.advertenciasPpdCount} PPD sin REP
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 font-body-sm text-on-surface-variant">
                      SAT <span className="font-mono font-semibold text-on-surface">{g.satGroupingCode}</span>
                      {g.satGroupName ? ` (${g.satGroupName})` : ""} · {g.targetSubmodule} ·{" "}
                      {dinero(g.totalMonto, g.currency)} · Confianza mín.{" "}
                      {Math.round(g.minConfidence * 100)}%
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={confirmandoKey !== null}
                    onClick={() => onConfirmarGrupo(g)}
                  >
                    {confirmandoKey === g.key ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                    )}
                    Confirmar {g.count} similares
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : totalElegibles > 0 ? (
          <p className="font-body-sm text-on-surface-variant">
            No hay lotes repetidos de 2 o más CFDIs del mismo emisor; los elegibles individuales
            aparecen abajo listos para confirmar sin candados bloqueantes.
          </p>
        ) : (
          <p className="font-body-sm text-on-surface-variant">
            Ningún comprobante pendiente supera todos los candados para confirmación masiva; revisa
            los bloqueados individualmente.
          </p>
        )}

        {gruposUnitarios.length > 0 && (
          <div className="space-y-2">
            <p className="font-label-xs uppercase tracking-wide text-on-surface-variant">
              Sugeridos individuales sin candados ({gruposUnitarios.length})
            </p>
            <ul className="space-y-1.5">
              {gruposUnitarios.map((g) => (
                <li
                  key={g.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-outline-variant px-3 py-2 font-body-sm"
                >
                  <div className="min-w-0">
                    <span className="font-semibold text-on-surface">{g.counterpartyName}</span>{" "}
                    <span className="font-mono text-xs text-on-surface-variant">
                      · {g.satGroupingCode} → {g.targetSubmodule}
                    </span>{" "}
                    <span className="text-on-surface-variant">
                      · {dinero(g.totalMonto, g.currency)} ({Math.round(g.minConfidence * 100)}%)
                    </span>
                    {g.advertenciasPpdCount > 0 && (
                      <span className="ml-2 font-label-xs text-warning">PPD sin REP</span>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={confirmandoKey !== null}
                    onClick={() => onConfirmarGrupo(g)}
                  >
                    Confirmar
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {bloqueados.length > 0 && (
          <div className="border-t border-outline-variant pt-3">
            <button
              type="button"
              onClick={() => setVerBloqueados((v) => !v)}
              className="flex items-center gap-1.5 font-label-sm font-semibold text-on-surface-variant hover:text-on-surface"
            >
              <Lock className="h-3.5 w-3.5" />
              <span>
                {bloqueados.length} comprobante(s) protegidos por candados (excluidos del lote)
              </span>
              {verBloqueados ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
            {verBloqueados && (
              <ul className="mt-2 space-y-1.5">
                {bloqueados.map(({ candidato, candados }) => (
                  <li
                    key={candidato.uuid}
                    className="rounded-lg border border-outline-variant/80 bg-surface-container-lowest px-3 py-2 font-body-sm"
                  >
                    <p className="font-semibold text-on-surface">
                      {candidato.counterpartyName || candidato.counterpartyRfc}{" "}
                      <span className="font-mono text-xs font-normal text-on-surface-variant">
                        ({candidato.uuid.slice(0, 8)}…) ·{" "}
                        {dinero(candidato.total, candidato.currency)}
                      </span>
                    </p>
                    <p className="mt-0.5 font-label-xs text-warning">{candados.join(" · ")}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
