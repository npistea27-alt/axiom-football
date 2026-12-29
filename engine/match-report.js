/**
 * Informe de partido: reúne disponibilidad de datos, forma reciente y la
 * evaluación multimercado. No calcula probabilidades propias: delega en
 * `evaluateMarkets` para no duplicar motores ni mezclar familias.
 */

import { MIXED_POLICY, PROVENANCE_MODES, evaluateMarkets, filterByScope } from "./market-catalog.js";
import { describeInstant } from "./time-zone.js";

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

export const REPORT_MODES = Object.freeze({
  REAL: PROVENANCE_MODES.REAL,
  TEST: PROVENANCE_MODES.TEST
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
  referenceDate = null,
  kickoff = null,
  timeZone = null,
  leagueId = null,
  season = null,
  leagueLabel = null,
  cardSettlement = "STANDARD",
  formSize = 5,
  includeSynthetic = false,
  mixedPolicy = MIXED_POLICY.BLOCK,
  manifests = []
} = {}) {
  const requested = kickoff || referenceDate || new Date().toISOString();
  const reference = new Date(requested);
  const referenceIso = Number.isFinite(reference.getTime()) ? reference.toISOString() : new Date().toISOString();
  const referenceMs = new Date(referenceIso).getTime();
  const referenceLabel = timeZone ? describeInstant(referenceIso, timeZone) : null;

  const isReal = (record) => sourceOf(record) === DATA_ORIGIN.REAL;
  // Frontera estricta: un partido que empieza en la referencia no es histórico.
  const history = (Array.isArray(dataset) ? dataset : []).filter((record) => {
    const time = timeOf(record);
    return time !== null && time < referenceMs;
  });
  const scopedHistory = includeSynthetic ? history : history.filter(isReal);

  const isTeamId = (value) =>
    value !== null && value !== undefined && String(value).trim() !== "" && Number.isFinite(Number(value)) && Number(value) > 0;
  const hasTeams = isTeamId(homeTeamId) && isTeamId(awayTeamId);

  const normalizedLeagueId = Number.isFinite(Number(leagueId)) && Number(leagueId) > 0 ? Number(leagueId) : null;
  const normalizedSeason = Number.isFinite(Number(season)) && Number(season) > 0 ? Number(season) : null;

  // El alcance se aplica antes de la forma, el h2h y los mercados: la tarjeta del
  // equipo no puede enseñar partidos de una competición que el mercado excluye.
  const scopedByLeague = filterByScope(scopedHistory, { leagueId: normalizedLeagueId, season: normalizedSeason });
  const inScope = scopedByLeague.records;

  const teamMatches = (teamId) =>
    inScope.filter((record) => record.homeTeamId === teamId || record.awayTeamId === teamId);

  const homeMatches = isTeamId(homeTeamId) ? teamMatches(Number(homeTeamId)) : [];
  const awayMatches = isTeamId(awayTeamId) ? teamMatches(Number(awayTeamId)) : [];
  const scope = [...new Set([...homeMatches, ...awayMatches])];
  const excluded = history.length - scopedHistory.length;
  const nonRealInHistory = history.filter((record) => !isReal(record)).length;

  const teamName = (teamId, fallback) => {
    for (const record of [...scope].reverse()) {
      if (record.homeTeamId === teamId && record.homeTeamName) return record.homeTeamName;
      if (record.awayTeamId === teamId && record.awayTeamName) return record.awayTeamName;
    }
    return fallback;
  };

  const teamIds = new Set(scope.flatMap((record) => [record.homeTeamId, record.awayTeamId]));

  let evaluation = null;
  if (hasTeams && scope.length > 0) {
    evaluation = evaluateMarkets({
      homeTeamId: Number(homeTeamId),
      awayTeamId: Number(awayTeamId),
      leagueId: normalizedLeagueId,
      season: normalizedSeason,
      referenceDate: referenceIso,
      dataset: history,
      cardSettlement,
      includeSynthetic,
      mixedPolicy
    });
  }

  const blocked = Boolean(evaluation?.provenance?.blocked);
  const mode = includeSynthetic ? REPORT_MODES.TEST : REPORT_MODES.REAL;
  // La etiqueta describe el conjunto considerado; `usedOrigin` lo que alimentó la forma.
  const provenance = {
    ...originOf(history),
    usedOrigin: originOf(scope).origin,
    blocked,
    reason: blocked ? evaluation.provenance.reason : null
  };

  // Alcance declarado: qué competiciones y temporadas alimentan de verdad la muestra.
  const scopeFacts = {
    leagueId: normalizedLeagueId,
    season: normalizedSeason,
    applied: scopedByLeague.applied,
    removed: scopedByLeague.removed,
    leagues: scopedByLeague.kept.leagues,
    seasons: scopedByLeague.kept.seasons,
    availableLeagues: scopedByLeague.available.leagues,
    availableSeasons: scopedByLeague.available.seasons
  };

  const nameOfLeague = (id) => (typeof leagueLabel === "function" ? leagueLabel(id) : `Liga ${id}`);
  const notes = [];
  if (!hasTeams) notes.push("Selecciona equipo local y visitante para generar el informe.");
  if (scope.length === 0 && hasTeams) {
    notes.push(
      nonRealInHistory > 0
        ? `Los ${nonRealInHistory} registros de estos equipos no están marcados como REAL: el modo real no los usa. Importa su historial real para evaluar.`
        : "No hay partidos de estos equipos anteriores al kickoff en los históricos guardados: importa su historial para evaluar."
    );
  }
  if (blocked) {
    notes.push(evaluation.provenance.reason);
    notes.push(
      "Con datos de prueba en el conjunto, el informe no publica probabilidades ni EV como recomendaciones reales. Excluye los registros sintéticos y vuelve a generar el informe."
    );
  }
  if (mode === REPORT_MODES.TEST) {
    notes.push("Modo de pruebas: las probabilidades se calculan con datos sintéticos y no son recomendaciones.");
  }
  if (excluded > 0 && !blocked) {
    notes.push(`Se excluyeron ${excluded} registros no reales de la evaluación.`);
  }
  if (scopeFacts.applied) {
    const filtro = [
      scopeFacts.leagueId ? `competición ${nameOfLeague(scopeFacts.leagueId)}` : null,
      scopeFacts.season ? `temporada ${scopeFacts.season}` : null
    ]
      .filter(Boolean)
      .join(" y ");
    notes.push(
      `Filtro aplicado: ${filtro}. Se descartaron ${scopeFacts.removed} registros de otras competiciones o temporadas en todas las familias.`
    );
    if (scopeFacts.removed > 0 && scopedByLeague.records.length === 0) {
      notes.push("El filtro no deja ningún partido de estos equipos: no hay muestra para evaluar con esa competición o temporada.");
    }
  } else {
    if (scopeFacts.leagues.length > 1) {
      notes.push(
        `La muestra mezcla ${scopeFacts.leagues.length} competiciones (${scopeFacts.leagues.map(nameOfLeague).join(", ")}). Selecciona una competición para que goles, corners, tarjetas y tiros salgan del mismo campeonato.`
      );
    }
    if (scopeFacts.seasons.length > 1) {
      notes.push(`La muestra mezcla ${scopeFacts.seasons.length} temporadas (${scopeFacts.seasons.join(", ")}).`);
    }
  }

  const manifest = pickManifest(manifests, normalizedLeagueId, teamIds, normalizedSeason);
  const reference_ = {
    iso: referenceIso,
    zone: timeZone,
    zoneLabel: referenceLabel?.zoneLabel ?? null,
    utcLabel: referenceLabel?.utcLabel ?? referenceIso
  };
  const traceability = {
    mode,
    modeLabel: mode === REPORT_MODES.TEST ? "Pruebas (sintético)" : "Real declarado (no verificado)",
    reference: reference_,
    records: {
      considered: history.length,
      used: scopedHistory.length,
      excluded,
      real: history.length - nonRealInHistory,
      test: nonRealInHistory,
      evaluated: evaluation?.provenance?.records?.used ?? 0
    },
    manifest
  };

  return {
    status: MODEL_STATUS,
    referenceDate: referenceIso,
    reference: reference_,
    leagueId: normalizedLeagueId,
    season: normalizedSeason,
    scope: scopeFacts,
    blocked,
    mode,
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
    headToHead: headToHead(scopedHistory, Number(homeTeamId), Number(awayTeamId)),
    provenance,
    traceability,
    evaluation,
    families: evaluation ? familyAvailability(evaluation) : [],
    notes
  };
}

/** Manifiesto de importación que cubre la liga del informe, si existe. */
function pickManifest(manifests, leagueId, teamIds, season = null) {
  const list = Array.isArray(manifests) ? manifests.filter(Boolean) : [];
  if (list.length === 0) return null;
  const bySeason = season === null ? list : list.filter((manifest) => Number(manifest.season) === Number(season));
  const pool0 = bySeason.length > 0 ? bySeason : list;
  const byLeague = leagueId === null ? pool0 : pool0.filter((manifest) => Number(manifest.leagueId) === leagueId);
  const pool = byLeague.length > 0 ? byLeague : list;
  const covering = pool.filter(
    (manifest) => Array.isArray(manifest.teamIds) && manifest.teamIds.some((id) => teamIds.has(Number(id)))
  );
  const chosen = covering[0] ?? pool[0] ?? null;
  if (!chosen) return null;
  return {
    id: chosen.id ?? `${chosen.leagueId}:${chosen.season}`,
    leagueId: chosen.leagueId ?? null,
    season: chosen.season ?? null,
    status: chosen.status ?? null,
    fixtures: Number.isFinite(Number(chosen.fixtures)) ? Number(chosen.fixtures) : null,
    checksum: chosen.checksum ?? null,
    createdAt: chosen.createdAt ?? null
  };
}
