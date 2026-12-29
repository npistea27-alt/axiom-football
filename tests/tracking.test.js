import test from "node:test";
import assert from "node:assert/strict";

import {
  SETTLE_STATES,
  calibrationPairs,
  settleBet,
  summarizePerformance
} from "../engine/tracking.js";

const result = (homeGoals, awayGoals, status = "FT") => ({ homeGoals, awayGoals, status });

test("liquida mercados 1X2, goles y ambos marcan", () => {
  assert.equal(settleBet({ market: "1X2", selection: "home" }, result(2, 1)).state, SETTLE_STATES.WON);
  assert.equal(settleBet({ market: "1X2", selection: "home" }, result(1, 1)).state, SETTLE_STATES.LOST);
  assert.equal(settleBet({ market: "1X2", selection: "draw" }, result(1, 1)).state, SETTLE_STATES.WON);
  assert.equal(settleBet({ market: "1X2", selection: "away" }, result(0, 2)).state, SETTLE_STATES.WON);

  assert.equal(settleBet({ market: "OU25", selection: "over" }, result(2, 1)).state, SETTLE_STATES.WON);
  assert.equal(settleBet({ market: "OU25", selection: "under" }, result(2, 1)).state, SETTLE_STATES.LOST);
  assert.equal(settleBet({ market: "OU25", selection: "under" }, result(1, 1)).state, SETTLE_STATES.WON);

  assert.equal(settleBet({ market: "BTTS", selection: "yes" }, result(1, 1)).state, SETTLE_STATES.WON);
  assert.equal(settleBet({ market: "BTTS", selection: "no" }, result(1, 1)).state, SETTLE_STATES.LOST);
});

test("no liquida sin marcador, con mercado desconocido o partido anulado", () => {
  assert.equal(settleBet({ market: "1X2", selection: "home" }, null).state, SETTLE_STATES.UNRESOLVED);
  assert.equal(settleBet({ market: "1X2", selection: "home" }, { homeGoals: 1.5, awayGoals: 0 }).state, SETTLE_STATES.UNRESOLVED);
  assert.equal(settleBet({ market: "CORNERS", selection: "over" }, result(1, 0)).state, SETTLE_STATES.UNRESOLVED);
  assert.equal(settleBet({ market: "1X2", selection: "home" }, result(0, 0, "PST")).state, SETTLE_STATES.VOID);
  assert.equal(settleBet(null, result(1, 0)).state, SETTLE_STATES.UNRESOLVED);
});

test("agrega ROI, acierto y promedio de cuota", () => {
  const summary = summarizePerformance([
    { market: "1X2", state: SETTLE_STATES.WON, odds: 2.0, stake: 10 },
    { market: "1X2", state: SETTLE_STATES.LOST, odds: 3.0, stake: 10 }
  ]);

  assert.equal(summary.bets, 2);
  assert.equal(summary.won, 1);
  assert.equal(summary.lost, 1);
  assert.equal(summary.hitRate, 0.5);
  assert.equal(summary.staked, 20);
  assert.equal(summary.returned, 20);
  assert.equal(summary.profit, 0);
  assert.equal(summary.roi, 0);
  assert.equal(summary.avgOdds, 2.5);
  assert.equal(summary.byMarket["1X2"].bets, 2);
});

test("separa nulos, no resueltos, cuotas faltantes e importes imputados", () => {
  const summary = summarizePerformance([
    { market: "1X2", state: SETTLE_STATES.WON, odds: 1.8, stake: 5 },
    { market: "1X2", state: SETTLE_STATES.VOID, odds: 1.8, stake: 5 },
    { market: "1X2", state: SETTLE_STATES.UNRESOLVED, odds: 1.8, stake: 5 },
    { market: "1X2", state: SETTLE_STATES.LOST, stake: 5 },
    { market: "BTTS", state: SETTLE_STATES.WON, odds: 1.9 }
  ]);

  assert.equal(summary.bets, 2);
  assert.equal(summary.voidCount, 1);
  assert.equal(summary.unresolvedCount, 1);
  assert.equal(summary.missingOdds, 1);
  assert.equal(summary.imputedStakes, 1);
  assert.equal(summary.staked, 6);
  assert.equal(summary.returned, 10.9);
  assert.equal(summary.profit, 4.9);
});

test("sin registros liquidados el ROI es nulo, no cero", () => {
  const summary = summarizePerformance([]);
  assert.equal(summary.bets, 0);
  assert.equal(summary.roi, null);
  assert.equal(summary.hitRate, null);
  assert.equal(summary.avgOdds, null);
});

test("extrae pares de calibracion solo de registros liquidados", () => {
  const pairs = calibrationPairs([
    { state: SETTLE_STATES.WON, modelProb: 0.6 },
    { state: SETTLE_STATES.LOST, modelProb: 0.4 },
    { state: SETTLE_STATES.VOID, modelProb: 0.5 },
    { state: SETTLE_STATES.WON }
  ]);
  assert.deepEqual(pairs, [
    { p: 0.6, y: 1 },
    { p: 0.4, y: 0 }
  ]);
});
