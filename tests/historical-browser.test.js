import test from "node:test";
import assert from "node:assert/strict";

import { buildRows, filterMatches, matchState, sortMatches, stateLabel, summarize, toRow } from "../engine/historical-browser.js";

const label = (id) => ({ 39: "Premier League", 140: "LaLiga" }[id] ?? `Liga ${id}`);

function record(overrides = {}) {
  return {
    fixtureId: 1,
    leagueId: 39,
    season: 2024,
    date: "2024-08-16T12:00:00.000Z",
    status: "FT",
    homeTeamId: 10,
    homeTeamName: "Man United",
    awayTeamId: 20,
    awayTeamName: "Fulham",
    homeGoals: 1,
    awayGoals: 0,
    homeGoalsHT: 0,
    awayGoalsHT: 0,
    dataSource: "REAL",
    stats: { home: { corners: 7 }, away: { corners: 8 } },
    ...overrides
  };
}

const dataset = [
  record({ fixtureId: 1, date: "2024-08-16T12:00:00.000Z" }),
  record({ fixtureId: 2, date: "2024-09-01T12:00:00.000Z", homeTeamName: "Atlético Madrid", awayTeamName: "Real Betis", homeTeamId: 30, awayTeamId: 40, leagueId: 140, season: 2023 }),
  record({ fixtureId: 3, date: "2025-01-10T20:00:00.000Z", homeTeamName: "Liverpool", awayTeamName: "Everton", homeTeamId: 50, awayTeamId: 60, homeGoals: 2, awayGoals: 2 })
];

test("solo se listan partidos reales y se marca cuáles son analizables", () => {
  const rows = filterMatches(
    [
      ...dataset,
      record({ fixtureId: 90, dataSource: "SYNTHETIC_TEST_FIXTURE" }),
      record({ fixtureId: 91, status: "NS", homeGoals: null, awayGoals: null })
    ],
    { leagueLabel: label }
  );
  assert.deepEqual(rows.map((entry) => entry.fixtureId), [1, 2, 3, 91]);
  assert.equal(toRow(rows[3], label).analyzable, false);
  assert.equal(toRow(rows[0], label).analyzable, true);
});

test("los filtros por competición, temporada y fecha se combinan", () => {
  assert.equal(filterMatches(dataset, { leagueLabel: label }).length, 3);
  assert.equal(filterMatches(dataset, { leagueId: "39", leagueLabel: label }).length, 2);
  assert.equal(filterMatches(dataset, { season: "2023", leagueLabel: label }).length, 1);
  assert.equal(filterMatches(dataset, { date: "2024-09-01", leagueLabel: label }).length, 1);
  assert.equal(filterMatches(dataset, { leagueId: "39", season: "2023", leagueLabel: label }).length, 0);
});

test("la búsqueda tolera tildes, mayúsculas y busca en ambos equipos", () => {
  assert.equal(filterMatches(dataset, { query: "atletico", leagueLabel: label }).length, 1);
  assert.equal(filterMatches(dataset, { query: "ATLÉTICO", leagueLabel: label }).length, 1);
  assert.equal(filterMatches(dataset, { query: "everton", leagueLabel: label }).length, 1);
  assert.equal(filterMatches(dataset, { query: "premier", leagueLabel: label }).length, 2);
  assert.equal(filterMatches(dataset, { query: "real madrid", leagueLabel: label }).length, 0);
});

test("el estado distingue finalizado, en directo y programado", () => {
  assert.equal(matchState(record({ status: "FT" })), "FINISHED");
  assert.equal(matchState(record({ status: "2H" })), "LIVE");
  assert.equal(matchState(record({ status: "NS", homeGoals: null, awayGoals: null })), "SCHEDULED");
  assert.equal(matchState(record({ status: "", homeGoals: null, awayGoals: null })), "UNKNOWN");
  assert.equal(stateLabel("FINISHED"), "Finalizado");
  assert.equal(filterMatches([...dataset, record({ fixtureId: 4, status: "NS", homeGoals: null, awayGoals: null })], { state: "SCHEDULED", leagueLabel: label }).length, 1);
});

test("el orden es del más reciente al más antiguo por defecto", () => {
  assert.deepEqual(sortMatches(dataset).map((entry) => entry.fixtureId), [3, 2, 1]);
  assert.deepEqual(sortMatches(dataset, "asc").map((entry) => entry.fixtureId), [1, 2, 3]);
});

test("el resumen cuenta competiciones, temporadas, equipos y estadísticas", () => {
  const summary = summarize(dataset, label);
  assert.equal(summary.total, 3);
  assert.equal(summary.teams, 6);
  assert.deepEqual(summary.seasons, [2023, 2024]);
  assert.equal(summary.withStats, 3);
  assert.deepEqual(summary.competitions.map((entry) => entry.label), ["LaLiga", "Premier League"]);
  assert.equal(summary.firstDate, "2024-08-16");
  assert.equal(summary.lastDate, "2025-01-10");
});

test("la fila de la tarjeta expone marcador y etiquetas listas para pintar", () => {
  const row = toRow(record(), label);
  assert.equal(row.leagueLabel, "Premier League");
  assert.equal(row.score, "1 – 0");
  assert.equal(row.stateLabel, "Finalizado");
  assert.equal(row.day, "2024-08-16");
  assert.equal(row.hasStats, true);
});

test("buildRows devuelve filas filtradas y el resumen completo del almacén", () => {
  const result = buildRows(dataset, { leagueId: "39", leagueLabel: label }, label);
  assert.equal(result.matched, 2);
  assert.deepEqual(result.rows.map((row) => row.fixtureId), [3, 1]);
  assert.equal(result.summary.total, 3);
});

test("un almacén vacío no rompe el navegador de históricos", () => {
  const result = buildRows([], {}, label);
  assert.deepEqual(result.rows, []);
  assert.equal(result.summary.total, 0);
  assert.deepEqual(result.summary.competitions, []);
});

const aliasDataset = [
  record({ fixtureId: 11, leagueId: 39, homeTeamId: 1, homeTeamName: "Man United", awayTeamId: 2, awayTeamName: "Fulham" }),
  record({ fixtureId: 12, leagueId: 39, homeTeamId: 3, homeTeamName: "Man City", awayTeamId: 4, awayTeamName: "Everton" }),
  record({ fixtureId: 13, leagueId: 39, homeTeamId: 5, homeTeamName: "Nott'm Forest", awayTeamId: 6, awayTeamName: "Chelsea" }),
  record({ fixtureId: 14, leagueId: 140, homeTeamId: 7, homeTeamName: "Ath Madrid", awayTeamId: 8, awayTeamName: "Ath Bilbao" })
];

test("la búsqueda entiende nombres completos, alias y abreviaturas", () => {
  const search = (query) => filterMatches(aliasDataset, { query, leagueLabel: label }).map((entry) => entry.fixtureId);
  assert.deepEqual(search("Manchester United"), [11], "el nombre completo encuentra «Man United»");
  assert.deepEqual(search("Man Utd"), [11], "la abreviatura «Utd» vale como «United»");
  assert.deepEqual(search("Man United"), [11], "el nombre corto de la fuente sigue funcionando");
  assert.deepEqual(search("manchester"), [11, 12], "una ciudad devuelve sus dos equipos");
  assert.deepEqual(search("NOTTINGHAM FOREST"), [13], "«Nott'm Forest» se encuentra sin apóstrofo");
  assert.deepEqual(search("nott"), [13], "el prefijo de la abreviatura basta");
  assert.deepEqual(search("Atletico Madrid"), [14], "«Ath Madrid» se encuentra como «Atlético Madrid»");
});

test("la búsqueda no mezcla equipos de un mismo partido", () => {
  assert.deepEqual(filterMatches(aliasDataset, { query: "real madrid", leagueLabel: label }), [], "«real madrid» no se compone de «Real Betis» + «Ath Madrid»");
  assert.deepEqual(filterMatches(aliasDataset, { query: "atletico", leagueLabel: label }).map((entry) => entry.fixtureId), [14], "un solo equipo coincide");
  assert.deepEqual(filterMatches(aliasDataset, { query: "bilbao madrid", leagueLabel: label }), [], "las palabras no se reparten entre local y visitante");
});

test("la fila indica si la fuente publica hora o solo fecha", () => {
  assert.equal(toRow(record(), label).kickoffPrecision, "date", "sin marca se asume solo fecha");
  assert.equal(toRow(record({ kickoffPrecision: "date" }), label).kickoffPrecision, "date");
  assert.equal(toRow(record({ kickoffPrecision: "time" }), label).kickoffPrecision, "time");
});
