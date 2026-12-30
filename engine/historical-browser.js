import { matchQueryTokens, tokenize } from "./team-resolver.js";

const FINISHED = new Set(["FT", "AET", "PEN"]);
const LIVE = new Set(["1H", "HT", "2H", "ET", "BT", "P", "LIVE"]);
const SCHEDULED = new Set(["NS", "TBD"]);

const STATE_LABELS = {
  FINISHED: "Finalizado",
  LIVE: "En directo",
  SCHEDULED: "Programado",
  UNKNOWN: "Sin estado"
};

function text(value) {
  return String(value ?? "").trim();
}

function hasResult(record) {
  return Number.isFinite(record?.homeGoals) && Number.isFinite(record?.awayGoals);
}

export function isRealRecord(record) {
  return Boolean(record) && record.dataSource === "REAL";
}

export function matchState(record) {
  const status = text(record?.status).toUpperCase();
  if (FINISHED.has(status)) return "FINISHED";
  if (LIVE.has(status)) return "LIVE";
  if (SCHEDULED.has(status)) return "SCHEDULED";
  return hasResult(record) ? "FINISHED" : "UNKNOWN";
}

export function stateLabel(state) {
  return STATE_LABELS[state] ?? STATE_LABELS.UNKNOWN;
}

export function scoreLabel(record) {
  return hasResult(record) ? `${record.homeGoals} – ${record.awayGoals}` : "—";
}

export function dayOf(record) {
  const iso = text(record?.date);
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "";
}

function matchesQuery(record, tokens, leagueLabel) {
  if (!tokens || tokens.length === 0) return true;
  // Todas las palabras tienen que encajar en un solo campo: buscar «real
  // madrid» no puede conformarse con «Real Betis» + «Atlético Madrid».
  // El criterio es el mismo que usa el formulario (alias, prefijos, sin tildes).
  const fields = [
    record.homeTeamName,
    record.awayTeamName,
    leagueLabel(record.leagueId),
    String(record.season ?? "")
  ];
  return fields.some((field) => matchQueryTokens(field, tokens));
}

/**
 * Devuelve solo partidos reales. Un registro sin marcador se conserva para
 * poder listarlo con su estado, pero queda marcado como no analizable: no
 * puede alimentar el modelo ni servir de referencia retrospectiva.
 */
export function filterMatches(records, filters = {}) {
  const { query = "", leagueId = "", season = "", date = "", state = "" } = filters;
  const queryTokens = tokenize(query);
  const leagueLabel = typeof filters.leagueLabel === "function" ? filters.leagueLabel : (id) => `Liga ${id}`;
  return (Array.isArray(records) ? records : [])
    .filter(isRealRecord)
    .filter((record) => (leagueId === "" ? true : String(record.leagueId) === String(leagueId)))
    .filter((record) => (season === "" ? true : String(record.season) === String(season)))
    .filter((record) => (date === "" ? true : dayOf(record) === String(date)))
    .filter((record) => (state === "" ? true : matchState(record) === String(state)))
    .filter((record) => matchesQuery(record, queryTokens, leagueLabel));
}

export function sortMatches(records, direction = "desc") {
  const factor = direction === "asc" ? 1 : -1;
  return [...records].sort((a, b) => {
    const diff = Date.parse(a.date) - Date.parse(b.date);
    if (Number.isNaN(diff) || diff === 0) return factor * (Number(a.fixtureId) - Number(b.fixtureId));
    return factor * diff;
  });
}

export function summarize(records, leagueLabel = (id) => `Liga ${id}`) {
  const real = (Array.isArray(records) ? records : []).filter(isRealRecord);
  const withResult = real.filter(hasResult);
  const competitions = new Map();
  const teams = new Set();
  const seasons = new Set();
  let withStats = 0;
  for (const record of real) {
    const id = String(record.leagueId ?? "");
    if (!competitions.has(id)) competitions.set(id, { leagueId: record.leagueId, label: leagueLabel(record.leagueId), count: 0, seasons: new Set() });
    const entry = competitions.get(id);
    entry.count += 1;
    entry.seasons.add(record.season);
    teams.add(record.homeTeamId);
    teams.add(record.awayTeamId);
    if (record.season != null) seasons.add(record.season);
    if (Number.isFinite(record.stats?.home?.corners) || Number.isFinite(record.stats?.away?.corners)) withStats += 1;
  }
  const dates = withResult.map((record) => dayOf(record)).filter(Boolean).sort();
  return {
    total: real.length,
    withResult: withResult.length,
    withStats,
    teams: teams.size,
    seasons: [...seasons].sort(),
    firstDate: dates[0] ?? null,
    lastDate: dates[dates.length - 1] ?? null,
    competitions: [...competitions.values()]
      .map((entry) => ({ ...entry, seasons: [...entry.seasons].sort() }))
      .sort((a, b) => a.label.localeCompare(b.label))
  };
}

export function toRow(record, leagueLabel = (id) => `Liga ${id}`) {
  const state = matchState(record);
  return {
    fixtureId: record.fixtureId,
    leagueId: record.leagueId,
    leagueLabel: leagueLabel(record.leagueId),
    season: record.season,
    date: record.date,
    day: dayOf(record),
    homeTeamId: record.homeTeamId,
    homeTeamName: text(record.homeTeamName) || `Equipo ${record.homeTeamId}`,
    awayTeamId: record.awayTeamId,
    awayTeamName: text(record.awayTeamName) || `Equipo ${record.awayTeamId}`,
    homeGoals: record.homeGoals,
    awayGoals: record.awayGoals,
    score: scoreLabel(record),
    // «date» = la fuente solo publica el día; nunca se muestra hora inventada.
    kickoffPrecision: record.kickoffPrecision === "time" ? "time" : "date",
    analyzable: hasResult(record),
    state,
    stateLabel: stateLabel(state),
    hasStats: Number.isFinite(record.stats?.home?.corners) || Number.isFinite(record.stats?.away?.corners)
  };
}

export function buildRows(records, filters = {}, leagueLabel) {
  const label = typeof leagueLabel === "function" ? leagueLabel : (id) => `Liga ${id}`;
  const matched = filterMatches(records, { ...filters, leagueLabel: label });
  const summary = summarize(records, label);
  return {
    rows: sortMatches(matched, filters.order === "asc" ? "asc" : "desc").map((record) => toRow(record, label)),
    matched: matched.length,
    summary
  };
}
