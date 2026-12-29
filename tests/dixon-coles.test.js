import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_MAX_GOALS,
  MIN_SAMPLE_MATCHES,
  dixonColesTau,
  predictMatchDixonColes,
  verifyProbabilityCoherence
} from "../engine/dixon-coles.js";
import { buildTeamHistory } from "./helpers/dataset.js";

function assertClose(actual, expected, epsilon, label) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${label}: esperado ${expected}, recibido ${actual} (tolerancia ${epsilon})`
  );
}

test("con muestra suficiente las familias de probabilidad suman 1", () => {
  const prediction = predictMatchDixonColes({
    homeMatches: buildTeamHistory({ count: 14, goalsFor: 1.6, goalsAgainst: 0.9 }),
    awayMatches: buildTeamHistory({ count: 14, goalsFor: 1.1, goalsAgainst: 1.3 }),
    referenceDate: "2024-12-31T00:00:00.000Z"
  });

  assert.equal(prediction.status, "OK");
  const p = prediction.probabilities;

  assertClose(p.homeWin + p.draw + p.awayWin, 1, 1e-9, "1X2");
  assertClose(p.over05 + p.under05, 1, 1e-9, "OU0.5");
  assertClose(p.over15 + p.under15, 1, 1e-9, "OU1.5");
  assertClose(p.over25 + p.under25, 1, 1e-9, "OU2.5");
  assertClose(p.over35 + p.under35, 1, 1e-9, "OU3.5");
  assertClose(p.bttsYes + p.bttsNo, 1, 1e-9, "BTTS");

  assert.equal(verifyProbabilityCoherence(p).coherent, true);
  assert.equal(prediction.topExactScores.length, 5);
  assert.ok(prediction.expectedGoals.home > 0 && prediction.expectedGoals.home <= 6);
  assert.ok(prediction.expectedGoals.away > 0 && prediction.expectedGoals.away <= 6);
});

test("con muestra insuficiente se abstiene y no inventa probabilidades", () => {
  const prediction = predictMatchDixonColes({
    homeMatches: buildTeamHistory({ count: MIN_SAMPLE_MATCHES - 1 }),
    awayMatches: buildTeamHistory({ count: MIN_SAMPLE_MATCHES }),
    referenceDate: "2024-12-31T00:00:00.000Z"
  });

  assert.equal(prediction.status, "SIN_APUESTA");
  assert.equal(prediction.probabilities, null);
  assert.equal(prediction.expectedGoals, null);
  assert.match(prediction.reason, /Muestra insuficiente/);
  assert.equal(prediction.recommendation, "SIN APUESTA");
  assert.equal(prediction.quality.sampleQuality, "INSUFFICIENT");
});

test("sin partidos se abstiene igualmente", () => {
  const prediction = predictMatchDixonColes({ homeMatches: [], awayMatches: [] });
  assert.equal(prediction.status, "SIN_APUESTA");
  assert.deepEqual(prediction.sampleSize, { home: 0, away: 0 });
});

test("la rejilla de marcadores respeta el límite configurado", () => {
  const prediction = predictMatchDixonColes({
    homeMatches: buildTeamHistory({ count: 12 }),
    awayMatches: buildTeamHistory({ count: 12 }),
    referenceDate: "2024-12-31T00:00:00.000Z"
  });
  const [top] = prediction.topExactScores;
  assert.ok(top.homeGoals <= DEFAULT_MAX_GOALS);
  assert.ok(top.awayGoals <= DEFAULT_MAX_GOALS);
});

test("dixonColesTau aplica la corrección en los marcadores bajos", () => {
  assertClose(dixonColesTau(0, 0, 1.4, 1.1, -0.08), 1 + 1.4 * 1.1 * 0.08, 1e-12, "tau 0-0");
  assertClose(dixonColesTau(1, 0, 1.4, 1.1, -0.08), 1 - 1.1 * 0.08, 1e-12, "tau 1-0");
  assertClose(dixonColesTau(0, 1, 1.4, 1.1, -0.08), 1 - 1.4 * 0.08, 1e-12, "tau 0-1");
  assertClose(dixonColesTau(1, 1, 1.4, 1.1, -0.08), 1 + 0.08, 1e-12, "tau 1-1");
  assert.equal(dixonColesTau(2, 2, 1.4, 1.1, -0.08), 1);
});

test("dixonColesTau nunca devuelve valores negativos", () => {
  const tau = dixonColesTau(0, 0, 5, 5, -0.9);
  assert.ok(tau >= 0);
});

test("verifyProbabilityCoherence detecta sumas incorrectas", () => {
  const result = verifyProbabilityCoherence({
    homeWin: 0.5,
    draw: 0.3,
    awayWin: 0.1,
    over05: 0.9,
    under05: 0.1,
    over15: 0.7,
    under15: 0.3,
    over25: 0.5,
    under25: 0.5,
    over35: 0.3,
    under35: 0.7,
    bttsYes: 0.5,
    bttsNo: 0.5
  });
  assert.equal(result.coherent, false);
  assert.ok(result.errors.some((error) => error.includes("1X2")));
});
