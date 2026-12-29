/**
 * AXIOM FOOTBALL — Fuerza de equipo ajustada por rival.
 *
 * Estima ataque y defensa (global, local y visitante) con decaimiento temporal
 * y corrección por calidad del rival, de forma estrictamente anterior a la
 * fecha de referencia. El resultado alimenta `opponentStrength`, que el motor
 * Dixon-Coles ya utiliza para ajustar goles a favor y en contra.
 */

import { normalizeHistoricalRecord } from "./historical-store.js";
import { FINISHED_STATUSES, validateHistoricalMatch } from "./validate-historical-data.js";

export const DEFAULT_HALF_LIFE_DAYS = 180;
export const DEFAULT_SHRINKAGE = 4;
export const DEFAULT_ITERATIONS = 4;

const DAY_MS = 24 * 60 * 60 * 1000;

function prepareMatches(dataset, { referenceDateMs, leagueId, includeSynthetic }) {
  const matches = [];
  const ignored = { invalid: 0, future: 0, otherLeague: 0, synthetic: 0 };

  for (const raw of Array.isArray(dataset) ? dataset : []) {
    const record = normalizeHistoricalRecord(raw);
    if (!record) {
      ignored.invalid += 1;
      continue;
    }
    if (!validateHistoricalMatch(record).valid) {
      ignored.invalid += 1;
      continue;
    }
    if (!FINISHED_STATUSES.has(record.status)) {
      ignored.invalid += 1;
      continue;
    }
    if (!includeSynthetic && record.source !== "REAL") {
      ignored.synthetic += 1;
      continue;
    }
    const ms = new Date(record.date).getTime();
    if (!Number.isFinite(ms) || ms >= referenceDateMs) {
      ignored.future += 1;
      continue;
    }
    if (leagueId !== null && leagueId !== undefined && record.leagueId !== Number(leagueId)) {
      ignored.otherLeague += 1;
      continue;
    }

    matches.push({
      homeTeamId: String(record.homeTeamId),
      awayTeamId: String(record.awayTeamId),
      homeGoals: Number(record.homeGoals),
      awayGoals: Number(record.awayGoals),
      ms
    });
  }

  return { matches, ignored };
}

function emptyTeam() {
  return {
    matches: 0,
    homeMatches: 0,
    awayMatches: 0,
    weight: 0,
    homeWeight: 0,
    awayWeight: 0,
    goalsForHome: 0,
    goalsForAway: 0,
    goalsAgainstHome: 0,
    goalsAgainstAway: 0
  };
}

function normalizeMean(map, pick) {
  const values = [...map.values()].map(pick).filter((v) => Number.isFinite(v) && v > 0);
  if (values.length === 0) return 1;
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  return mean > 0 ? mean : 1;
}

function shrink(value, matches, shrinkage) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return (matches * value + shrinkage) / (matches + shrinkage);
}

/**
 * Calcula ratings de ataque/defensa por equipo.
 * Devuelve `teams` como objeto plano: { [teamId]: { attack, defence, ... } }.
 */
export function computeTeamRatings(dataset, options = {}) {
  const {
    referenceDate = new Date().toISOString(),
    leagueId = null,
    halfLifeDays = DEFAULT_HALF_LIFE_DAYS,
    shrinkage = DEFAULT_SHRINKAGE,
    iterations = DEFAULT_ITERATIONS,
    includeSynthetic = false
  } = options;

  const referenceDateMs = new Date(referenceDate).getTime();
  if (!Number.isFinite(referenceDateMs)) {
    throw new Error("referenceDate inválida para calcular ratings.");
  }
  if (!(halfLifeDays > 0)) {
    throw new Error("halfLifeDays debe ser mayor que cero.");
  }

  const { matches, ignored } = prepareMatches(dataset, {
    referenceDateMs,
    leagueId,
    includeSynthetic
  });

  if (matches.length === 0) {
    return {
      teams: {},
      leagueAverage: null,
      homeFactor: null,
      matchesUsed: 0,
      ignored,
      referenceDate
    };
  }

  const xi = Math.LN2 / halfLifeDays;
  const teams = new Map();
  let totalWeight = 0;
  let weightedGoals = 0;
  let weightedHomeGoals = 0;
  let weightedAwayGoals = 0;

  const ensure = (id) => {
    if (!teams.has(id)) teams.set(id, emptyTeam());
    return teams.get(id);
  };

  for (const match of matches) {
    const daysAgo = Math.max(0, (referenceDateMs - match.ms) / DAY_MS);
    const weight = Math.exp(-xi * daysAgo);
    const home = ensure(match.homeTeamId);
    const away = ensure(match.awayTeamId);

    home.matches += 1;
    home.homeMatches += 1;
    home.weight += weight;
    home.homeWeight += weight;
    home.goalsForHome += weight * match.homeGoals;
    home.goalsAgainstHome += weight * match.awayGoals;

    away.matches += 1;
    away.awayMatches += 1;
    away.weight += weight;
    away.awayWeight += weight;
    away.goalsForAway += weight * match.awayGoals;
    away.goalsAgainstAway += weight * match.homeGoals;

    totalWeight += weight;
    weightedGoals += weight * (match.homeGoals + match.awayGoals);
    weightedHomeGoals += weight * match.homeGoals;
    weightedAwayGoals += weight * match.awayGoals;
  }

  const leagueAverage = totalWeight > 0 ? weightedGoals / 2 / totalWeight : 1.35;
  const homeFactor =
    weightedAwayGoals > 0 ? Math.max(1, weightedHomeGoals / weightedAwayGoals) : 1;

  const ratings = new Map();
  for (const [teamId, team] of teams) {
    ratings.set(teamId, {
      teamId,
      matches: team.matches,
      homeMatches: team.homeMatches,
      awayMatches: team.awayMatches,
      attackHome: 1,
      attackAway: 1,
      defenceHome: 1,
      defenceAway: 1
    });
  }

  const perTeamMatches = new Map();
  for (const match of matches) {
    for (const id of [match.homeTeamId, match.awayTeamId]) {
      perTeamMatches.set(id, (perTeamMatches.get(id) || 0) + 1);
    }
  }

  const accumulate = (map, teamId, value) => {
    map.set(teamId, (map.get(teamId) || 0) + value);
  };

  for (let iteration = 0; iteration < Math.max(1, iterations); iteration += 1) {
    const numerator = {
      attackHome: new Map(),
      attackAway: new Map(),
      defenceHome: new Map(),
      defenceAway: new Map()
    };
    const denominator = {
      attackHome: new Map(),
      attackAway: new Map(),
      defenceHome: new Map(),
      defenceAway: new Map()
    };

    for (const match of matches) {
      const daysAgo = Math.max(0, (referenceDateMs - match.ms) / DAY_MS);
      const weight = Math.exp(-xi * daysAgo);
      const homeRating = ratings.get(match.homeTeamId);
      const awayRating = ratings.get(match.awayTeamId);

      // Cada rating se estima como goles observados / goles esperados por el rival.
      accumulate(numerator.attackHome, match.homeTeamId, weight * match.homeGoals);
      accumulate(
        denominator.attackHome,
        match.homeTeamId,
        weight * leagueAverage * awayRating.defenceAway * homeFactor
      );

      accumulate(numerator.attackAway, match.awayTeamId, weight * match.awayGoals);
      accumulate(
        denominator.attackAway,
        match.awayTeamId,
        weight * leagueAverage * homeRating.defenceHome
      );

      accumulate(numerator.defenceHome, match.homeTeamId, weight * match.awayGoals);
      accumulate(
        denominator.defenceHome,
        match.homeTeamId,
        weight * leagueAverage * awayRating.attackAway
      );

      accumulate(numerator.defenceAway, match.awayTeamId, weight * match.homeGoals);
      accumulate(
        denominator.defenceAway,
        match.awayTeamId,
        weight * leagueAverage * homeRating.attackHome * homeFactor
      );
    }

    for (const key of ["attackHome", "attackAway", "defenceHome", "defenceAway"]) {
      for (const [teamId, value] of numerator[key]) {
        const den = denominator[key].get(teamId) || 0;
        const ratio = den > 0 ? value / den : 1;
        ratings.get(teamId)[key] = Math.max(1e-3, ratio);
      }
      const mean = normalizeMean(ratings, (rating) => rating[key]);
      for (const rating of ratings.values()) rating[key] /= mean;
    }
  }

  const output = {};
  for (const [teamId, rating] of ratings) {
    const count = perTeamMatches.get(teamId) || 0;
    const attack = (rating.attackHome + rating.attackAway) / 2;
    const defence = (rating.defenceHome + rating.defenceAway) / 2;
    const shrunkAttack = shrink(attack, count, shrinkage);
    const shrunkDefence = shrink(defence, count, shrinkage);

    output[teamId] = {
      teamId,
      matches: count,
      attackHome: Number(rating.attackHome.toFixed(4)),
      attackAway: Number(rating.attackAway.toFixed(4)),
      defenceHome: Number(rating.defenceHome.toFixed(4)),
      defenceAway: Number(rating.defenceAway.toFixed(4)),
      attack: Number(shrunkAttack.toFixed(4)),
      defence: Number(shrunkDefence.toFixed(4)),
      strength: Number((shrunkAttack / shrunkDefence).toFixed(4))
    };
  }

  return {
    teams: output,
    leagueAverage: Number(leagueAverage.toFixed(4)),
    homeFactor: Number(homeFactor.toFixed(4)),
    matchesUsed: matches.length,
    ignored,
    referenceDate
  };
}

/**
 * Añade `opponentStrength` a cada partido usando los ratings calculados.
 * Sin ratings para el rival se deja 1.0 (sin ajuste).
 */
export function attachOpponentStrength(matches, ratings) {
  const teams = ratings && ratings.teams ? ratings.teams : {};
  return (Array.isArray(matches) ? matches : []).map((match) => {
    if (!match || typeof match !== "object") return match;
    const opponentId = match.opponentId != null ? String(match.opponentId) : null;
    const rating = opponentId ? teams[opponentId] : null;
    return {
      ...match,
      opponentStrength: rating && Number.isFinite(rating.strength) && rating.strength > 0 ? rating.strength : 1
    };
  });
}
