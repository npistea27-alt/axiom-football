/**
 * AXIOM FOOTBALL — Almacén y Consulta de Datos Históricos (Fase 10).
 *
 * Infraestructura local de normalización, ruta de almacenamiento y consulta
 * estrictamente cronológica (sin fuga temporal) para alimentar al motor.
 *
 * REGLAS:
 * - No realiza llamadas externas ni descarga históricos automáticamente.
 * - No inventa partidos ni resultados.
 * - No mezcla datos sintéticos de prueba con datos reales.
 * - Solo devuelve partidos finalizados (FT, AET, PEN) estrictamente anteriores
 *   a referenceDate (date < referenceDate).
 */

import { FINISHED_STATUSES, validateHistoricalMatch } from "./validate-historical-data.js";

export const HISTORICAL_SCHEMA_FIELDS = Object.freeze([
  "matchId",
  "leagueId",
  "season",
  "date",
  "homeTeamId",
  "awayTeamId",
  "homeGoals",
  "awayGoals",
  "status",
  "source",
  "ingestionTimestamp"
]);

/**
 * Normaliza un registro histórico aceptando tanto los nombres nuevos
 * (matchId, source, ingestionTimestamp) como los previos de Fase 4
 * (fixtureId, dataSource, fetchedAt) para mantener compatibilidad.
 */
export function normalizeHistoricalRecord(record) {
  if (!record || typeof record !== "object") return null;

  const matchId = record.matchId ?? record.fixtureId ?? null;
  const source = record.source ?? record.dataSource ?? null;
  const ingestionTimestamp = record.ingestionTimestamp ?? record.fetchedAt ?? null;

  return {
    matchId,
    fixtureId: matchId,
    leagueId: record.leagueId != null ? Number(record.leagueId) : null,
    season: record.season != null ? Number(record.season) : null,
    date: record.date ?? null,
    homeTeamId: record.homeTeamId ?? null,
    awayTeamId: record.awayTeamId ?? null,
    homeGoals: record.homeGoals ?? null,
    awayGoals: record.awayGoals ?? null,
    status: record.status != null ? String(record.status).toUpperCase() : null,
    source,
    dataSource: source,
    ingestionTimestamp,
    fetchedAt: ingestionTimestamp,
    provenance: record.provenance ?? null
  };
}

/**
 * Ruta relativa propuesta dentro del repositorio para separar ligas y temporadas.
 * Ejemplo: data/historical/39/2025.json
 */
export function buildStorePath(leagueId, season) {
  const l = Number(leagueId);
  const s = Number(season);
  if (!Number.isInteger(l) || l <= 0) {
    throw new Error("leagueId inválido para ruta de almacén");
  }
  if (!Number.isInteger(s) || s < 2000 || s > 2100) {
    throw new Error("season inválida para ruta de almacén");
  }
  return `data/historical/${l}/${s}.json`;
}

/**
 * Detecta conflictos de calendario: un mismo equipo con más de un partido
 * distinto el mismo día UTC.
 */
export function detectTeamConflicts(records) {
  const seen = new Map();
  const conflicts = [];

  for (const raw of Array.isArray(records) ? records : []) {
    const rec = normalizeHistoricalRecord(raw);
    if (!rec || !rec.date || rec.matchId == null) continue;
    const ms = new Date(rec.date).getTime();
    if (!Number.isFinite(ms)) continue;
    const dayKey = new Date(ms).toISOString().slice(0, 10);

    for (const teamId of [rec.homeTeamId, rec.awayTeamId]) {
      if (teamId == null) continue;
      const key = `${teamId}:${dayKey}`;
      const existing = seen.get(key);
      if (existing && String(existing.matchId) !== String(rec.matchId)) {
        conflicts.push({
          teamId,
          date: dayKey,
          matchIds: [existing.matchId, rec.matchId]
        });
      } else if (!existing) {
        seen.set(key, rec);
      }
    }
  }

  return conflicts;
}

/**
 * Consulta partidos finalizados de un equipo estrictamente anteriores a beforeDate.
 * Por defecto excluye registros sintéticos (includeSynthetic = false).
 */
export function queryTeamMatches(
  dataset,
  { teamId, leagueId = null, beforeDate, limit = null, includeSynthetic = false } = {}
) {
  if (teamId === undefined || teamId === null || String(teamId).trim() === "") {
    return [];
  }

  const refMs = beforeDate ? new Date(beforeDate).getTime() : NaN;
  if (!Number.isFinite(refMs)) {
    return [];
  }

  const targetTeam = String(teamId);
  const targetLeague = leagueId !== null && leagueId !== undefined ? Number(leagueId) : null;

  const filtered = [];
  for (const raw of Array.isArray(dataset) ? dataset : []) {
    const rec = normalizeHistoricalRecord(raw);
    if (!rec) continue;

    // Validar esquema mínimo y estado finalizado (compatibilidad con validateHistoricalMatch)
    const check = validateHistoricalMatch(rec);
    if (!check.valid) continue;
    if (!FINISHED_STATUSES.has(rec.status)) continue;

    // Separación estricta entre datos reales y sintéticos de prueba
    if (!includeSynthetic && rec.source !== "REAL") continue;

    if (targetLeague !== null && rec.leagueId !== targetLeague) continue;

    // Filtro anti-fuga temporal: estrictamente anterior a referenceDate
    const matchMs = new Date(rec.date).getTime();
    if (!Number.isFinite(matchMs) || matchMs >= refMs) continue;

    const isHome = String(rec.homeTeamId) === targetTeam;
    const isAway = String(rec.awayTeamId) === targetTeam;
    if (!isHome && !isAway) continue;

    const entry = {
      matchId: rec.matchId,
      leagueId: rec.leagueId,
      season: rec.season,
      date: rec.date,
      isHome,
      opponentId: isHome ? rec.awayTeamId : rec.homeTeamId,
      goalsFor: isHome ? rec.homeGoals : rec.awayGoals,
      goalsAgainst: isHome ? rec.awayGoals : rec.homeGoals,
      source: rec.source
    };
    if (rec.provenance) entry.provenance = rec.provenance;
    filtered.push(entry);
  }

  // Orden más reciente primero (coherente con form-model y dixon-coles)
  filtered.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  if (Number.isInteger(limit) && limit > 0) {
    return filtered.slice(0, limit);
  }
  return filtered;
}

/**
 * Construye las entradas homeMatches y awayMatches para analyzeMatch().
 * No habilita isModelValidated ni mezcla datos sintéticos con reales.
 */
export function getMatchHistoryInputs(
  dataset,
  { homeTeamId, awayTeamId, leagueId = null, referenceDate, limit = null, includeSynthetic = false } = {}
) {
  const homeMatches = queryTeamMatches(dataset, {
    teamId: homeTeamId,
    leagueId,
    beforeDate: referenceDate,
    limit,
    includeSynthetic
  });

  const awayMatches = queryTeamMatches(dataset, {
    teamId: awayTeamId,
    leagueId,
    beforeDate: referenceDate,
    limit,
    includeSynthetic
  });

  const allSources = new Set([...homeMatches, ...awayMatches].map((m) => m.source));
  let dataOrigin = "UNAVAILABLE";
  if (allSources.size === 1 && allSources.has("REAL")) {
    dataOrigin = "REAL";
  } else if (allSources.has("SYNTHETIC_TEST_FIXTURE")) {
    dataOrigin = "SYNTHETIC_TEST_FIXTURE";
  }

  return {
    homeMatches,
    awayMatches,
    referenceDate,
    dataOrigin
  };
}
