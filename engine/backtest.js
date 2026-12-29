/**
 * AXIOM FOOTBALL — Infraestructura de Backtesting Walk-Forward (Fase 3).
 *
 * Evalúa Dixon-Coles vs Poisson independiente (rho = 0) de forma estrictamente
 * cronológica, sin filtración de información futura.
 */

import { predictMatchDixonColes } from "./dixon-coles.js";

const EPS = 1e-12;

function clampProb(p) {
  return Math.max(EPS, Math.min(1 - EPS, p));
}

function getSampleBucket(minCount) {
  if (minCount >= 20) return "20+";
  if (minCount >= 12) return "12-19";
  return "8-11";
}

function createMetricAccumulator() {
  return {
    evaluated: 0,
    brier1X2Sum: 0,
    logLoss1X2Sum: 0,
    brierOU25Sum: 0,
    logLossOU25Sum: 0,
    brierBttsSum: 0,
    logLossBttsSum: 0,
    calibrationBins1X2: Array.from({ length: 5 }, (_, idx) => ({
      range: `${(idx * 0.2).toFixed(1)}-${((idx + 1) * 0.2).toFixed(1)}`,
      count: 0,
      predSum: 0,
      actualSum: 0
    }))
  };
}

function updateAccumulator(acc, probs, homeGoals, awayGoals) {
  const actual1X2 = homeGoals > awayGoals ? [1, 0, 0] : homeGoals === awayGoals ? [0, 1, 0] : [0, 0, 1];
  const pred1X2 = [probs.homeWin, probs.draw, probs.awayWin];

  const brier1X2 =
    Math.pow(pred1X2[0] - actual1X2[0], 2) +
    Math.pow(pred1X2[1] - actual1X2[1], 2) +
    Math.pow(pred1X2[2] - actual1X2[2], 2);
  const actualIdx = actual1X2.indexOf(1);
  const logLoss1X2 = -Math.log(clampProb(pred1X2[actualIdx]));

  const isOver25 = homeGoals + awayGoals >= 3 ? 1 : 0;
  const brierOU25 = Math.pow(probs.over25 - isOver25, 2);
  const logLossOU25 = -(
    isOver25 * Math.log(clampProb(probs.over25)) +
    (1 - isOver25) * Math.log(clampProb(probs.under25))
  );

  const isBtts = homeGoals >= 1 && awayGoals >= 1 ? 1 : 0;
  const brierBtts = Math.pow(probs.bttsYes - isBtts, 2);
  const logLossBtts = -(
    isBtts * Math.log(clampProb(probs.bttsYes)) +
    (1 - isBtts) * Math.log(clampProb(probs.bttsNo))
  );

  acc.evaluated += 1;
  acc.brier1X2Sum += brier1X2;
  acc.logLoss1X2Sum += logLoss1X2;
  acc.brierOU25Sum += brierOU25;
  acc.logLossOU25Sum += logLossOU25;
  acc.brierBttsSum += brierBtts;
  acc.logLossBttsSum += logLossBtts;

  for (let k = 0; k < 3; k += 1) {
    const p = pred1X2[k];
    const binIdx = Math.min(4, Math.floor(p * 5));
    acc.calibrationBins1X2[binIdx].count += 1;
    acc.calibrationBins1X2[binIdx].predSum += p;
    acc.calibrationBins1X2[binIdx].actualSum += actual1X2[k];
  }
}

function finalizeAccumulator(acc) {
  if (acc.evaluated === 0) {
    return { evaluated: 0, brier1X2: null, logLoss1X2: null, brierOU25: null, logLossOU25: null, brierBtts: null, logLossBtts: null, calibration1X2: [] };
  }
  return {
    evaluated: acc.evaluated,
    brier1X2: Number((acc.brier1X2Sum / acc.evaluated).toFixed(5)),
    logLoss1X2: Number((acc.logLoss1X2Sum / acc.evaluated).toFixed(5)),
    brierOU25: Number((acc.brierOU25Sum / acc.evaluated).toFixed(5)),
    logLossOU25: Number((acc.logLossOU25Sum / acc.evaluated).toFixed(5)),
    brierBtts: Number((acc.brierBttsSum / acc.evaluated).toFixed(5)),
    logLossBtts: Number((acc.logLossBttsSum / acc.evaluated).toFixed(5)),
    calibration1X2: acc.calibrationBins1X2.map((b) => ({
      range: b.range,
      count: b.count,
      avgPredicted: b.count > 0 ? Number((b.predSum / b.count).toFixed(4)) : null,
      observedRate: b.count > 0 ? Number((b.actualSum / b.count).toFixed(4)) : null
    }))
  };
}

/**
 * Ejecuta un backtest cronológico walk-forward sobre un arreglo de partidos.
 */
export function runWalkForwardBacktest(matches, options = {}) {
  const {
    rho = -0.08,
    homeAdvantage = 1.12,
    leagueAvgGoalsPerTeam = 1.35
  } = options;

  const list = Array.isArray(matches) ? matches : [];
  const dataBreakdown = { real: 0, synthetic: 0, incomplete: 0 };
  const validChronological = [];

  for (const m of list) {
    const ms = m?.date ? new Date(m.date).getTime() : NaN;
    const valid =
      m &&
      Number.isFinite(ms) &&
      m.homeTeamId != null &&
      m.awayTeamId != null &&
      Number.isFinite(m.homeGoals) &&
      m.homeGoals >= 0 &&
      Number.isFinite(m.awayGoals) &&
      m.awayGoals >= 0;

    if (!valid) {
      dataBreakdown.incomplete += 1;
      continue;
    }

    if (m.dataSource === "REAL") dataBreakdown.real += 1;
    else dataBreakdown.synthetic += 1;

    validChronological.push({ ...m, _ms: ms });
  }

  validChronological.sort((a, b) => a._ms - b._ms);

  const teamHistory = new Map();
  const dcGlobal = createMetricAccumulator();
  const poissonGlobal = createMetricAccumulator();
  const byLeague = new Map();
  const bySampleBucket = new Map();
  let skippedInsufficientSample = 0;

  for (const match of validChronological) {
    const homeHist = teamHistory.get(match.homeTeamId) || [];
    const awayHist = teamHistory.get(match.awayTeamId) || [];

    const dcPred = predictMatchDixonColes({
      homeMatches: homeHist,
      awayMatches: awayHist,
      leagueAvgGoalsPerTeam,
      homeAdvantage,
      rho,
      referenceDate: match.date
    });

    const poissonPred = predictMatchDixonColes({
      homeMatches: homeHist,
      awayMatches: awayHist,
      leagueAvgGoalsPerTeam,
      homeAdvantage,
      rho: 0,
      referenceDate: match.date
    });

    if (dcPred.status === "OK" && poissonPred.status === "OK") {
      updateAccumulator(dcGlobal, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(poissonGlobal, poissonPred.probabilities, match.homeGoals, match.awayGoals);

      const leagueKey = String(match.leagueId ?? "unknown");
      if (!byLeague.has(leagueKey)) {
        byLeague.set(leagueKey, { dixonColes: createMetricAccumulator(), poisson: createMetricAccumulator() });
      }
      updateAccumulator(byLeague.get(leagueKey).dixonColes, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(byLeague.get(leagueKey).poisson, poissonPred.probabilities, match.homeGoals, match.awayGoals);

      const minSample = Math.min(dcPred.sampleSize.home, dcPred.sampleSize.away);
      const bucket = getSampleBucket(minSample);
      if (!bySampleBucket.has(bucket)) {
        bySampleBucket.set(bucket, { dixonColes: createMetricAccumulator(), poisson: createMetricAccumulator() });
      }
      updateAccumulator(bySampleBucket.get(bucket).dixonColes, dcPred.probabilities, match.homeGoals, match.awayGoals);
      updateAccumulator(bySampleBucket.get(bucket).poisson, poissonPred.probabilities, match.homeGoals, match.awayGoals);
    } else {
      skippedInsufficientSample += 1;
    }

    // Actualizar histórico DESPUÉS de predecir (cero filtración futura)
    if (!teamHistory.has(match.homeTeamId)) teamHistory.set(match.homeTeamId, []);
    if (!teamHistory.has(match.awayTeamId)) teamHistory.set(match.awayTeamId, []);

    teamHistory.get(match.homeTeamId).push({
      date: match.date,
      goalsFor: match.homeGoals,
      goalsAgainst: match.awayGoals
    });
    teamHistory.get(match.awayTeamId).push({
      date: match.date,
      goalsFor: match.awayGoals,
      goalsAgainst: match.homeGoals
    });
  }

  return {
    dataBreakdown,
    skippedInsufficientSample,
    dixonColes: finalizeAccumulator(dcGlobal),
    poissonBaseline: finalizeAccumulator(poissonGlobal),
    byLeague: Object.fromEntries(
      [...byLeague.entries()].map(([k, v]) => [
        k,
        { dixonColes: finalizeAccumulator(v.dixonColes), poissonBaseline: finalizeAccumulator(v.poisson) }
      ])
    ),
    bySampleBucket: Object.fromEntries(
      [...bySampleBucket.entries()].map(([k, v]) => [
        k,
        { dixonColes: finalizeAccumulator(v.dixonColes), poissonBaseline: finalizeAccumulator(v.poisson) }
      ])
    )
  };
}

/**
 * Evalúa sensibilidad de rho y homeAdvantage sobre el mismo conjunto de partidos.
 */
export function runSensitivityAnalysis(matches, rhoValues = [-0.12, -0.08, -0.04, 0], homeAdvantages = [1.05, 1.12, 1.2]) {
  const results = [];
  for (const rho of rhoValues) {
    for (const homeAdvantage of homeAdvantages) {
      const res = runWalkForwardBacktest(matches, { rho, homeAdvantage });
      results.push({
        rho,
        homeAdvantage,
        evaluated: res.dixonColes.evaluated,
        brier1X2: res.dixonColes.brier1X2,
        logLoss1X2: res.dixonColes.logLoss1X2
      });
    }
  }
  return results;
}
