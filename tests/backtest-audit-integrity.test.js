import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runWalkForward, verdictFor } from "../backtest/lib/walk-forward.js";
import { createBaselineTracker } from "../backtest/lib/baselines.js";
import { pairedDeltaFromPairs } from "../backtest/lib/metrics.js";
import { engineFingerprint, harnessFingerprint, runChecksumOf } from "../backtest/lib/identity.js";
import { makeLeagueSchedule, makeTestConfig } from "./helpers/backtest-fixtures.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEDULE = { teams: 4, rounds: 14, startDay: "2024-01-06", daysBetween: 7 };
const CONFIG = makeTestConfig();
const PAIR_MARKETS = ["result_1x2", "result_ou25", "result_btts"];

function run(records, config = CONFIG) {
  return runWalkForward({ records, config });
}

function rowOf(result, fixtureId) {
  return result.predictions.find((row) => String(row.fixtureId) === String(fixtureId));
}

function marketOf(result, fixtureId, marketId) {
  return rowOf(result, fixtureId)?.markets.find((market) => market.id === marketId) ?? null;
}

test("identidad de la ejecución: reproducible y sensible a cada componente", () => {
  const engine = engineFingerprint(REPO);
  const harness = harnessFingerprint(REPO);
  assert.match(engine.sha256, /^[0-9a-f]{64}$/);
  assert.match(harness.sha256, /^[0-9a-f]{64}$/);
  assert.ok(harness.files >= 6, "el arnés incluye runner y librerías");

  const base = { engine, harness, datasetChecksum: "dataset", configHash: "config" };
  const referencia = runChecksumOf(base);
  assert.equal(runChecksumOf(base), referencia, "la misma entrada debe dar la misma identidad");
  assert.equal(runChecksumOf({ ...base, engine: engineFingerprint(REPO) }), referencia, "la huella del motor es estable");

  assert.notEqual(runChecksumOf({ ...base, datasetChecksum: "otro" }), referencia);
  assert.notEqual(runChecksumOf({ ...base, configHash: "otra" }), referencia);
  assert.notEqual(runChecksumOf({ ...base, engine: { sha256: "0".repeat(64) } }), referencia);
  assert.notEqual(runChecksumOf({ ...base, harness: { sha256: "1".repeat(64) } }), referencia);
  assert.throws(() => runChecksumOf({ ...base, datasetChecksum: "" }), /identidad/i);
});

test("un mercado publicado tarde no se queda sin baseline", () => {
  const labels = [{ label: "Local" }, { label: "Empate" }, { label: "Visitante" }];
  const tracker = createBaselineTracker({ minObservations: 3 });
  // Primera aparición: el motor se abstiene por muestra insuficiente.
  tracker.registerMarkets([{ id: "result_1x2", probabilities: [] }]);

  const records = makeLeagueSchedule({ teams: 4, rounds: 3, startDay: "2024-01-06", daysBetween: 7 });
  for (const record of records) tracker.observe(record);

  // El mercado aparece después con selecciones publicadas.
  tracker.registerMarkets([{ id: "result_1x2", probabilities: labels }]);
  const baseline = tracker.probabilitiesFor({ id: "result_1x2", probabilities: labels }, 39);

  assert.ok(baseline.probabilities, "el baseline no puede quedar vacío por una forma inicial sin etiquetas");
  assert.equal(baseline.observations, records.length, "debe reutilizar solo partidos ya observados");
  const total = baseline.probabilities.reduce((acc, value) => acc + value, 0);
  assert.ok(Math.abs(total - 1) < 1e-9);
});

test("modelo y baseline se puntúan sobre exactamente las mismas observaciones", () => {
  const result = run(makeLeagueSchedule(SCHEDULE));
  const coverage = new Map(result.coverage.map((entry) => [entry.marketId, entry]));

  let checked = 0;
  for (const marketId of PAIR_MARKETS) {
    const entry = result.metrics[marketId];
    const cover = coverage.get(marketId);
    if (!entry || entry.model.n === 0) continue;
    assert.equal(entry.delta.n, entry.baseline.n, `${marketId}: el delta debe usar todos los pares del baseline`);
    assert.equal(entry.delta.n, entry.model.n, `${marketId}: el baseline cubre todas las observaciones del modelo`);
    assert.equal(cover.baselineScored, cover.scored, `${marketId}: baselineScored debe igualar scored`);
    assert.equal(cover.baselineScored + cover.baselineSkipped, cover.scored);
    checked += 1;
  }
  assert.ok(checked >= 2, "el fixture debe producir mercados pareados");

  // Cada fila puntuada lleva su baseline: no hay observaciones sueltas.
  let rows = 0;
  for (const row of result.predictions) {
    for (const market of row.markets) {
      if (!market.scored || !PAIR_MARKETS.includes(market.id)) continue;
      assert.ok(market.baseline, `${market.id} puntuado sin baseline en ${row.fixtureId}`);
      rows += 1;
    }
  }
  assert.ok(rows > 0);
});

test("la contabilidad de pushes, abstenciones y no liquidables cuadra", () => {
  const result = run(makeLeagueSchedule(SCHEDULE));
  let attempted = 0;
  for (const entry of result.coverage) {
    attempted += entry.attempted;
    assert.equal(
      entry.scored + entry.pushed + entry.notSettleable + entry.abstained,
      entry.attempted,
      `${entry.marketId}: toda observación intentada debe clasificarse una sola vez`
    );
    assert.ok(entry.baselineScored <= entry.scored, `${entry.marketId}: no puede haber más baselines que observaciones`);
  }
  assert.equal(
    result.coverage.reduce((acc, entry) => acc + entry.scored, 0) + result.coverage.reduce((acc, e) => acc + e.pushed + e.notSettleable + e.abstained, 0),
    attempted
  );
  assert.equal(pairedDeltaFromPairs([]).n, 0);
  assert.equal(pairedDeltaFromPairs([{ brier: 0.2, logLoss: 0.1 }]).n, 1);
});

test("el motivo del veredicto describe el intervalo real", () => {
  const model = { n: 500, brier: 0.30, logLoss: 0.60 };
  const baseline = { n: 500, brier: 0.34, logLoss: 0.66 };
  const criteria = { minObservations: 100 };

  const excluye = verdictFor(model, baseline, {
    brierDelta: -0.04,
    logLossDelta: -0.06,
    deltaCI: { lower: -0.07, upper: -0.01, blocks: 12 }
  }, criteria);
  assert.equal(excluye.state, "NO_VALIDADO", "un buen resultado nunca valida por sí solo");
  assert.match(excluye.reason, /excluye cero/);

  const incluye = verdictFor(model, baseline, {
    brierDelta: -0.04,
    logLossDelta: -0.06,
    deltaCI: { lower: -0.09, upper: 0.02, blocks: 12 }
  }, criteria);
  assert.equal(incluye.state, "NO_VALIDADO");
  assert.match(incluye.reason, /incluye cero/);

  const sinIntervalo = verdictFor(model, baseline, { brierDelta: -0.04, logLossDelta: -0.06 }, criteria);
  assert.equal(sinIntervalo.state, "NO_VALIDADO");
  assert.match(sinIntervalo.reason, /incluye cero/);
});

test("el veredicto del runner usa el mismo intervalo que publica", () => {
  const result = run(makeLeagueSchedule(SCHEDULE));
  let comprobados = 0;
  for (const entry of Object.values(result.metrics)) {
    const delta = entry.delta;
    if (!(delta.brierDelta < 0 && delta.logLossDelta < 0)) continue;
    const ci = delta.deltaCI ?? {};
    const excludesZero = Number.isFinite(ci.lower) && Number.isFinite(ci.upper) && (ci.upper < 0 || ci.lower > 0);
    assert.equal(
      entry.verdict.reason.includes("excluye cero"),
      excludesZero,
      `${entry.marketId}: el motivo debe coincidir con el intervalo publicado`
    );
    assert.equal(entry.verdict.state, "NO_VALIDADO");
    comprobados += 1;
  }
  assert.ok(comprobados > 0, "el fixture debe tener mercados que mejoran al baseline");
});

test("mutar resultados futuros no cambia ni predicciones ni baselines pasados", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const futureDay = base.blocks[1].from;

  const mutated = records.map((record) =>
    record.date.slice(0, 10) >= futureDay
      ? {
          ...record,
          homeGoals: 9,
          awayGoals: 0,
          stats: {
            ...record.stats,
            home: { ...record.stats.home, corners: 30 },
            away: { ...record.stats.away, corners: 0 }
          }
        }
      : record
  );
  const after = run(mutated);

  const pastOf = (result) =>
    result.predictions
      .filter((row) => row.day < futureDay)
      .map((row) => ({ id: row.fixtureId, markets: row.markets }));
  assert.deepEqual(pastOf(after), pastOf(base), "el futuro no puede alterar el pasado");
  assert.equal(base.controls.summary.sameDayRecords, 0);
  assert.equal(base.controls.summary.leakedFixtures, 0);
});

test("mutar un partido del mismo día no cambia el modelo ni el baseline del gemelo", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const evaluated = base.predictions.find((row) => row.day >= base.blocks[0].from);
  const twins = base.predictions.filter((row) => row.day === evaluated.day);
  assert.ok(twins.length >= 2, "el fixture debe tener dos partidos el mismo día");
  const twin = twins.find((row) => row.fixtureId !== evaluated.fixtureId);

  const mutated = records.map((record) =>
    record.fixtureId === twin.fixtureId
      ? {
          ...record,
          homeGoals: 7,
          awayGoals: 7,
          stats: {
            ...record.stats,
            home: { ...record.stats.home, corners: 25, yellowCards: 9 },
            away: { ...record.stats.away, corners: 25, yellowCards: 9 }
          }
        }
      : record
  );
  const after = run(mutated);

  for (const marketId of [...PAIR_MARKETS, "corners_total_9.5"]) {
    assert.deepEqual(
      marketOf(after, evaluated.fixtureId, marketId),
      marketOf(base, evaluated.fixtureId, marketId),
      `${marketId}: el gemelo del mismo día no puede filtrarse`
    );
  }
  // El partido mutado sí cambia su propia puntuación.
  assert.notEqual(
    String(marketOf(after, twin.fixtureId, "result_1x2").outcome),
    String(marketOf(base, twin.fixtureId, "result_1x2").outcome)
  );
});

test("mutar el marcador propio no cambia su probabilidad pero sí su puntuación", () => {
  const records = makeLeagueSchedule(SCHEDULE);
  const base = run(records);
  const row = base.predictions.find((entry) => entry.markets.find((market) => market.id === "result_ou25")?.scored);
  const mutated = records.map((record) =>
    record.fixtureId === row.fixtureId ? { ...record, homeGoals: 5, awayGoals: 4 } : record
  );
  const after = run(mutated);

  for (const marketId of PAIR_MARKETS) {
    const before = marketOf(base, row.fixtureId, marketId);
    const now = marketOf(after, row.fixtureId, marketId);
    assert.deepEqual(now.probabilities, before.probabilities, `${marketId}: la probabilidad no depende del resultado`);
    assert.deepEqual(now.baseline, before.baseline, `${marketId}: el baseline del partido no depende de su resultado`);
  }
  assert.notEqual(marketOf(after, row.fixtureId, "result_ou25").outcome, marketOf(base, row.fixtureId, "result_ou25").outcome);
  assert.notEqual(marketOf(after, row.fixtureId, "result_ou25").brier, marketOf(base, row.fixtureId, "result_ou25").brier);
});
