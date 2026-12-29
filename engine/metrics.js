/**
 * AXIOM FOOTBALL — Métricas probabilísticas.
 *
 * Funciones puras para evaluar predicciones 1X2 fuera de muestra. Ninguna de
 * estas métricas convierte un modelo en "validado": solo describen su
 * comportamiento sobre un conjunto concreto de resultados observados.
 */

const EPS = 1e-12;

export function clampProbability(value) {
  if (!Number.isFinite(value)) return EPS;
  return Math.max(EPS, Math.min(1 - EPS, value));
}

function normalizeDistribution(probabilities) {
  const values = (Array.isArray(probabilities) ? probabilities : []).map((p) =>
    Number.isFinite(p) && p > 0 ? p : 0
  );
  if (values.length < 2) throw new Error("Se esperaban al menos dos probabilidades.");
  const sum = values.reduce((acc, p) => acc + p, 0);
  if (!(sum > 0)) throw new Error("La distribución de probabilidades no suma más que cero.");
  return values.map((p) => p / sum);
}

function toOutcomeVector(outcomeIndex, categories) {
  if (!Number.isInteger(outcomeIndex) || outcomeIndex < 0 || outcomeIndex >= categories) {
    throw new Error(`Resultado inválido: ${outcomeIndex}`);
  }
  return Array.from({ length: categories }, (_, index) => (index === outcomeIndex ? 1 : 0));
}

/** Brier multicategoría: suma de errores cuadráticos por resultado. */
export function brierScore(probabilities, outcomeIndex) {
  const probs = normalizeDistribution(probabilities);
  const observed = toOutcomeVector(outcomeIndex, probs.length);
  return probs.reduce((acc, p, index) => acc + Math.pow(p - observed[index], 2), 0);
}

/** Ranked Probability Score para categorías ordenadas (1 < X < 2). */
export function rankedProbabilityScore(probabilities, outcomeIndex) {
  const probs = normalizeDistribution(probabilities);
  const observed = toOutcomeVector(outcomeIndex, probs.length);
  let cumulativePred = 0;
  let cumulativeObs = 0;
  let sum = 0;
  for (let k = 0; k < probs.length - 1; k += 1) {
    cumulativePred += probs[k];
    cumulativeObs += observed[k];
    sum += Math.pow(cumulativePred - cumulativeObs, 2);
  }
  return sum / (probs.length - 1);
}

export function logLossForOutcome(probability) {
  return -Math.log(clampProbability(probability));
}

/** Agrupa pares (probabilidad, resultado binario) en bins de calibración. */
export function calibrationBins(pairs, binCount = 10) {
  const n = Number.isInteger(binCount) && binCount > 0 ? binCount : 10;
  const bins = Array.from({ length: n }, (_, index) => ({
    index,
    lower: index / n,
    upper: (index + 1) / n,
    count: 0,
    predictedSum: 0,
    observedSum: 0
  }));

  for (const pair of Array.isArray(pairs) ? pairs : []) {
    if (!pair || !Number.isFinite(pair.p) || !Number.isFinite(pair.y)) continue;
    const p = Math.max(0, Math.min(1, pair.p));
    const index = Math.min(n - 1, Math.floor(p * n));
    bins[index].count += 1;
    bins[index].predictedSum += p;
    bins[index].observedSum += pair.y;
  }

  return bins.map((bin) => ({
    index: bin.index,
    range: `${bin.lower.toFixed(2)}-${bin.upper.toFixed(2)}`,
    count: bin.count,
    avgPredicted: bin.count > 0 ? bin.predictedSum / bin.count : null,
    observedRate: bin.count > 0 ? bin.observedSum / bin.count : null,
    calibrationGap:
      bin.count > 0 ? Math.abs(bin.predictedSum / bin.count - bin.observedSum / bin.count) : null
  }));
}

/** Expected Calibration Error ponderado por número de observaciones. */
export function expectedCalibrationError(bins) {
  const list = Array.isArray(bins) ? bins.filter((b) => b.count > 0) : [];
  const total = list.reduce((acc, b) => acc + b.count, 0);
  if (total === 0) return null;
  const weighted = list.reduce((acc, b) => acc + b.count * (b.calibrationGap ?? 0), 0);
  return weighted / total;
}

/**
 * Descomposición de Murphy para un evento binario:
 * Brier = fiabilidad - resolución + incertidumbre.
 *
 * Agrupa por valor exacto de probabilidad, de modo que la identidad se cumple
 * sin residuo; el agrupado en bins se reserva para ECE y curvas de calibración.
 */
export function brierDecomposition(pairs) {
  const valid = (Array.isArray(pairs) ? pairs : []).filter(
    (pair) => pair && Number.isFinite(pair.p) && Number.isFinite(pair.y)
  );
  if (valid.length === 0) {
    return { brier: null, reliability: null, resolution: null, uncertainty: null, baseRate: null, count: 0 };
  }

  const baseRate = valid.reduce((acc, pair) => acc + pair.y, 0) / valid.length;
  const groups = new Map();
  for (const pair of valid) {
    const key = pair.p;
    if (!groups.has(key)) groups.set(key, { count: 0, observedSum: 0 });
    const group = groups.get(key);
    group.count += 1;
    group.observedSum += pair.y;
  }

  let reliability = 0;
  let resolution = 0;
  for (const [probability, group] of groups) {
    const weight = group.count / valid.length;
    const observedRate = group.observedSum / group.count;
    reliability += weight * Math.pow(probability - observedRate, 2);
    resolution += weight * Math.pow(observedRate - baseRate, 2);
  }

  const brier = valid.reduce((acc, pair) => acc + Math.pow(pair.p - pair.y, 2), 0) / valid.length;
  const uncertainty = baseRate * (1 - baseRate);

  return {
    brier,
    reliability,
    resolution,
    uncertainty,
    baseRate,
    count: valid.length,
    identityGap: brier - (reliability - resolution + uncertainty)
  };
}

/**
 * Resumen de un conjunto de predicciones 1X2.
 * `samples`: [{ probabilities: [pH, pD, pA], outcome: 0|1|2 }]
 */
export function summarizeProbabilisticMetrics(samples, { binCount = 10 } = {}) {
  const list = Array.isArray(samples) ? samples : [];
  if (list.length === 0) {
    return { count: 0, brier: null, rps: null, logLoss: null, ece: null, bins: [], brierDecomposition: null };
  }

  let brierSum = 0;
  let rpsSum = 0;
  let logLossSum = 0;
  const pairs = [];

  for (const sample of list) {
    const probs = normalizeDistribution(sample?.probabilities);
    const outcome = sample?.outcome;
    brierSum += brierScore(probs, outcome);
    rpsSum += rankedProbabilityScore(probs, outcome);
    logLossSum += logLossForOutcome(probs[outcome]);
    for (let k = 0; k < probs.length; k += 1) {
      pairs.push({ p: probs[k], y: k === outcome ? 1 : 0 });
    }
  }

  const bins = calibrationBins(pairs, binCount);

  return {
    count: list.length,
    brier: brierSum / list.length,
    rps: rpsSum / list.length,
    logLoss: logLossSum / list.length,
    ece: expectedCalibrationError(bins),
    bins,
    brierDecomposition: brierDecomposition(pairs)
  };
}

/** Etiqueta honesta: un modelo solo es válido con datos reales y muestra suficiente. */
export function describeValidationState({ evaluated = 0, dataOrigin = "UNKNOWN" } = {}) {
  const enough = Number(evaluated) >= 150;
  const real = dataOrigin === "REAL";
  if (!real) return { state: "NO_VALIDADO", reason: "Los datos evaluados no son reales." };
  if (!enough) return { state: "NO_VALIDADO", reason: `Muestra insuficiente: ${evaluated}/150 predicciones.` };
  return { state: "PENDIENTE_REVISIÓN", reason: "Cumple el mínimo de muestra; requiere revisión humana." };
}
