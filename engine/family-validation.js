/**
 * AXIOM FOOTBALL — Validación walk-forward por familia de mercado.
 *
 * Cada familia se evalúa con sus propios datos y su propio modelo. El estado
 * nunca pasa a "VALIDADO" automáticamente: como máximo llega a
 * "PENDIENTE_REVISION" y siempre exige muestra suficiente.
 */

import { calibrationBins, expectedCalibrationError } from "./metrics.js";
import { splitByProvenance } from "./market-catalog.js";
import {
  MIN_MARKET_SAMPLE,
  fitCountDistribution,
  negativeBinomialDistribution,
  overUnder,
  poissonDistribution,
  resolveCardSettlement,
  settleCards,
  teamStatRates
} from "./market-models.js";

export const FAMILY_FIELDS = Object.freeze({
  CORNERS: { field: "corners", line: 9.5, label: "Corners totales" },
  CARDS: { field: "yellowCards", line: 3.5, label: "Amarillas totales" },
  SHOTS: { field: "shotsTotal", line: 22.5, label: "Tiros totales" },
  SHOTS_ON_TARGET: { field: "shotsOnTarget", line: 9.5, label: "Tiros a puerta" }
});

export const FAMILY_VALIDATION_THRESHOLDS = Object.freeze({
  minEvaluated: 150,
  maxBrier: 0.24,
  maxEce: 0.08
});

function predictOver(priorRecords, { field, homeTeamId, awayTeamId, referenceDate, line, extract = null }) {
  const valueOf = extract || ((stats, side) => stats?.[side]?.[field]);
  const homeValues = [];
  const awayValues = [];
  for (const record of priorRecords) {
    const h = valueOf(record?.stats, "home");
    const a = valueOf(record?.stats, "away");
    if (Number.isFinite(h)) homeValues.push(h);
    if (Number.isFinite(a)) awayValues.push(a);
  }
  const average = (values) => (values.length ? values.reduce((acc, value) => acc + value, 0) / values.length : null);
  const priorHome = average(homeValues);
  const priorAway = average(awayValues);

  const homeRates = teamStatRates(priorRecords, { teamId: homeTeamId, field, beforeDate: referenceDate, prior: priorHome, extract });
  const awayRates = teamStatRates(priorRecords, { teamId: awayTeamId, field, beforeDate: referenceDate, prior: priorAway, extract });
  if (!Number.isFinite(homeRates.forMean) || !Number.isFinite(awayRates.forMean)) return null;

  const lambdaHome = (homeRates.forMean + (awayRates.againstMean ?? homeRates.forMean)) / 2;
  const lambdaAway = (awayRates.forMean + (homeRates.againstMean ?? awayRates.forMean)) / 2;
  const mean = lambdaHome + lambdaAway;
  if (!Number.isFinite(mean) || mean <= 0) return null;

  const values = [];
  for (const record of priorRecords) {
    const h = valueOf(record?.stats, "home");
    const a = valueOf(record?.stats, "away");
    if (Number.isFinite(h) && Number.isFinite(a)) values.push(h + a);
  }
  if (values.length < MIN_MARKET_SAMPLE) return null;

  const fit = fitCountDistribution(values);
  const pmf = fit.type === "NEGATIVE_BINOMIAL"
    ? negativeBinomialDistribution(mean, fit.dispersion)
    : poissonDistribution(mean);
  const probabilities = overUnder(pmf, line);
  return probabilities ? probabilities.over : null;
}

/**
 * Valida una familia sobre un dataset con estadísticas.
 * Devuelve métricas fuera de muestra y un estado honesto.
 */
export function validateFamily({
  dataset = [],
  family = "CORNERS",
  line = null,
  minPrior = MIN_MARKET_SAMPLE,
  thresholds = FAMILY_VALIDATION_THRESHOLDS,
  cardSettlement = null,
  includeSynthetic = false
} = {}) {
  const config = FAMILY_FIELDS[family];
  if (!config) {
    return { family, status: "NO_VALIDADO", evaluated: 0, reasons: [`Familia desconocida: ${family}.`] };
  }
  const targetLine = Number.isFinite(line) ? line : config.line;

  const profile = family === "CARDS" && cardSettlement ? resolveCardSettlement(cardSettlement) : null;
  const extract = profile ? (stats, side) => settleCards(stats?.[side], profile) : null;
  const valueOf = extract || ((stats, side) => stats?.[side]?.[config.field]);

  const scoped = includeSynthetic ? (Array.isArray(dataset) ? dataset : []) : splitByProvenance(dataset).real;

  const matches = scoped
    .filter((record) => {
      const h = valueOf(record?.stats, "home");
      const a = valueOf(record?.stats, "away");
      return Number.isFinite(h) && Number.isFinite(a) && Number.isFinite(new Date(record.date).getTime());
    })
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  let evaluated = 0;
  let brierSum = 0;
  let logLossSum = 0;
  const pairs = [];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const prior = matches.slice(0, index);
    if (prior.length < minPrior) continue;

    const probability = predictOver(prior, {
      field: config.field,
      homeTeamId: match.homeTeamId,
      awayTeamId: match.awayTeamId,
      referenceDate: match.date,
      line: targetLine,
      extract
    });
    if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) continue;

    const total = valueOf(match.stats, "home") + valueOf(match.stats, "away");
    if (total === targetLine) continue;

    const outcome = total > targetLine ? 1 : 0;
    evaluated += 1;
    brierSum += (probability - outcome) ** 2;
    logLossSum += outcome === 1 ? -Math.log(probability) : -Math.log(1 - probability);
    pairs.push({ fixtureId: match.fixtureId ?? null, date: match.date, p: probability, y: outcome });
  }

  if (evaluated === 0) {
    return {
      family,
      line: targetLine,
      settlement: profile ? { id: profile.id, label: profile.label } : null,
      status: "NO_VALIDADO",
      evaluated: 0,
      reasons: [`Sin predicciones fuera de muestra: se requieren al menos ${minPrior} partidos previos con el dato.`]
    };
  }

  const brier = brierSum / evaluated;
  const logLoss = logLossSum / evaluated;
  const bins = calibrationBins(pairs, 10);
  const ece = expectedCalibrationError(bins);

  const reasons = [];
  if (evaluated < thresholds.minEvaluated) {
    reasons.push(`Predicciones insuficientes: ${evaluated} / ${thresholds.minEvaluated}.`);
  }
  if (brier > thresholds.maxBrier) reasons.push(`Brier ${brier.toFixed(4)} supera ${thresholds.maxBrier}.`);
  if (ece > thresholds.maxEce) reasons.push(`ECE ${ece.toFixed(4)} supera ${thresholds.maxEce}.`);

  const status = reasons.length === 0 ? "PENDIENTE_REVISION" : "NO_VALIDADO";

  return {
    family,
    line: targetLine,
    settlement: profile ? { id: profile.id, label: profile.label } : null,
    status,
    evaluated,
    predictions: pairs,
    brier,
    logLoss,
    ece,
    bins,
    reasons: reasons.length ? reasons : ["Cumple los mínimos; requiere revisión humana antes de cualquier uso."]
  };
}
