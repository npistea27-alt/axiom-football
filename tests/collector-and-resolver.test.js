import test from "node:test";
import assert from "node:assert/strict";

import { buildRecords, parseCsv, toIsoDate } from "../scripts/collect-football-data.mjs";
import { resolveTeam, teamIndex, normalizeTeamText } from "../engine/team-resolver.js";

const HEADER = "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG,FTR,HTHG,HTAG,HS,AS,HST,AST,HF,AF,HC,AC,HY,AY,HR,AR";

function csv(...rows) {
  return [HEADER, ...rows].join("\n");
}

function collect(text, { limit = null } = {}) {
  const registry = { teams: {} };
  return buildRecords(text, { code: "E0", seasonCode: "2425", registry, fetchedAt: "2025-06-01T00:00:00.000Z", limit });
}

test("parseCsv respeta comillas, comas internas y BOM", () => {
  const rows = parseCsv('\uFEFFa,b\n"x, y",2\n"di ""hola""",3\n');
  assert.deepEqual(rows, [
    ["a", "b"],
    ["x, y", "2"],
    ['di "hola"', "3"]
  ]);
});

test("toIsoDate acepta dd/mm/aa y dd/mm/aaaa y rechaza basura", () => {
  assert.equal(toIsoDate("16/08/24"), "2024-08-16T12:00:00.000Z");
  assert.equal(toIsoDate("16/08/2024"), "2024-08-16T12:00:00.000Z");
  assert.equal(toIsoDate(""), null);
  assert.equal(toIsoDate("2024-08-16"), null);
  assert.equal(toIsoDate("32/13/24"), null);
});

test("el resultado final se toma de FTHG/FTAG y el descanso se guarda aparte", () => {
  const { records } = collect(csv("E0,16/08/24,12:00,Man United,Fulham,1,0,H,0,0,14,9,5,3,12,10,7,3,2,1,0,0"));
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.homeGoals, 1);
  assert.equal(record.awayGoals, 0);
  assert.equal(record.homeGoalsHT, 0);
  assert.equal(record.awayGoalsHT, 0);
  assert.equal(record.dataSource, "REAL");
  assert.equal(record.status, "FT");
  assert.equal(record.stats.home.corners, 7);
  assert.equal(record.stats.away.corners, 3);
});

test("un descanso mayor que el resultado final se descarta y se registra", () => {
  const { records, problems } = collect(csv("E0,16/08/24,12:00,Man United,Fulham,1,0,H,2,0,14,9,5,3,12,10,7,3,2,1,0,0"));
  assert.equal(records[0].homeGoalsHT, null);
  assert.equal(records[0].awayGoalsHT, null);
  assert.ok(problems.some((problem) => problem.type === "HALFTIME_INCONSISTENT"));
});

test("una fila sin resultado final se descarta en vez de inventarse", () => {
  const { records, problems } = collect(csv("E0,16/08/24,12:00,Man United,Fulham,,,,,,,,,,,,,,,"));
  assert.equal(records.length, 0);
  assert.equal(problems[0].type, "ROW_WITHOUT_RESULT");
});

test("IDs de equipo y de partido son estables entre ejecuciones", () => {
  const text = csv("E0,16/08/24,12:00,Man United,Fulham,1,0,H,0,0,14,9,5,3,12,10,7,3,2,1,0,0");
  const first = collect(text).records[0];
  const second = collect(text).records[0];
  assert.equal(first.fixtureId, second.fixtureId);
  assert.equal(first.homeTeamId, second.homeTeamId);
  assert.ok(first.homeTeamId >= 900000 && first.homeTeamId < 1000000);
  assert.ok(first.fixtureId >= 800000000);
});

test("un duplicado con resultado distinto se detecta y no se duplica", () => {
  const { records, problems } = collect(
    csv(
      "E0,16/08/24,12:00,Man United,Fulham,1,0,H,0,0,14,9,5,3,12,10,7,3,2,1,0,0",
      "E0,16/08/24,12:00,Man United,Fulham,2,0,H,1,0,14,9,5,3,12,10,7,3,2,1,0,0"
    )
  );
  assert.equal(records.length, 1);
  assert.ok(problems.some((problem) => problem.type === "DUPLICATE_CONFLICT"));
});

test("los tiros a puerta mayores que los tiros totales se anulan", () => {
  const { records } = collect(csv("E0,16/08/24,12:00,Man United,Fulham,1,0,H,0,0,5,9,7,3,12,10,7,3,2,1,0,0"));
  assert.equal(records[0].stats.home.shotsTotal, 5);
  assert.equal(records[0].stats.home.shotsOnTarget, null);
});

test("resolveTeam tolera acentos, mayúsculas y abreviaturas", () => {
  const dataset = [
    { homeTeamId: 1, homeTeamName: "Atlético Madrid", awayTeamId: 2, awayTeamName: "Real Betis" },
    { homeTeamId: 2, homeTeamName: "Real Betis", awayTeamId: 1, awayTeamName: "Atlético Madrid" }
  ];
  assert.equal(normalizeTeamText("Atlético  Madrid"), "atletico madrid");
  assert.equal(resolveTeam("atletico madrid", dataset).id, 1);
  assert.equal(resolveTeam("ATLETICO", dataset).id, 1);
  assert.equal(resolveTeam("1", dataset).id, 1);
  assert.equal(teamIndex(dataset).length, 2);
});

test("resolveTeam no elige a ciegas cuando el nombre es ambiguo", () => {
  const dataset = [
    { homeTeamId: 1, homeTeamName: "Manchester United", awayTeamId: 2, awayTeamName: "Fulham" },
    { homeTeamId: 3, homeTeamName: "Manchester City", awayTeamId: 2, awayTeamName: "Fulham" }
  ];
  const resolution = resolveTeam("Manchester", dataset);
  assert.equal(resolution.id, null);
  assert.equal(resolution.reason, "ambiguous");
  assert.equal(resolution.candidates.length, 2);
});

test("resolveTeam sugiere el equipo más cercano cuando no hay coincidencia", () => {
  const dataset = [{ homeTeamId: 1, homeTeamName: "Man United", awayTeamId: 2, awayTeamName: "Fulham" }];
  const resolution = resolveTeam("Man Untd", dataset);
  assert.equal(resolution.reason, "not-found");
  assert.equal(resolution.suggestions[0].id, 1);
});

test("el colector declara que la fuente solo publica la fecha", () => {
  const { records } = collect(csv("E0,16/08/24,12:00,Man United,Fulham,1,0,H,0,0,14,9,5,3,12,10,7,3,2,1,0,0"));
  assert.equal(records[0].kickoffPrecision, "date", "sin hora fiable no se puede fingir una");
  assert.match(records[0].date, /T12:00:00\.000Z$/, "la fecha se conserva a mediodía UTC como referencia");
  assert.equal(records[0].date.slice(0, 10), "2024-08-16", "el día no cambia");
});

test("matchQueryTokens comparte criterio con el resolutor", async () => {
  const { matchQueryTokens, tokenize } = await import("../engine/team-resolver.js");
  assert.deepEqual(tokenize("Man Utd"), ["man", "utd"], "tokenizar normaliza en minúsculas sin tildes");
  assert.equal(matchQueryTokens("Man United", "Man Utd"), true, "el alias «utd» se resuelve al comparar");
  assert.equal(matchQueryTokens("Man United", "Manchester United"), true);
  assert.equal(matchQueryTokens("Nott'm Forest", "nottingham"), true);
  assert.equal(matchQueryTokens("Ath Madrid", "atletico madrid"), true);
  assert.equal(matchQueryTokens("Ath Bilbao", "atletico madrid"), false, "no confunde dos equipos distintos");
  assert.equal(matchQueryTokens("Chelsea", "real madrid"), false);
  assert.equal(matchQueryTokens("Chelsea", ""), true, "una consulta vacía no filtra");
});
