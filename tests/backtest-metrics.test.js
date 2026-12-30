import test from "node:test";
import assert from "node:assert/strict";

import {
  OBSERVATION_STATUS,
  aggregateObservations,
  blockBootstrap,
  createRandom,
  pairedDelta,
  scoreObservation
} from "../backtest/lib/metrics.js";
import { SETTLEMENT_STATUS } from "../backtest/lib/settlement.js";

const threeWay = {
  id: "result_1x2",
  family: "RESULT",
  available: true,
  exclusive: true,
  probabilities: [
    { label: "Local", probability: 0.5 },
    { label: "Empate", probability: 0.3 },
    { label: "Visitante", probability: 0.2 }
  ]
};

const homeWin = {
  status: SETTLEMENT_STATUS.SETTLED,
  selections: [
    { label: "Local", won: 1 },
    { label: "Empate", won: 0 },
    { label: "Visitante", won: 0 }
  ]
};

const ou = {
  id: "result_ou25",
  family: "RESULT",
  available: true,
  line: 2.5,
  probabilities: [
    { label: "Más de 2.5", probability: 0.6 },
    { label: "Menos de 2.5", probability: 0.4 }
  ]
};

test("1X2: Brier multicategoría, log-loss y RPS calculados a mano", () => {
  const observation = scoreObservation({ market: threeWay, settlement: homeWin });
  assert.equal(observation.status, OBSERVATION_STATUS.SCORED);
  assert.equal(observation.marketType, "THREE_WAY");
  // (0.5-1)^2 + 0.3^2 + 0.2^2 = 0.38
  assert.ok(Math.abs(observation.brier - 0.38) < 1e-12);
  // -ln(0.5)
  assert.ok(Math.abs(observation.logLoss - Math.log(2)) < 1e-12);
  // ((0.5-1)^2 + (0.8-1)^2) / 2 = 0.145
  assert.ok(Math.abs(observation.rps - 0.145) < 1e-12);
});

test("mercado binario: Brier = (p - resultado)^2 medio", () => {
  const settlement = {
    status: SETTLEMENT_STATUS.SETTLED,
    selections: [
      { label: "Más de 2.5", won: 1 },
      { label: "Menos de 2.5", won: 0 }
    ]
  };
  const observation = scoreObservation({ market: ou, settlement });
  assert.equal(observation.marketType, "BINARY");
  // ((0.6-1)^2 + (0.4-0)^2) / 2 = 0.16
  assert.ok(Math.abs(observation.brier - 0.16) < 1e-12);
  assert.ok(Math.abs(observation.logLoss - -Math.log(0.6)) < 1e-12);
  assert.equal(observation.rps, null);
});

test("una apuesta devuelta no puntúa y se contabiliza aparte", () => {
  const observation = scoreObservation({
    market: ou,
    settlement: { status: SETTLEMENT_STATUS.PUSHED, selections: [{ label: "Más de 2.5", won: null }] }
  });
  assert.equal(observation.status, OBSERVATION_STATUS.PUSHED);
  assert.equal(observation.brier, null);
});

test("un mercado no disponible se marca como abstención con su motivo", () => {
  const observation = scoreObservation({
    market: { id: "corners_1h", family: "CORNERS", available: false, reason: "Datos insuficientes: mitades.", probabilities: [] },
    settlement: { status: SETTLEMENT_STATUS.NOT_SETTLEABLE, selections: [] }
  });
  assert.equal(observation.status, OBSERVATION_STATUS.ABSTAINED);
  assert.match(observation.reason, /mitades/);
});

test("liquidación incompleta no se puntúa", () => {
  const observation = scoreObservation({
    market: threeWay,
    settlement: { status: SETTLEMENT_STATUS.SETTLED, selections: [{ label: "Local", won: 1 }] }
  });
  assert.equal(observation.status, OBSERVATION_STATUS.NOT_SETTLEABLE);
});

test("agregado: medias, recuentos y calibración", () => {
  const first = scoreObservation({ market: threeWay, settlement: homeWin });
  const second = scoreObservation({
    market: threeWay,
    settlement: {
      status: SETTLEMENT_STATUS.SETTLED,
      selections: [
        { label: "Local", won: 0 },
        { label: "Empate", won: 0 },
        { label: "Visitante", won: 1 }
      ]
    }
  });
  const aggregate = aggregateObservations([first, second]);
  assert.equal(aggregate.n, 2);
  assert.ok(Math.abs(aggregate.brier - (first.brier + second.brier) / 2) < 1e-6);
  assert.equal(aggregate.pushed, 0);
  assert.ok(aggregate.calibration.length === 10);
  const totalPairs = aggregate.calibration.reduce((acc, bin) => acc + bin.count, 0);
  assert.equal(totalPairs, 6);
});

test("el bootstrap por bloques es determinista con la misma semilla", () => {
  const series = [
    { id: "b0", value: 0.5 },
    { id: "b1", value: 0.6 },
    { id: "b2", value: 0.55 },
    { id: "b3", value: 0.52 }
  ];
  const a = blockBootstrap(series, { iterations: 200, seed: 11 });
  const b = blockBootstrap(series, { iterations: 200, seed: 11 });
  assert.deepEqual(a, b);
  assert.ok(a.lower <= a.mean && a.mean <= a.upper);
  const c = blockBootstrap(series, { iterations: 200, seed: 12 });
  assert.notDeepEqual(a, c);
});

test("con menos de tres bloques no se inventa un intervalo", () => {
  const result = blockBootstrap([{ id: "b0", value: 0.4 }], { iterations: 100, seed: 1 });
  assert.equal(result.iterations, 0);
  assert.equal(result.lower, null);
  assert.match(result.note, /pocos bloques/i);
});

test("comparación pareada solo con los mismos partidos", () => {
  const model = [{ brier: 0.4, logLoss: 0.7 }, { brier: 0.6, logLoss: 0.9 }];
  const baseline = [{ brier: 0.5, logLoss: 0.8 }, { brier: 0.5, logLoss: 0.8 }];
  const delta = pairedDelta(model, baseline);
  assert.equal(delta.n, 2);
  assert.ok(Math.abs(delta.brierDelta - 0.0) < 1e-12);
  assert.equal(pairedDelta(model, [baseline[0]]).n, 0);
});

test("el generador seudoaleatorio repite la secuencia", () => {
  const a = createRandom(5);
  const b = createRandom(5);
  for (let index = 0; index < 5; index += 1) assert.equal(a(), b());
});
