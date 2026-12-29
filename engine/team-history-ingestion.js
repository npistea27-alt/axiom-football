/**
 * AXIOM FOOTBALL — Ingesta de históricos por equipo.
 *
 * La ingesta por temporada (`historical-ingestion.js`) recorre una liga página
 * a página y solo conserva goles finales. Este módulo resuelve el caso
 * contrario: pocos partidos de dos equipos concretos **con estadísticas**
 * (corners, tarjetas, tiros, tiros a puerta, faltas, fueras de juego), gastando
 * como máximo una solicitud por lista de partidos y una por partido.
 *
 * Reglas:
 * - `fetch` y `apiKey` los aporta el llamador: el módulo no lee entorno ni red.
 * - La clave solo viaja en la cabecera `x-apisports-key`; nunca se registra.
 * - Un partido ya conocido no se vuelve a pedir (ahorro de cuota).
 * - Solo se aceptan partidos terminados y con kickoff anterior a `fetchedAt`.
 */

import { createQuotaBudget } from "./historical-ingestion.js";
import { normalizeMatchStats } from "./match-stats-schema.js";
import { FINISHED_STATUSES } from "./validate-historical-data.js";
import { canSpend, spend } from "./budget-ledger.js";

export const API_FOOTBALL_BASE = "https://v3.football.api-sports.io";

export const TEAM_HISTORY_INTERRUPTS = Object.freeze({
  QUOTA_EXHAUSTED: "QUOTA_EXHAUSTED",
  API_ERROR: "API_ERROR",
  RATE_LIMITED: "RATE_LIMITED"
});

/** Solicitudes necesarias en el peor caso: lista por equipo + un partido cada una. */
export function estimateTeamHistoryRequests({ teams = 1, fixturesPerTeam = 20 } = {}) {
  const safeTeams = Math.max(1, Number(teams) || 1);
  const safeFixtures = Math.max(0, Number(fixturesPerTeam) || 0);
  return safeTeams + safeTeams * safeFixtures;
}

/**
 * Lista de partidos de un equipo. `last=N` pide los N más recientes en una sola
 * solicitud; si el proveedor no lo acepta, `fetchTeamHistory` cae a paginar
 * desde la última página.
 */
export function fixturesUrl({ teamId, leagueId, season, last = null }) {
  const base = `${API_FOOTBALL_BASE}/fixtures?team=${encodeURIComponent(teamId)}&league=${encodeURIComponent(leagueId)}&season=${encodeURIComponent(season)}`;
  return last === null || last === undefined ? base : `${base}&last=${encodeURIComponent(last)}`;
}

export function fixturesPageUrl({ teamId, leagueId, season, page }) {
  return `${fixturesUrl({ teamId, leagueId, season })}&page=${encodeURIComponent(page)}`;
}

export function statisticsUrl(fixtureId) {
  return `${API_FOOTBALL_BASE}/fixtures/statistics?fixture=${encodeURIComponent(fixtureId)}`;
}

function timeOf(record) {
  const raw = record?.kickoff || record?.date || null;
  const time = raw ? new Date(raw).getTime() : NaN;
  return Number.isFinite(time) ? time : null;
}

/**
 * Normaliza un fixture de API-Football conservando goles finales y
 * procedencia. Las estadísticas se añaden después con `attachStats`.
 */
export function normalizeTeamFixture(item, { leagueId, season, fetchedAt, dataSource = "REAL" } = {}) {
  if (!item || typeof item !== "object") return null;
  const homeGoals = item.goals?.home;
  const awayGoals = item.goals?.away;
  if (!Number.isInteger(homeGoals) || !Number.isInteger(awayGoals)) return null;
  const homeTeamId = item.teams?.home?.id ?? null;
  const awayTeamId = item.teams?.away?.id ?? null;
  if (!homeTeamId || !awayTeamId) return null;
  return {
    fixtureId: item.fixture?.id ?? null,
    leagueId: leagueId ?? item.league?.id ?? null,
    season: season ?? item.league?.season ?? null,
    date: item.fixture?.date ?? null,
    kickoff: item.fixture?.date ?? null,
    status: item.fixture?.status?.short ?? null,
    homeTeamId,
    homeTeamName: item.teams?.home?.name ?? "",
    awayTeamId,
    awayTeamName: item.teams?.away?.name ?? "",
    homeGoals,
    awayGoals,
    dataSource,
    fetchedAt
  };
}

export function attachStats(record, statisticsResponse) {
  if (!record || !Array.isArray(statisticsResponse) || statisticsResponse.length === 0) return record;
  const stats = normalizeMatchStats(statisticsResponse, {
    homeTeamId: record.homeTeamId,
    awayTeamId: record.awayTeamId
  });
  return stats ? { ...record, stats } : record;
}

/** Cobertura por estadística sobre los registros ya normalizados. */
export function statsCoverageOf(records) {
  const list = Array.isArray(records) ? records : [];
  const count = (predicate) => list.filter(predicate).length;
  const has = (field) => (side) =>
    Number.isFinite(Number(side?.[field])) && side[field] !== null && side[field] !== undefined;
  return {
    fixtures: list.length,
    corners: count((r) => has("corners")(r.stats?.home) || has("corners")(r.stats?.away)),
    yellowCards: count((r) => has("yellowCards")(r.stats?.home) || has("yellowCards")(r.stats?.away)),
    redCards: count((r) => has("redCards")(r.stats?.home) || has("redCards")(r.stats?.away)),
    shotsTotal: count((r) => has("shotsTotal")(r.stats?.home) || has("shotsTotal")(r.stats?.away)),
    shotsOnTarget: count((r) => has("shotsOnTarget")(r.stats?.home) || has("shotsOnTarget")(r.stats?.away)),
    fouls: count((r) => has("fouls")(r.stats?.home) || has("fouls")(r.stats?.away)),
    offsides: count((r) => has("offsides")(r.stats?.home) || has("offsides")(r.stats?.away)),
    players: count((r) => Array.isArray(r.players?.home) || Array.isArray(r.players?.away))
  };
}

async function readJson(resp) {
  try {
    return await resp.json();
  } catch {
    return null;
  }
}

function apiErrorOf(body) {
  const errors = body?.errors;
  if (!errors) return null;
  if (Array.isArray(errors)) return errors.length ? errors.join(" · ") : null;
  const keys = Object.keys(errors);
  return keys.length ? keys.map((key) => `${key}: ${errors[key]}`).join(" · ") : null;
}

/**
 * Descarga los últimos partidos de un equipo con sus estadísticas.
 *
 * @returns {Promise<{completed:boolean, records:object[], requestsUsed:number,
 *   skippedKnown:number, missingStats:number[], interruptedReason:string|null,
 *   apiError:string|null, ledger:object|null}>}
 */
export async function fetchTeamHistory({
  teamId,
  leagueId,
  season,
  fetchFn,
  apiKey,
  budget = null,
  ledger = null,
  knownFixtureIds = [],
  maxFixtures = 20,
  fetchedAt = new Date().toISOString(),
  includeStats = true
} = {}) {
  if (!apiKey) throw new Error("API_FOOTBALL_KEY no configurada.");
  if (typeof fetchFn !== "function") throw new Error("fetchFn es obligatorio para la ingesta.");
  if (!teamId || !leagueId || !season) throw new Error("teamId, leagueId y season son obligatorios.");

  const quota = budget || createQuotaBudget(100, 0);
  const known = new Set((knownFixtureIds || []).map(String));
  const reference = timeOf({ kickoff: fetchedAt });
  const headers = { "x-apisports-key": apiKey };

  const out = {
    completed: false,
    records: [],
    requestsUsed: 0,
    listRequests: 0,
    statsRequests: 0,
    skippedKnown: 0,
    missingStats: [],
    interruptedReason: null,
    apiError: null,
    ledger
  };

  const blocked = () => (quota && !quota.canSpend(1)) || (out.ledger && !canSpend(out.ledger, 1));
  const charge = (url, kind = "stats") => {
    if (quota) quota.spend(1);
    out.requestsUsed += 1;
    if (kind === "list") out.listRequests += 1;
    else out.statsRequests += 1;
    if (out.ledger) out.ledger = spend(out.ledger, { url, page: null });
  };

  if (blocked()) {
    out.interruptedReason = TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED;
    return out;
  }

  const wanted = Math.max(1, Number(maxFixtures) || 1);
  const listUrl = fixturesUrl({ teamId, leagueId, season, last: wanted });
  charge(listUrl, "list");
  const listResp = await fetchFn(listUrl, { headers });
  if (!listResp.ok) {
    out.interruptedReason = listResp.status === 429
      ? TEAM_HISTORY_INTERRUPTS.RATE_LIMITED
      : TEAM_HISTORY_INTERRUPTS.API_ERROR;
    out.apiError = `HTTP ${listResp.status}`;
    return out;
  }
  let listBody = await readJson(listResp);
  let listError = apiErrorOf(listBody);

  // Si el proveedor rechaza `last`, se pagina desde el final en vez de
  // descargar la temporada entera (el presupuesto es la prioridad).
  if (listError || (Array.isArray(listBody?.response) && listBody.response.length === 0 && Number(listBody?.paging?.total) > 1)) {
    const totalPages = Math.max(1, Number(listBody?.paging?.total) || 1);
    const pages = [totalPages, totalPages - 1].filter((page) => page >= 1).slice(0, 2);
    const collected = [];
    for (const page of pages) {
      if (blocked()) {
        out.interruptedReason = TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED;
        return out;
      }
      const pageUrl = fixturesPageUrl({ teamId, leagueId, season, page });
      charge(pageUrl, "list");
      const pageResp = await fetchFn(pageUrl, { headers });
      if (!pageResp.ok) {
        out.interruptedReason = pageResp.status === 429
          ? TEAM_HISTORY_INTERRUPTS.RATE_LIMITED
          : TEAM_HISTORY_INTERRUPTS.API_ERROR;
        out.apiError = `HTTP ${pageResp.status}`;
        return out;
      }
      const pageBody = await readJson(pageResp);
      const pageError = apiErrorOf(pageBody);
      if (pageError) {
        out.interruptedReason = TEAM_HISTORY_INTERRUPTS.API_ERROR;
        out.apiError = pageError;
        return out;
      }
      collected.push(...(Array.isArray(pageBody?.response) ? pageBody.response : []));
    }
    listBody = { response: collected };
    listError = null;
  }

  if (listError) {
    out.interruptedReason = TEAM_HISTORY_INTERRUPTS.API_ERROR;
    out.apiError = listError;
    return out;
  }

  const fixtures = (Array.isArray(listBody?.response) ? listBody.response : [])
    .filter((item) => FINISHED_STATUSES.has(item?.fixture?.status?.short))
    .map((item) => ({ item, time: timeOf({ kickoff: item?.fixture?.date }) }))
    // Frontera estricta: el partido debe haber empezado antes de la referencia.
    .filter((entry) => entry.time !== null && reference !== null && entry.time < reference)
    .sort((a, b) => b.time - a.time)
    .slice(0, wanted)
    .map((entry) => entry.item);

  for (const item of fixtures) {
    const fixtureId = item?.fixture?.id;
    if (fixtureId === null || fixtureId === undefined) continue;
    if (known.has(String(fixtureId))) {
      out.skippedKnown += 1;
      continue;
    }
    if (blocked()) {
      out.interruptedReason = TEAM_HISTORY_INTERRUPTS.QUOTA_EXHAUSTED;
      return out;
    }

    let record = normalizeTeamFixture(item, { leagueId, season, fetchedAt });
    if (!record) continue;

    if (includeStats) {
      const statsUrl = statisticsUrl(fixtureId);
      charge(statsUrl, "stats");
      const statsResp = await fetchFn(statsUrl, { headers });
      if (!statsResp.ok) {
        out.interruptedReason = statsResp.status === 429
          ? TEAM_HISTORY_INTERRUPTS.RATE_LIMITED
          : TEAM_HISTORY_INTERRUPTS.API_ERROR;
        out.apiError = `HTTP ${statsResp.status}`;
        return out;
      }
      const statsBody = await readJson(statsResp);
      const statsError = apiErrorOf(statsBody);
      if (statsError) {
        out.interruptedReason = TEAM_HISTORY_INTERRUPTS.API_ERROR;
        out.apiError = statsError;
        return out;
      }
      const withStats = attachStats(record, statsBody?.response);
      if (!withStats.stats) out.missingStats.push(record.fixtureId);
      record = withStats;
    }

    out.records.push(record);
    known.add(String(record.fixtureId));
  }

  out.completed = out.interruptedReason === null;
  return out;
}
