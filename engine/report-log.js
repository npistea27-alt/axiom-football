/**
 * Registro local de informes: guarda una foto de lo que el modelo dijo en un
 * instante (con su procedencia y su manifiesto) para poder auditarlo después.
 * No liquida ni calcula ROI: eso exige resultados verificados.
 */

import { retrospectiveSummary } from "./report-export.js";

export const REPORT_LOG_LIMIT = 100;

function selectionSummary(selection) {
  return {
    label: selection.label,
    probability: selection.probability,
    fairOdds: selection.fairOdds,
    push: selection.push ?? 0
  };
}

export function snapshotFromReport(report, { competition = null, savedAt = new Date().toISOString(), historical = null } = {}) {
  if (!report) return null;
  const families = Array.isArray(report.families) ? report.families : [];
  const markets = [];
  for (const family of families) {
    for (const market of family.markets ?? []) {
      if (!market.available) continue;
      markets.push({
        familyId: family.id,
        marketId: market.id,
        label: market.label,
        model: market.model,
        settlement: market.settlement?.id ?? null,
        selections: (market.probabilities ?? []).map(selectionSummary)
      });
    }
  }
  const manifest = report.traceability?.manifest ?? null;

  return {
    id: `${report.teams.home.id ?? "?"}-${report.teams.away.id ?? "?"}-${report.referenceDate}`,
    savedAt,
    // La foto guardada conserva la marca de retrospectivo: dentro de un mes no
    // habrá forma de saberlo si no viaja con los datos.
    retrospective: retrospectiveSummary(historical),
    competition,
    leagueId: report.leagueId,
    kickoff: report.referenceDate,
    status: report.status,
    blocked: Boolean(report.blocked),
    mode: report.traceability?.mode ?? null,
    provenance: {
      label: report.provenance?.label ?? null,
      usedOrigin: report.provenance?.usedOrigin ?? null,
      verification: report.provenance?.verification ?? null
    },
    records: { ...(report.traceability?.records ?? {}) },
    manifest: manifest
      ? { leagueId: manifest.leagueId, season: manifest.season, fixtures: manifest.fixtures, status: manifest.status, checksum: manifest.checksum }
      : null,
    teams: {
      home: { id: report.teams.home.id, name: report.teams.home.name },
      away: { id: report.teams.away.id, name: report.teams.away.name }
    },
    markets
  };
}

export function appendSnapshot(list, snapshot, { limit = REPORT_LOG_LIMIT } = {}) {
  const current = Array.isArray(list) ? list : [];
  if (!snapshot) return current.slice();
  const next = current.filter((entry) => entry?.id !== snapshot.id);
  next.unshift(snapshot);
  return next.slice(0, limit);
}

export function summarizeSnapshots(list) {
  const entries = Array.isArray(list) ? list : [];
  const withMarkets = entries.filter((entry) => (entry?.markets?.length ?? 0) > 0);
  const families = new Set();
  for (const entry of withMarkets) {
    for (const market of entry.markets) families.add(market.familyId);
  }
  return {
    total: entries.length,
    withMarkets: withMarkets.length,
    blocked: entries.filter((entry) => entry?.blocked).length,
    families: [...families],
    lastSavedAt: entries[0]?.savedAt ?? null
  };
}
