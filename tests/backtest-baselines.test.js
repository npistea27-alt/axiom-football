import test from "node:test";
import assert from "node:assert/strict";

import { binaryBaselineProbabilities, baselineProbabilities, runWalkForwardBacktest } from "../engine/backtest.js";
import { buildLeagueDataset } from "./helpers/dataset.js";

const KINDS = ["uniform", "league", "homeRate"];

test("el baseline uniforme de Over 2.5 y BTTS no sale del modelo", () => {
  assert.deepEqual(binaryBaselineProbabilities("uniform", { over25: 0.93, btts: 0.07 }), {
    over25: 0.5,
    bttsYes: 0.5
  });
  assert.deepEqual(binaryBaselineProbabilities("uniform", null), { over25: 0.5, bttsYes: 0.5 });
});

test("el baseline de liga usa la frecuencia histórica, no las probabilidades del modelo", () => {
  assert.deepEqual(binaryBaselineProbabilities("league", { over25: 0.42, btts: 0.33 }), {
    over25: 0.42,
    bttsYes: 0.33
  });
  assert.deepEqual(binaryBaselineProbabilities("homeRate", { over25: 0.61, btts: 0.55 }), {
    over25: 0.61,
    bttsYes: 0.55
  });
});

test("Over 2.5 y BTTS nunca se comparan contra el propio modelo", () => {
  const { records } = buildLeagueDataset({ rounds: 24, dataSource: "REAL" });
  const result = runWalkForwardBacktest(records);

  assert.ok(result.dixonColes.evaluated > 0);
  for (const kind of KINDS) {
    assert.notEqual(result.baselines[kind].brierOU25, result.dixonColes.brierOU25, `${kind}: Over 2.5 copia el modelo`);
    assert.notEqual(result.baselines[kind].brierBtts, result.dixonColes.brierBtts, `${kind}: BTTS copia el modelo`);
  }
});

test("los baselines no dependen de los parámetros del modelo", () => {
  const { records } = buildLeagueDataset({ rounds: 24, dataSource: "REAL" });
  const uno = runWalkForwardBacktest(records, { rho: -0.12, homeAdvantage: 1.05 });
  const otro = runWalkForwardBacktest(records, { rho: 0, homeAdvantage: 1.25 });

  assert.notEqual(uno.dixonColes.brierOU25, otro.dixonColes.brierOU25, "el modelo debe cambiar");
  assert.notEqual(uno.dixonColes.brier1X2, otro.dixonColes.brier1X2);
  for (const kind of KINDS) {
    assert.equal(uno.baselines[kind].brier1X2, otro.baselines[kind].brier1X2, `${kind}: 1X2 depende del modelo`);
    assert.equal(uno.baselines[kind].brierOU25, otro.baselines[kind].brierOU25, `${kind}: Over 2.5 depende del modelo`);
    assert.equal(uno.baselines[kind].brierBtts, otro.baselines[kind].brierBtts, `${kind}: BTTS depende del modelo`);
  }
});

test("el baseline de liga acumula solo partidos anteriores al evaluado", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const { rows } = runWalkForwardBacktest(records, { collectRows: true });

  assert.ok(rows.length > 10);
  let previous = -1;
  for (const row of rows) {
    assert.ok(row.leagueMatchesBefore >= previous, "el contador de historia no puede retroceder");
    previous = row.leagueMatchesBefore;
    // Con k = 1 y n partidos previos, la tasa suavizada está siempre en (0, 1).
    assert.ok(row.baselineOver25 > 0 && row.baselineOver25 < 1);
    assert.ok(row.baselineBttsYes > 0 && row.baselineBttsYes < 1);
    assert.equal(row.uniformOver25, 0.5);
  }
  assert.equal(rows[rows.length - 1].leagueMatchesBefore >= rows[0].leagueMatchesBefore, true);
});

test("mutar el resultado de un partido no cambia su propia predicción ni las anteriores", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const base = runWalkForwardBacktest(records, { collectRows: true });

  const mutado = records.map((record, index) =>
    index === records.length - 1 ? { ...record, homeGoals: 0, awayGoals: 9 } : record
  );
  const conFuturo = runWalkForwardBacktest(mutado, { collectRows: true });

  assert.deepEqual(conFuturo.rows, base.rows, "el marcador del partido no puede ser entrada del modelo");
  // El cambio sí llega a las métricas: otro resultado, otro Brier.
  assert.notEqual(conFuturo.dixonColes.brier1X2, base.dixonColes.brier1X2);
});

test("añadir un partido futuro no altera los cálculos anteriores", () => {
  const { records } = buildLeagueDataset({ rounds: 20, dataSource: "REAL" });
  const base = runWalkForwardBacktest(records, { collectRows: true });

  const ultimo = records[records.length - 1];
  const futuro = {
    ...ultimo,
    fixtureId: 90001,
    date: new Date(new Date(ultimo.date).getTime() + 3 * 86400000).toISOString(),
    homeGoals: 4,
    awayGoals: 4
  };
  const extendido = runWalkForwardBacktest([...records, futuro], { collectRows: true });

  assert.equal(extendido.rows.length, base.rows.length + 1);
  for (let i = 0; i < base.rows.length; i += 1) {
    assert.deepEqual(extendido.rows[i], base.rows[i], `fila ${i} cambió al añadir un partido futuro`);
  }
});

test("las referencias 1X2 siguen siendo válidas y suman uno", () => {
  const rates = { homeWin: 0.45, draw: 0.27, awayWin: 0.28 };
  for (const kind of KINDS) {
    const probs = baselineProbabilities(kind, rates);
    const total = probs.homeWin + probs.draw + probs.awayWin;
    assert.ok(Math.abs(total - 1) < 1e-9, `${kind} no suma uno`);
    assert.ok(probs.homeWin > 0 && probs.draw > 0 && probs.awayWin > 0);
  }
});
