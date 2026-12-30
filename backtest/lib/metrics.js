/**
 * Métricas del backtest. Reutiliza `engine/metrics.js` (solo lectura) para
 * Brier multicategoría, RPS, log-loss y calibración, y añade el bootstrap por
 * bloques temporales que el motor no ofrece.
 */

import {
  brierScore,
  calibrationBins,
  clampProbability,
  expectedCalibrationError,
  logLossForOutcome,
  rankedProbabilityScore
} from "../../engine/metrics.js";
import { SETTLEMENT_STATUS } from "./settlement.js";

export const OBSERVATION_STATUS = Object.freeze({
  SCORED: "SCORED",
  ABSTAINED: "ABSTAINED",
  NOT_SETTLEABLE: "NOT_SETTLEABLE",
  PUSHED: "PUSHED",
  UNKNOWN_MARKET: "UNKNOWN_MARKET"
});

function isThreeWay(market, selections) {
  return selections.length >= 3 && market?.exclusive !== false;
}

/**
 * Puntúa una predicción contra su liquidación real.
 * Devuelve una observación lista para agregar; no modifica nada.
 */
export function scoreObservation({ market, settlement, observed }) {
  const selections = Array.isArray(market?.probabilities) ? market.probabilities : [];
  const base = {
    marketId: market?.id ?? null,
    family: market?.family ?? null,
    line: Number.isFinite(market?.line) ? market.line : null,
    marketType: null,
    n: 0,
    brier: null,
    logLoss: null,
    rps: null,
    pairs: []
  };

  if (!market?.available || selections.length === 0) {
    return { ...base, status: OBSERVATION_STATUS.ABSTAINED, reason: market?.reason ?? "Mercado no disponible." };
  }
  if (!settlement || settlement.status === SETTLEMENT_STATUS.NOT_SETTLEABLE) {
    return { ...base, status: OBSERVATION_STATUS.NOT_SETTLEABLE, reason: settlement?.reason ?? "Sin datos para liquidar." };
  }
  if (settlement.status === SETTLEMENT_STATUS.UNKNOWN_MARKET) {
    return { ...base, status: OBSERVATION_STATUS.UNKNOWN_MARKET, reason: settlement.reason };
  }
  if (settlement.status === SETTLEMENT_STATUS.PUSHED) {
    return { ...base, status: OBSERVATION_STATUS.PUSHED, reason: "Línea exacta: la apuesta se devuelve." };
  }

  const probs = selections.map((selection) => Number(selection.probability));
  if (probs.some((p) => !Number.isFinite(p))) {
    return { ...base, status: OBSERVATION_STATUS.NOT_SETTLEABLE, reason: "Probabilidad no numérica." };
  }
  const outcomes = settlement.selections.map((entry) => entry.won);
  if (outcomes.length !== probs.length || outcomes.some((y) => y !== 0 && y !== 1)) {
    return { ...base, status: OBSERVATION_STATUS.NOT_SETTLEABLE, reason: "Liquidación incompleta para las selecciones publicadas." };
  }

  const threeWay = isThreeWay(market, selections);
  const outcomeIndex = outcomes.indexOf(1);
  const pairs = probs.map((p, index) => ({ p, y: outcomes[index] }));

  let brier;
  let rps = null;
  if (threeWay && outcomeIndex >= 0) {
    brier = brierScore(probs, outcomeIndex);
    rps = rankedProbabilityScore(probs, outcomeIndex);
  } else {
    brier = probs.reduce((acc, p, index) => acc + Math.pow(p - outcomes[index], 2), 0) / probs.length;
  }

  const pActual = outcomeIndex >= 0 ? probs[outcomeIndex] : null;
  const logLoss = pActual === null ? null : logLossForOutcome(pActual);

  return {
    ...base,
    status: OBSERVATION_STATUS.SCORED,
    reason: null,
    marketType: threeWay ? "THREE_WAY" : "BINARY",
    n: 1,
    brier,
    logLoss,
    rps,
    pairs,
    observed
  };
}

function mean(values) {
  const list = values.filter((value) => Number.isFinite(value));
  if (list.length === 0) return null;
  return list.reduce((acc, value) => acc + value, 0) / list.length;
}

function round(value, digits = 6) {
  return Number.isFinite(value) ? Number(value.toFixed(digits)) : null;
}

/** Agrega observaciones puntuadas: medias, ECE y bins de calibración. */
export function aggregateObservations(observations, { binCount = 10 } = {}) {
  const list = Array.isArray(observations) ? observations : [];
  const scored = list.filter((entry) => entry.status === OBSERVATION_STATUS.SCORED);
  const pairs = scored.flatMap((entry) => entry.pairs);
  const bins = pairs.length ? calibrationBins(pairs, binCount) : [];
  const rpsValues = scored.map((entry) => entry.rps).filter((value) => Number.isFinite(value));

  return {
    n: scored.length,
    abstained: list.filter((entry) => entry.status === OBSERVATION_STATUS.ABSTAINED).length,
    notSettleable: list.filter((entry) => entry.status === OBSERVATION_STATUS.NOT_SETTLEABLE).length,
    pushed: list.filter((entry) => entry.status === OBSERVATION_STATUS.PUSHED).length,
    unknownMarket: list.filter((entry) => entry.status === OBSERVATION_STATUS.UNKNOWN_MARKET).length,
    brier: round(mean(scored.map((entry) => entry.brier))),
    logLoss: round(mean(scored.map((entry) => entry.logLoss))),
    rps: rpsValues.length ? round(mean(rpsValues)) : null,
    rpsN: rpsValues.length,
    ece: pairs.length ? round(expectedCalibrationError(bins)) : null,
    calibration: bins.map((bin) => ({
      range: bin.range,
      count: bin.count,
      avgPredicted: round(bin.avgPredicted, 4),
      observedRate: round(bin.observedRate, 4)
    }))
  };
}

/** Generador determinista (mulberry32) para que el bootstrap sea reproducible. */
export function createRandom(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bootstrap por bloques temporales: remuestrea bloques completos para
 * preservar la dependencia dentro de cada bloque.
 *
 * @param {Array<{id: string, value: number}>} blockValues
 */
export function blockBootstrap(blockValues, { iterations = 2000, seed = 1, confidence = 0.95 } = {}) {
  const blocks = (Array.isArray(blockValues) ? blockValues : []).filter((entry) => Number.isFinite(entry.value));
  if (blocks.length < 3) {
    return { blocks: blocks.length, iterations: 0, mean: blocks.length ? round(mean(blocks.map((b) => b.value))) : null, lower: null, upper: null, note: "Muy pocos bloques para bootstrap." };
  }
  const random = createRandom(seed);
  const means = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    let sum = 0;
    for (let k = 0; k < blocks.length; k += 1) {
      const index = Math.floor(random() * blocks.length);
      sum += blocks[index].value;
    }
    means.push(sum / blocks.length);
  }
  means.sort((a, b) => a - b);
  const alpha = (1 - confidence) / 2;
  const lowerIndex = Math.max(0, Math.floor(alpha * means.length) - 1);
  const upperIndex = Math.min(means.length - 1, Math.ceil((1 - alpha) * means.length) - 1);
  return {
    blocks: blocks.length,
    iterations,
    confidence,
    mean: round(mean(blocks.map((b) => b.value))),
    lower: round(means[lowerIndex]),
    upper: round(means[upperIndex])
  };
}

/**
 * Delta pareado a partir de pares explícitos del mismo partido y mercado.
 * No empareja por posición: dos listas con longitudes distintas no pueden
 * compararse por índice sin riesgo de desalinear observaciones.
 */
export function pairedDeltaFromPairs(pairs) {
  const list = (Array.isArray(pairs) ? pairs : []).filter(
    (entry) => Number.isFinite(entry?.brier) && Number.isFinite(entry?.logLoss)
  );
  if (list.length === 0) return { n: 0, brierDelta: null, logLossDelta: null, note: "Sin pares comparables." };
  return {
    n: list.length,
    brierDelta: round(mean(list.map((entry) => entry.brier))),
    logLossDelta: round(mean(list.map((entry) => entry.logLoss)))
  };
}

/** Comparación pareada modelo vs baseline sobre los mismos partidos. */
export function pairedDelta(modelObservations, baselineObservations) {
  const model = Array.isArray(modelObservations) ? modelObservations : [];
  const base = Array.isArray(baselineObservations) ? baselineObservations : [];
  if (model.length !== base.length || model.length === 0) {
    return { n: 0, brierDelta: null, logLossDelta: null, note: "Sin pares comparables." };
  }
  const deltas = model.map((entry, index) => ({
    brier: entry.brier - base[index].brier,
    logLoss: (entry.logLoss ?? 0) - (base[index].logLoss ?? 0)
  }));
  return {
    n: deltas.length,
    brierDelta: round(mean(deltas.map((d) => d.brier))),
    logLossDelta: round(mean(deltas.map((d) => d.logLoss)))
  };
}
