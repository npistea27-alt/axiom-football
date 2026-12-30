import test from "node:test";
import assert from "node:assert/strict";

import { buildBlocks, oddsEvaluationState, prepareDataset, runWalkForward, verdictFor } from "../backtest/lib/walk-forward.js";
import { createBaselineTracker, uniformProbabilities } from "../backtest/lib/baselines.js";
import { makeLeagueSchedule, makeTestConfig } from "./helpers/backtest-fixtures.js";

const SCHEDULE = { teams: 4, rounds: 14, startDay: "2024-01-06", daysBetween: 7 };
const CONFIG = makeTestConfig();

function run(records, config = CONFIG) {
  return runWalkForward({ records, config });
}

function blockOf(result, index) {
  return result.blocks[index];
}

function probabilitiesOf(result, fixtureId, marketId) {
  const row = result.predictions.find((entry) => String(entry.fixtureId) === String(fixtureId));
  const market = row?.markets.find((entry) => entry.id === marketId);
  return market ? market.probabilities : null;
}

test("los bloques son contiguos, no se solapan y cubren el periodo", () => {
  const blocks = buildBlocks({ from: "2024-03-01", to: "2024-04-30", blockDays: 30 });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { index: 0, from: "2024-03-01", to: "2024-03-30", fromMs: blocks[0].fromMs, toMs: blocks[0].toMs });
  assert.equal(blocks[1].from, "2024-03-31");
  assert.equal(blocks[0].toMs, blocks[1].fromMs, "sin hueco ni solape");
  assert.ok(blocks[1].toMs <= new Date("2024-04-30T00:00:00.000Z").getTime());
});

test("la validación de bloques rechaza periodos imposibles", () => {
  assert.throws(() => buildBlocks({ from: "2024-05-01", to: "2024-04-01", blockDays: 30 }), /posterior/);
  assert.throws(() => buildBlocks({ from: "2024-03-01", to: "2024-04-01", blockDays: 0 }), /positiva/);
});

test("control anti-leakage: un resultado futuro no cambia predicciones pasadas", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const block0 = blockOf(base, 0);
  assert.equal(base.summary.blocks, 2);
  assert.ok(base.summary.scoredMatches > 0, "el fixture debe producir partidos puntuados");

  const futureDay = blockOf(base, 1).from;
  const mutated = records.map((record) =>
    record.date.slice(0, 10) >= futureDay ? { ...record, homeGoals: 9, awayGoals: 0 } : record
  );
  const after = run(mutated);
  const comparable = (result) =>
    result.predictions.filter((row) => row.day < futureDay).map((row) => ({ id: row.fixtureId, markets: row.markets }));
  assert.deepEqual(comparable(after), comparable(base), "las predicciones del bloque 0 deben ser idénticas");
  const controls0 = base.controls.blocks[0];
  assert.ok(controls0.historyBeforeBlockStart, "la historia del bloque nunca llega a su fecha de inicio");
  assert.equal(controls0.evaluatedFixturesInHistory, 0);
  assert.equal(controls0.sameDayRecordsInHistory, 0);
});

test("control anti-leakage: el resultado del propio partido no es entrada", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const target = base.predictions[0].fixtureId;
  const mutated = records.map((record) => (record.fixtureId === target ? { ...record, homeGoals: 7, awayGoals: 0 } : record));
  const after = run(mutated);

  const before = probabilitiesOf(base, target, "result_1x2");
  const now = probabilitiesOf(after, target, "result_1x2");
  assert.deepEqual(now, before, "las probabilidades no pueden depender del marcador del propio partido");

  const rowBefore = base.predictions.find((row) => row.fixtureId === target);
  const rowAfter = after.predictions.find((row) => row.fixtureId === target);
  const marketBefore = rowBefore.markets.find((market) => market.id === "result_1x2");
  const marketAfter = rowAfter.markets.find((market) => market.id === "result_1x2");
  assert.ok(marketBefore.outcome);
  assert.equal(marketAfter.outcome, "HOME", "el marcador mutado se liquida como victoria local");
  assert.notEqual(marketAfter.outcome, marketBefore.outcome, "el resultado cambia la puntuación, no la predicción");
  assert.notEqual(marketAfter.brier, null, "el marcador sí se usa para puntuar");
});

test("control anti-leakage: dos partidos del mismo día no se ven entre sí", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const evaluatedDay = base.predictions.find((row) => row.day >= "2024-03-01").day;
  const sameDay = base.predictions.filter((row) => row.day === evaluatedDay);
  assert.ok(sameDay.length >= 2, "el fixture debe tener dos partidos el mismo día");

  const controls = base.controls.blocks.find((block) => block.from <= evaluatedDay && evaluatedDay <= block.to);
  assert.equal(controls.sameDayRecordsInHistory, 0, "ningún registro del mismo día entra en la historia");

  const other = sameDay.find((row) => row.fixtureId !== sameDay[0].fixtureId);
  const mutated = records.map((record) =>
    record.fixtureId === other.fixtureId
      ? { ...record, homeGoals: 6, awayGoals: 6, stats: { ...record.stats, home: { ...record.stats.home, corners: 25 }, away: { ...record.stats.away, corners: 25 } } }
      : record
  );
  const after = run(mutated);
  assert.deepEqual(
    probabilitiesOf(after, sameDay[0].fixtureId, "corners_total_9.5"),
    probabilitiesOf(base, sameDay[0].fixtureId, "corners_total_9.5"),
    "los corners del partido gemelo del mismo día no pueden filtrarse"
  );
});

test("control anti-leakage: los datos sintéticos no se evalúan ni alimentan el modelo", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const synthetic = {
    ...records[0],
    fixtureId: 900001,
    date: "2024-02-10T12:00:00.000Z",
    homeGoals: 12,
    awayGoals: 0,
    dataSource: "SYNTHETIC_TEST_FIXTURE"
  };
  const withSynthetic = run([...records, synthetic]);
  assert.equal(withSynthetic.summary.provenance.synthetic, 1);
  assert.equal(withSynthetic.summary.evaluatedMatches, base.summary.evaluatedMatches);
  assert.deepEqual(
    withSynthetic.predictions.map((row) => row.markets),
    base.predictions.map((row) => row.markets)
  );
  assert.equal(withSynthetic.predictions.some((row) => row.fixtureId === 900001), false);
});

test("control anti-leakage: un duplicado no se evalúa dos veces", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const duplicated = run([...records, { ...records[3] }]);
  assert.equal(duplicated.summary.duplicates.count, 1);
  assert.equal(duplicated.summary.evaluatedMatches, base.summary.evaluatedMatches);
  assert.deepEqual(
    duplicated.predictions.map((row) => row.fixtureId),
    base.predictions.map((row) => row.fixtureId)
  );
});

test("sin estadísticas de partido los mercados de corners no se liquidan", () => {
  const records = makeLeagueSchedule({ ...SCHEDULE, withStats: false });
  const result = run(records);
  const row = result.predictions.find((entry) => entry.markets.some((market) => market.id === "corners_total"));
  assert.ok(row, "sin estadísticas el motor publica el marcador de posición de corners");
  const corners = row.markets.find((market) => market.id === "corners_total");
  assert.equal(corners.settlement, "UNAVAILABLE", "sin línea ni selecciones no hay nada que liquidar");
  assert.equal(corners.available, false);
  assert.match(corners.reason, /corners/i);
  const coverage = result.coverage.find((entry) => entry.marketId === "corners_total");
  assert.ok(coverage.abstained > 0);
  const result1x2 = row.markets.find((market) => market.id === "result_1x2");
  assert.equal(result1x2.settlement, "SETTLED", "el resultado final sí se liquida");
});

test("el baseline se calcula solo con historia previa", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const market = base.metrics["result_ou25"];
  assert.ok(market, "result_ou25 debe existir");
  assert.ok(market.baseline.n > 0, "el baseline debe tener observaciones pareadas");
  assert.ok(market.baseline.brier > 0);

  const baselineOf = (result) =>
    result.predictions
      .filter((row) => row.day < blockOf(result, 1).from)
      .map((row) => row.markets.find((market) => market.id === "result_ou25")?.baseline ?? null);
  assert.ok(baselineOf(base).some((entry) => entry !== null), "el bloque 0 debe tener baseline");

  // Cambiar resultados del bloque 0 no puede cambiar el baseline de ese bloque:
  // el baseline solo mira partidos anteriores a su inicio.
  const evaluateDay = blockOf(base, 0).from;
  const mutated = records.map((record) =>
    record.date.slice(0, 10) >= evaluateDay ? { ...record, homeGoals: 8, awayGoals: 8 } : record
  );
  const after = run(mutated);
  assert.deepEqual(baselineOf(after), baselineOf(base), "el baseline no puede usar resultados del bloque evaluado");

  // Y mover la historia previa sí cambia el modelo: el test anterior de fuga
  // cubre esa dirección con los resultados futuros.
  const historyChanged = records.map((record) =>
    record.date.slice(0, 10) < evaluateDay ? { ...record, homeGoals: 5, awayGoals: 0 } : record
  );
  const shifted = run(historyChanged);
  assert.notDeepEqual(
    shifted.predictions.map((row) => row.markets),
    base.predictions.map((row) => row.markets),
    "cambiar la historia previa debe cambiar las predicciones"
  );
});

test("las probabilidades 1X2 publicadas suman uno dentro de tolerancia", () => {
  const result = run(makeLeagueSchedule(SCHEDULE));
  let checked = 0;
  for (const row of result.predictions) {
    const market = row.markets.find((entry) => entry.id === "result_1x2");
    if (!market || market.probabilities.length !== 3) continue;
    const total = market.probabilities.reduce((acc, selection) => acc + selection.p, 0);
    assert.ok(Math.abs(total - 1) < 1e-4, `1X2 no suma 1: ${total}`);
    checked += 1;
  }
  assert.ok(checked > 0);
});

test("prepareDataset descarta registros sin marcador y los reporta", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const broken = { ...records[0], fixtureId: 5555, homeGoals: null, awayGoals: null };
  const prepared = prepareDataset([...records, broken]);
  assert.equal(prepared.records.length, records.length);
  assert.equal(prepared.invalid.length, 1);
  assert.match(prepared.invalid[0].reason, /marcador/);
});

test("el veredicto nunca valida un mercado", () => {
  const model = { n: 5, brier: 0.4, logLoss: 0.7 };
  const baseline = { n: 5, brier: 0.6, logLoss: 0.8 };
  const delta = { brierDelta: -0.2, logLossDelta: -0.1 };
  assert.equal(verdictFor(model, baseline, delta, { minObservations: 100 }).state, "NO_VALIDADO");
  assert.equal(verdictFor({ n: 0 }, baseline, delta, { minObservations: 10 }).state, "NO_EVALUABLE");
  const enough = verdictFor({ n: 500, brier: 0.4, logLoss: 0.7 }, { n: 500, brier: 0.6 }, delta, { minObservations: 200 });
  assert.equal(enough.state, "NO_VALIDADO");
  const worse = verdictFor({ n: 500, brier: 0.7, logLoss: 0.9 }, { n: 500, brier: 0.6 }, { brierDelta: 0.1, logLossDelta: 0.1 }, { minObservations: 200 });
  assert.equal(worse.state, "NO_SUPERA_BASELINE");
});

test("las cuotas históricas se declaran no evaluables", () => {
  const odds = oddsEvaluationState();
  assert.equal(odds.state, "NO EVALUABLE — CUOTAS HISTÓRICAS INSUFICIENTES");
  assert.match(odds.reason, /timestamp anterior al kickoff/);
});

test("el baseline histórico respeta el mínimo de observaciones y el push", () => {
  const tracker = createBaselineTracker({ minObservations: 2 });
  const shape = {
    id: "corners_total_9",
    line: 9,
    probabilities: [{ label: "Más de 9", probability: 0.5 }, { label: "Menos de 9", probability: 0.5 }],
    family: "CORNERS"
  };
  tracker.registerMarkets([shape]);
  tracker.observe({ leagueId: 39, stats: { home: { corners: 5 }, away: { corners: 4 } }, homeGoals: 1, awayGoals: 0 }); // 9 = línea: push
  tracker.observe({ leagueId: 39, stats: { home: { corners: 3 }, away: { corners: 2 } }, homeGoals: 1, awayGoals: 0 }); // 5 < 9
  let result = tracker.probabilitiesFor(shape, 39);
  assert.equal(result.probabilities, null, "un push no cuenta como observación");
  assert.equal(result.observations, 1);

  tracker.observe({ leagueId: 39, stats: { home: { corners: 6 }, away: { corners: 6 } }, homeGoals: 1, awayGoals: 0 }); // 12 > 9
  tracker.observe({ leagueId: 39, stats: { home: { corners: 7 }, away: { corners: 4 } }, homeGoals: 1, awayGoals: 0 }); // 11 > 9
  result = tracker.probabilitiesFor(shape, 39);
  assert.equal(result.observations, 3, "el push sigue fuera del recuento");
  assert.ok(Array.isArray(result.probabilities));
  const total = result.probabilities.reduce((acc, value) => acc + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, "las frecuencias suavizadas suman 1");
  assert.ok(result.probabilities[0] > result.probabilities[1], "más de 9 debe ser más frecuente");

  const uniform = uniformProbabilities(shape);
  assert.equal(uniform.length, 2);
  assert.ok(Math.abs(uniform[0] - 0.5) < 1e-12);

  const missing = tracker.probabilitiesFor(shape, 999);
  assert.equal(missing.probabilities, null);
});
