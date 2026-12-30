/**
 * Separación estricta de procedencia: el modo real no puede depender de
 * registros sintéticos ni publicar probabilidades cuando el conjunto mezcla
 * orígenes.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { MIXED_POLICY, PROVENANCE_MODES, evaluateMarkets, splitByProvenance } from "../engine/market-catalog.js";
import { validateFamily } from "../engine/family-validation.js";
import { buildStatsDataset } from "./helpers/stats-dataset.js";

const REFERENCE = "2025-06-01T00:00:00.000Z";

function snapshot(evaluation) {
  const out = {};
  for (const family of evaluation.families) {
    for (const market of family.markets) {
      out[market.id] = market.available
        ? market.probabilities.map((selection) => [selection.label, Number(selection.probability.toFixed(12)), selection.push ?? null])
        : null;
    }
  }
  return out;
}

function evaluate(dataset, options = {}) {
  return evaluateMarkets({ homeTeamId: 1, awayTeamId: 5, leagueId: 39, referenceDate: REFERENCE, dataset, ...options });
}

test("splitByProvenance separa reales, sintéticos y sin etiqueta", () => {
  const real = buildStatsDataset({ matches: 10, dataSource: "REAL" });
  const synthetic = buildStatsDataset({ matches: 5, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 3 });
  const unlabelled = buildStatsDataset({ matches: 2, seed: 4 }).map(({ dataSource, ...rest }) => rest);

  const split = splitByProvenance([...real, ...synthetic, ...unlabelled]);
  assert.equal(split.total, 17);
  assert.equal(split.real.length, 10);
  assert.equal(split.synthetic.length, 5);
  assert.equal(split.unlabelled.length, 2);
  assert.equal(split.nonReal, 7);
});

test("el modo real no usa registros sintéticos", () => {
  const real = buildStatsDataset({ matches: 60, dataSource: "REAL" });
  const synthetic = buildStatsDataset({ matches: 40, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 99, homeCorners: 11 });

  const base = evaluate(real);
  const mixedExcluded = evaluate([...real, ...synthetic], { mixedPolicy: MIXED_POLICY.EXCLUDE });

  assert.equal(mixedExcluded.provenance.mode, PROVENANCE_MODES.REAL);
  assert.equal(mixedExcluded.provenance.mixed, true);
  assert.equal(mixedExcluded.provenance.records.excluded, 40);
  assert.deepEqual(snapshot(mixedExcluded), snapshot(base), "los sintéticos no pueden mover ninguna probabilidad");
});

test("modificar los sintéticos no cambia ninguna probabilidad del modo real", () => {
  const real = buildStatsDataset({ matches: 60, dataSource: "REAL" });
  const first = evaluate([...real, ...buildStatsDataset({ matches: 40, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 99 })], {
    mixedPolicy: MIXED_POLICY.EXCLUDE
  });
  const second = evaluate(
    [
      ...real,
      ...buildStatsDataset({ matches: 90, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 7, homeCorners: 14, awayCorners: 9 })
    ],
    { mixedPolicy: MIXED_POLICY.EXCLUDE }
  );
  assert.deepEqual(snapshot(first), snapshot(second));
  assert.deepEqual(snapshot(first), snapshot(evaluate(real)));
});

test("un conjunto mixto no publica probabilidades ni EV", () => {
  const real = buildStatsDataset({ matches: 60, dataSource: "REAL" });
  const synthetic = buildStatsDataset({ matches: 40, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 99 });
  const blocked = evaluate([...real, ...synthetic], { odds: { "corners_total_8.5": [2.5, 1.6] } });

  assert.equal(blocked.provenance.blocked, true);
  assert.match(blocked.provenance.reason, /Conjunto mixto/);
  assert.equal(blocked.provenance.records.used, 0);
  assert.equal(blocked.summary.available, 0);
  const markets = blocked.families.flatMap((family) => family.markets);
  assert.ok(markets.length > 0);
  for (const market of markets) {
    assert.equal(market.probabilities, null, `${market.id} no debe publicar probabilidades`);
    assert.equal(market.available, false);
    assert.equal(market.blocked, true);
    assert.match(market.reason, /Conjunto mixto/);
    assert.equal(market.userOdds ?? null, null);
  }
});

test("el modo de pruebas se identifica y usa los sintéticos", () => {
  const synthetic = buildStatsDataset({ matches: 60, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 5 });
  const testMode = evaluate(synthetic, { includeSynthetic: true });

  assert.equal(testMode.provenance.mode, PROVENANCE_MODES.TEST);
  assert.match(testMode.provenance.label, /pruebas/i);
  assert.equal(testMode.provenance.blocked, false);
  assert.ok(testMode.summary.available > 0);

  const realMode = evaluate(synthetic);
  assert.equal(realMode.provenance.blocked, false);
  assert.equal(realMode.summary.available, 0, "sin datos reales no hay nada que publicar");
});

test("un registro sin etiqueta de procedencia no cuenta como real", () => {
  const unlabelled = buildStatsDataset({ matches: 40, seed: 8 }).map(({ dataSource, ...rest }) => rest);
  const evaluation = evaluate(unlabelled);
  assert.equal(evaluation.provenance.records.real, 0);
  assert.equal(evaluation.provenance.records.unlabelled, 40);
  assert.equal(evaluation.summary.available, 0);
});

test("la validación walk-forward tampoco mezcla procedencias", () => {
  const real = buildStatsDataset({ matches: 60, dataSource: "REAL" });
  const synthetic = buildStatsDataset({ matches: 40, dataSource: "SYNTHETIC_TEST_FIXTURE", seed: 21 });
  const base = validateFamily({ dataset: real, family: "CORNERS" });
  const mixed = validateFamily({ dataset: [...real, ...synthetic], family: "CORNERS" });
  assert.deepEqual(mixed, base);
});
