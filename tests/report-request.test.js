import assert from "node:assert/strict";
import { test } from "node:test";

import {
  kickoffPartsInZone,
  localFixtureCandidates,
  reportRequestProblems,
  summarizeReportProblems
} from "../engine/report-request.js";

const REAL = "REAL";

function record(overrides = {}) {
  return {
    fixtureId: 1,
    date: "2026-03-01",
    kickoff: "2026-03-01T18:00:00.000Z",
    leagueId: 39,
    season: 2026,
    homeTeamId: 1,
    homeTeamName: "Equipo 1",
    awayTeamId: 5,
    awayTeamName: "Equipo 5",
    homeGoals: 2,
    awayGoals: 1,
    status: "FT",
    dataSource: REAL,
    ...overrides
  };
}

test("«Analizar partido» puede rellenar fecha y hora del kickoff en la zona elegida", () => {
  const parts = kickoffPartsInZone("2026-12-29T17:00:00.000Z", "America/Bogota");
  assert.deepEqual(parts, { date: "2026-12-29", time: "12:00" });

  const madrid = kickoffPartsInZone("2026-12-29T17:00:00.000Z", "Europe/Madrid");
  assert.deepEqual(madrid, { date: "2026-12-29", time: "18:00" });
});

test("una fecha o una zona inválida no produce kickoff utilizable", () => {
  assert.equal(kickoffPartsInZone("no-es-fecha", "America/Bogota"), null);
  assert.equal(kickoffPartsInZone("2026-12-29T17:00:00.000Z", "Marte/Olympus"), null);
  assert.equal(kickoffPartsInZone(null, "UTC"), null);
});

test("sin calendario se ofrece un partido por liga y temporada, el más reciente", () => {
  const records = [
    record({ fixtureId: 1, date: "2026-01-10", kickoff: "2026-01-10T18:00:00.000Z" }),
    record({ fixtureId: 2, date: "2026-04-10", kickoff: "2026-04-10T18:00:00.000Z" }),
    record({ fixtureId: 3, leagueId: 140, date: "2026-02-10", kickoff: "2026-02-10T18:00:00.000Z" }),
    record({ fixtureId: 4, leagueId: 39, season: 2027, date: "2027-01-10", kickoff: "2027-01-10T18:00:00.000Z" })
  ];
  const candidates = localFixtureCandidates(records);

  assert.equal(candidates.length, 3);
  assert.deepEqual(
    candidates.map((fixture) => fixture.id),
    ["local-4", "local-2", "local-3"]
  );
  assert.equal(candidates[1].leagueId, 39);
  assert.equal(candidates[1].season, 2026);
  assert.equal(candidates[1].origin, "LOCAL");
  assert.equal(candidates[1].home.name, "Equipo 1");
  assert.equal(candidates[1].away.id, 5);
});

test("los candidatos locales no mezclan partidos de prueba", () => {
  const candidates = localFixtureCandidates([
    record({ fixtureId: 1 }),
    record({ fixtureId: 2, dataSource: "TEST", kickoff: "2026-05-01T18:00:00.000Z" })
  ]);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].id, "local-1");
});

test("un registro sin equipos o sin fecha no genera candidato", () => {
  assert.deepEqual(localFixtureCandidates([record({ homeTeamId: null })]), []);
  assert.deepEqual(localFixtureCandidates([record({ kickoff: null, date: null })]), []);
  assert.deepEqual(localFixtureCandidates(null), []);
});

test("sin históricos el mensaje dice exactamente qué falta", () => {
  const problems = reportRequestProblems({
    datasetSize: 0,
    home: { id: null, reason: "empty", candidates: [] },
    away: { id: null, reason: "empty", candidates: [] },
    kickoff: null
  });
  // Una sola causa, un solo aviso: culpar a los equipos cuando no hay datos
  // convierte un problema en tres y despista al usuario.
  assert.deepEqual(problems.map((problem) => problem.field), ["dataset"]);
  assert.match(problems[0].message, /No hay históricos guardados/);
  assert.match(problems[0].message, /Importación manual/);
  assert.doesNotMatch(problems[0].message, /No se encontró el equipo/);
});

test("sin históricos no se culpa a los equipos aunque se hayan escrito nombres", () => {
  const problems = reportRequestProblems({
    datasetSize: 0,
    home: { id: null, reason: "not-found", candidates: [], suggestions: [] },
    away: { id: null, reason: "not-found", candidates: [], suggestions: [] },
    kickoff: { date: "2026-12-30", time: "12:00" }
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].field, "dataset");
  assert.match(summarizeReportProblems(problems), /importa partidos en Historial/);
  assert.doesNotMatch(summarizeReportProblems(problems), /equipo local/);
});

test("un equipo que no está en los históricos se explica con su nombre", () => {
  const problems = reportRequestProblems({
    datasetSize: 12,
    home: { id: null, reason: "not-found", candidates: [] },
    away: { id: 5, reason: "name", candidates: [] },
    kickoff: "2026-12-29T17:00:00.000Z"
  });
  assert.equal(problems.length, 1);
  assert.equal(problems[0].field, "home");
  assert.match(problems[0].message, /No se encontró el equipo local/);
});

test("un nombre ambiguo pide el ID en vez de elegir uno al azar", () => {
  const problems = reportRequestProblems({
    datasetSize: 12,
    home: { id: 1, reason: "ambiguous", candidates: [{ id: 1, name: "Racing" }, { id: 2, name: "Racing" }] },
    away: { id: 5, reason: "name", candidates: [] },
    kickoff: "2026-12-29T17:00:00.000Z"
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0].message, /coincide con varios equipos/);
  assert.match(problems[0].message, /ID/);
});

test("dos veces el mismo equipo se rechaza antes de calcular", () => {
  const problems = reportRequestProblems({
    datasetSize: 12,
    home: { id: 1, reason: "name" },
    away: { id: 1, reason: "name" },
    kickoff: "2026-12-29T17:00:00.000Z"
  });
  assert.deepEqual(problems.map((problem) => problem.field), ["away"]);
  assert.match(problems[0].message, /dos equipos distintos/);
});

test("una petición completa no tiene problemas", () => {
  const problems = reportRequestProblems({
    datasetSize: 12,
    home: { id: 1, reason: "name" },
    away: { id: 5, reason: "name" },
    kickoff: "2026-12-29T17:00:00.000Z"
  });
  assert.deepEqual(problems, []);
  assert.equal(summarizeReportProblems(problems), "");
});

test("sin motor de análisis el problema lo dice, no culpa al equipo", async () => {
  const { reportRequestProblems } = await import("../engine/report-request.js");
  const problems = reportRequestProblems({
    datasetSize: 10,
    home: { id: null, candidates: [], suggestions: [], reason: "engine-missing" },
    away: { id: null, candidates: [], suggestions: [], reason: "engine-missing" },
    kickoff: "2025-01-01T12:00:00.000Z"
  });
  assert.deepEqual(problems.map((problem) => problem.field), ["home", "away"]);
  assert.match(problems[0].message, /motor de análisis no está cargado/);
  assert.doesNotMatch(problems[0].message, /No se encontró el equipo/);
});
