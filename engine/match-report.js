/**
 * Informe de partido: reúne disponibilidad de datos, forma reciente y la
 * evaluación multimercado. No calcula probabilidades propias: delega en
 * `evaluateMarkets` para no duplicar motores ni mezclar familias.
 */

import { evaluateMarkets } from "./market-catalog.js";

export const MODEL_STATUS = "NO_VALIDADO";

export const DATA_ORIGIN = Object.freeze({
  REAL: "REAL",
  TEST: "SYNTHETIC_TEST_FIXTURE",
  MIXED: "MIXED",
  NONE: "NONE"
});

export const DATA_ORIGIN_LABELS = Object.freeze({
  REAL: "Datos reales importados",
  SYNTHETIC_TEST_FIXTURE: "Datos de prueba (no reales)",
  MIXED: "Datos reales y de prueba mezclados",
  NONE: "Sin datos"
});

export const IMPORT_HINTS = Object.freeze({
  RESULT:
    "Importa partidos finalizados con goles de ambos equipos (mínimo 8 por equipo) para 1X2, goles y ambos marcan.",
  CORNERS: "Importa corners por equipo; para los mercados de mitad, corners de 1T y 2T.",
  CARDS: "Importa amarillas y rojas por equipo; para los mercados de mitad, tarjetas de 1T y 2T.",
  SHOTS: "Importa tiros totales y tiros a puerta por equipo.",
  PLAYERS: "Importa estadísticas por jugador con al menos 5 apariciones."
});

function sourceOf(record) {
  const value = record?.dataSource ?? record?.source ?? null;
  return typeof value === "string" ? value : null;
}

function timeOf(record) {
  const value = new Date(record?.date ?? NaN).getTime();
  return Number.isFinite(value) ? value : null;
}

function isPlayed(record) {
  return Number.isFinite(record?.homeGoals) && Number.isFinite(record?.awayGoals);
}

function originOf(records) {
  const real = records.filter((record) => sourceOf(record) === DATA_ORIGIN.REAL).length;
  const test = records.length - real;
  const origin = real > 0 && test > 0 ? DATA_ORIGIN.MIXED : real > 0 ? DATA_ORIGIN.REAL : test > 0 ? DATA_ORIGIN.TEST : DATA_ORIGIN.NONE;
  return { real, test, origin, label: DATA_ORIGIN_LABELS[origin] };
}

function outcomeFor(record, teamId) {
  if (!isPlayed(record)) return null;
  const atHome = record.homeTeamId === teamId;
  const goalsFor = atHome ? record.homeGoals : record.awayGoals;
  const goalsAgainst = atHome ? record.awayGoals : record.homeGoals;
  return {
    goalsFor,
    goalsAgainst,
    outcome: goalsFor > goalsAgainst ? "W" : goalsFor < goalsAgainst ? "L" : "D"
  };
}

function average(values) {
  if (values.length === 0) return null;
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2));
}

function summarizeTeam(matches, teamId, formSize) {
  const played = matches.filter(isPlayed);
  const sorted = [...played].sort((a, b) => (timeOf(b) ?? 0) - (timeOf(a) ?? 0));
  const form = sorted.slice(0, formSize).map((record) => {
    const atHome = record.homeTeamId === teamId;
    const result = outcomeFor(record, teamId);
    return {
      date: record.date,
      opponent: atHome ? record.awayTeamName : record.homeTeamName,
      venue: atHome ? "home" : "away",
      goalsFor: result.goalsFor,
      goalsAgainst: result.goalsAgainst,
      outcome: result.outcome
    };
  });

  const split = (venue) =>
    played.filter((record) => (venue === "home" ? record.homeTeamId : record.awayTeamId) === teamId);

  const homeMatches = split("home");
  const awayMatches = split("away");
  const summaryFor = (list) => ({
    matches: list.length,
    goalsFor: average(list.map((record) => (record.homeTeamId === teamId ? record.homeGoals : record.awayGoals))),
    goalsAgainst: average(list.map((record) => (record.homeTeamId === teamId ? record.awayGoals : record.homeGoals)))
  });

  const outcomes = played.map((record) => outcomeFor(record, teamId).outcome);
  const dates = played.map(timeOf).filter((value) => value !== null);

  return {
    matches: played.length,
    withStats: matches.filter((record) => record?.stats && (record.stats.home || record.stats.away)).length,
    wins: outcomes.filter((value) => value === "W").length,
    draws: outcomes.filter((value) => value === "D").length,
    losses: outcomes.filter((value) => value === "L").length,
    goalsFor: average(played.map((record) => outcomeFor(record, teamId).goalsFor)),
    goalsAgainst: average(played.map((record) => outcomeFor(record, teamId).goalsAgainst)),
    firstDate: dates.length > 0 ? new Date(Math.min(...dates)).toISOString() : null,
    lastDate: dates.length > 0 ? new Date(Math.max(...dates)).toISOString() : null,
    competitions: [...new Set(matches.map((record) => record.leagueId).filter((value) => Number.isFinite(value)))].sort(
      (a, b) => a - b
    ),
    venueSplit: { home: summaryFor(homeMatches), away: summaryFor(awayMatches) },
    form
  };
}

function headToHead(records, homeTeamId, awayTeamId) {
  const meetings = records.filter(
    (record) =>
      (record.homeTeamId === homeTeamId && record.awayTeamId === awayTeamId) ||
      (record.homeTeamId === awayTeamId && record.awayTeamId === homeTeamId)
  );
  let homeWins = 0;
  let awayWins = 0;
  let draws = 0;
  for (const record of meetings.filter(isPlayed)) {
    if (record.homeGoals === record.awayGoals) draws += 1;
    else if ((record.homeGoals > record.awayGoals) === (record.homeTeamId === homeTeamId)) homeWins += 1;
    else awayWins += 1;
  }
  return { matches: meetings.length, homeWins, draws, awayWins };
}

function familyAvailability(evaluation) {
  return evaluation.families.map((family) => {
    const missing = family.markets
      .filter((market) => !market.available)
      .map((market) => ({
        id: market.id,
        label: market.label,
        reason: market.reason || "Datos insuficientes.",
        importHint: IMPORT_HINTS[family.id] || "Importa estadísticas específicas de esta familia."
      }));
    return {
      id: family.id,
      label: family.label,
      available: family.summary.available,
      insufficient: family.summary.insufficient,
      total: family.summary.total,
      settlement: family.coverage?.settlement ?? null,
      markets: family.markets,
      missing
    };
  });
}

/**
 * @returns informe listo para pintar. `evaluation` es el resultado íntegro de
 * `evaluateMarkets`; la interfaz solo lo formatea.
 */
export function buildMatchReport({
  dataset = [],
  homeTeamId,
  awayTeamId,
  referenceDate = new Date().toISOString(),
  leagueId = null,
  cardSettlement = "STANDARD",
  formSize = 5
} = {}) {
  const reference = new Date(referenceDate);
  const referenceIso = Number.isFinite(reference.getTime()) ? reference.toISOString() : new Date().toISOString();
  const referenceMs = new Date(referenceIso).getTime();
  const history = (Array.isArray(dataset) ? dataset : []).filter((record) => {
    const time = timeOf(record);
    return time !== null && time <= referenceMs;
  });

  const isTeamId = (value) =>
    value !== null && value !== undefined && String(value).trim() !== "" && Number.isFinite(Number(value)) && Number(value) > 0;
  const hasTeams = isTeamId(homeTeamId) && isTeamId(awayTeamId);

  const teamMatches = (teamId) =>
    history.filter((record) => record.homeTeamId === teamId || record.awayTeamId === teamId);

  const homeMatches = isTeamId(homeTeamId) ? teamMatches(Number(homeTeamId)) : [];
  const awayMatches = isTeamId(awayTeamId) ? teamMatches(Number(awayTeamId)) : [];
  const scope = [...new Set([...homeMatches, ...awayMatches])];
  const provenance = originOf(scope);

  const teamName = (teamId, fallback) => {
    for (const record of [...scope].reverse()) {
      if (record.homeTeamId === teamId && record.homeTeamName) return record.homeTeamName;
      if (record.awayTeamId === teamId && record.awayTeamName) return record.awayTeamName;
    }
    return fallback;
  };

  let evaluation = null;
  if (hasTeams && scope.length > 0) {
    evaluation = evaluateMarkets({
      homeTeamId: Number(homeTeamId),
      awayTeamId: Number(awayTeamId),
      leagueId: Number.isFinite(Number(leagueId)) && Number(leagueId) > 0 ? Number(leagueId) : null,
      referenceDate: referenceIso,
      dataset: history,
      cardSettlement
    });
  }

  const notes = [];
  if (!hasTeams) notes.push("Selecciona equipo local y visitante para generar el informe.");
  if (scope.length === 0 && hasTeams) {
    notes.push("No hay partidos de estos equipos en los históricos guardados: importa su historial para evaluar.");
  }
  if (evaluation && provenance.origin !== DATA_ORIGIN.REAL) {
    const result = evaluation.families.find((family) => family.id === "RESULT");
    if (result && result.summary.available === 0) {
      notes.push(
        "1X2, goles y ambos marcan solo se evalúan con partidos marcados como REAL; los datos de prueba no alimentan el modelo de resultado."
      );
    }
  }
  if (provenance.origin === DATA_ORIGIN.MIXED) {
    notes.push("Hay datos reales y de prueba mezclados: el informe no distingue el origen de cada mercado.");
  }

  return {
    status: MODEL_STATUS,
    referenceDate: referenceIso,
    leagueId: Number.isFinite(Number(leagueId)) && Number(leagueId) > 0 ? Number(leagueId) : null,
    teams: {
      home: {
        id: Number.isFinite(Number(homeTeamId)) ? Number(homeTeamId) : null,
        name: teamName(Number(homeTeamId), "Local sin datos"),
        ...summarizeTeam(homeMatches, Number(homeTeamId), formSize)
      },
      away: {
        id: Number.isFinite(Number(awayTeamId)) ? Number(awayTeamId) : null,
        name: teamName(Number(awayTeamId), "Visitante sin datos"),
        ...summarizeTeam(awayMatches, Number(awayTeamId), formSize)
      }
    },
    headToHead: headToHead(history, Number(homeTeamId), Number(awayTeamId)),
    provenance,
    evaluation,
    families: evaluation ? familyAvailability(evaluation) : [],
    notes
  };
}
