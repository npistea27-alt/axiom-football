import test from "node:test";
import assert from "node:assert/strict";

import {
  FINISHED_STATUSES,
  LEAGUE_NAMES,
  SUPPORTED_LEAGUES,
  leagueLabel,
  validateHistoricalDataset,
  validateHistoricalMatch
} from "../engine/validate-historical-data.js";
import { makeRealMatch as makeMatch } from "./helpers/dataset.js";

const VALID_RECORD = makeMatch({
  id: 1001,
  date: "2024-03-02T18:00:00.000Z",
  homeTeamId: 64,
  awayTeamId: 63,
  homeGoals: 2,
  awayGoals: 1
});

test("un registro completo y finalizado es válido", () => {
  const result = validateHistoricalMatch(VALID_RECORD);
  assert.deepEqual(result, { valid: true, errors: [] });
});

test("los estados finalizados aceptados son FT, AET y PEN", () => {
  assert.deepEqual([...FINISHED_STATUSES].sort(), ["AET", "FT", "PEN"]);
});

test("las ligas soportadas coinciden con la configuración de la PWA", () => {
  assert.deepEqual([...SUPPORTED_LEAGUES].sort((a, b) => a - b), [2, 11, 13, 39, 61, 78, 135, 140, 239]);
});

test("rechaza registros con campos obligatorios ausentes o inválidos", () => {
  const cases = [
    [{ ...VALID_RECORD, fixtureId: null }, /fixtureId/],
    [{ ...VALID_RECORD, fixtureId: "  " }, /fixtureId/],
    [{ ...VALID_RECORD, leagueId: 999 }, /leagueId/],
    [{ ...VALID_RECORD, leagueId: "39a" }, /leagueId/],
    [{ ...VALID_RECORD, season: 1999 }, /season/],
    [{ ...VALID_RECORD, season: 2101 }, /season/],
    [{ ...VALID_RECORD, date: "no-es-fecha" }, /date/],
    [{ ...VALID_RECORD, status: "NS" }, /status no finalizado/],
    [{ ...VALID_RECORD, status: "1H" }, /status no finalizado/],
    [{ ...VALID_RECORD, homeTeamId: null }, /homeTeamId/],
    [{ ...VALID_RECORD, awayTeamId: undefined }, /awayTeamId/],
    [{ ...VALID_RECORD, awayTeamId: 64 }, /iguales/],
    [{ ...VALID_RECORD, homeGoals: -1 }, /homeGoals/],
    [{ ...VALID_RECORD, awayGoals: 1.5 }, /awayGoals/],
    [{ ...VALID_RECORD, fetchedAt: "ayer" }, /fetchedAt/],
    [{ ...VALID_RECORD, dataSource: "PROBABLE" }, /dataSource/]
  ];

  for (const [record, pattern] of cases) {
    const result = validateHistoricalMatch(record);
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some((error) => pattern.test(error)),
      `se esperaba un error que coincidiera con ${pattern}, recibido: ${result.errors.join(" | ")}`
    );
  }

  assert.equal(validateHistoricalMatch(null).valid, false);
});

test("validateHistoricalDataset separa reales, sintéticos, incompletos y duplicados", () => {
  const real = VALID_RECORD;
  const synthetic = makeMatch({
    id: 1002,
    date: "2024-03-03T18:00:00.000Z",
    homeTeamId: 65,
    awayTeamId: 66,
    homeGoals: 0,
    awayGoals: 0,
    dataSource: "SYNTHETIC_TEST_FIXTURE"
  });
  const incomplete = { ...VALID_RECORD, fixtureId: 1003, status: "NS" };
  const duplicate = { ...VALID_RECORD };

  const result = validateHistoricalDataset([real, synthetic, incomplete, duplicate]);

  assert.deepEqual(result.summary, {
    totalInput: 4,
    realCount: 1,
    syntheticCount: 1,
    incompleteCount: 1,
    duplicateCount: 1
  });
  assert.equal(result.real.length, 1);
  assert.equal(result.synthetic.length, 1);
  assert.equal(result.incomplete[0].errors.length > 0, true);
  assert.equal(result.duplicates[0].fixtureId, VALID_RECORD.fixtureId);
});

test("la cobertura se agrega por liga y temporada", () => {
  const result = validateHistoricalDataset([
    VALID_RECORD,
    makeMatch({
      id: 1004,
      leagueId: 140,
      season: 2023,
      date: "2023-09-01T18:00:00.000Z",
      homeTeamId: 529,
      awayTeamId: 530,
      homeGoals: 1,
      awayGoals: 1
    })
  ]);

  assert.equal(result.coverage.length, 2);
  assert.deepEqual(
    result.coverage.map((entry) => `${entry.leagueId}:${entry.season}`).sort(),
    ["140:2023", "39:2024"]
  );
});

test("un dataset vacío o inválido no rompe el validador", () => {
  assert.equal(validateHistoricalDataset(null).summary.totalInput, 0);
  assert.equal(validateHistoricalDataset(undefined).summary.realCount, 0);
});

test("las competiciones soportadas tienen nombre legible y estable", () => {
  assert.equal(leagueLabel(39), "Premier League");
  assert.equal(leagueLabel("140"), "LaLiga");
  assert.equal(leagueLabel(999), "Liga 999", "un ID desconocido no inventa nombre");
  assert.equal(leagueLabel(null), "Sin competición");
  assert.equal(leagueLabel(0), "Sin competición");
  for (const id of SUPPORTED_LEAGUES) {
    assert.ok(LEAGUE_NAMES[id], `${id} debe tener nombre`);
    assert.equal(leagueLabel(id), LEAGUE_NAMES[id]);
  }
});
