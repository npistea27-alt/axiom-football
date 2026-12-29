/**
 * Métricas del panel de inicio.
 *
 * Módulo puro (sin DOM) para poder probar el conteo con datasets reales. Solo
 * informa lo que se puede verificar con los datos almacenados: no inventa
 * partidos analizables, ni revisiones, ni apuestas aprobadas.
 */

import { getMatchHistoryInputs } from "./historical-store.js";

export const PENDING_REVIEW_STATUSES = ["NS", "TBD"];
export const DEFAULT_MIN_SAMPLE = 8;

function asList(fixtures) {
  return Array.isArray(fixtures) ? fixtures : [];
}

export function countAnalyzableFixtures(fixtures, { dataset = [], minSample = DEFAULT_MIN_SAMPLE } = {}) {
  const sample = Number.isInteger(minSample) && minSample > 0 ? minSample : DEFAULT_MIN_SAMPLE;
  const history = Array.isArray(dataset) ? dataset : [];

  return asList(fixtures).filter((fixture) => {
    if (!fixture || !fixture.home || !fixture.away) return false;

    // Sin liga verificable no se puede contrastar el histórico: el almacén
    // trataría `null` como "cualquier competición" y contaría partidos ajenos.
    const leagueId = Number(fixture.leagueId);
    if (!Number.isFinite(leagueId) || leagueId <= 0) return false;

    const inputs = getMatchHistoryInputs(history, {
      homeTeamId: fixture.home.id ?? null,
      awayTeamId: fixture.away.id ?? null,
      leagueId,
      referenceDate: fixture.date || new Date().toISOString(),
      limit: sample
    });

    return inputs.homeMatches.length >= sample && inputs.awayMatches.length >= sample;
  }).length;
}

export function countPendingReview(fixtures) {
  return asList(fixtures).filter((fixture) => {
    const status = String(fixture?.status || "NS").toUpperCase();
    return PENDING_REVIEW_STATUSES.includes(status);
  }).length;
}

export function summarizeDashboardMetrics(fixtures, options = {}) {
  return {
    analyzable: countAnalyzableFixtures(fixtures, options),
    pendingReview: countPendingReview(fixtures),
    approved: 0
  };
}
