/**
 * Runner walk-forward del motor de producción.
 *
 * Diseño (protocolo §3): bloques temporales fijos y reproducibles. Para cada
 * bloque, el motor solo recibe partidos anteriores al inicio del bloque; sus
 * resultados nunca vuelven como entrada. El motor no se entrena: sus reglas y
 * constantes están congeladas y se registran por huella en el manifiesto.
 */

import { buildMatchReport } from "../../engine/match-report.js";
import {
  dayOf,
  dayStartMs,
  dedupeByFixtureId,
  findDuplicates,
  historyBeforeDay,
  kickoffPrecision,
  partitionByProvenance,
  sortChronologically
} from "./dataset.js";
import { settleMarket } from "./settlement.js";
import {
  OBSERVATION_STATUS,
  aggregateObservations,
  blockBootstrap,
  pairedDeltaFromPairs,
  scoreObservation
} from "./metrics.js";
import { UNIFORM_BASELINE, createBaselineTracker, uniformProbabilities } from "./baselines.js";

const DAY_MS = 86400000;

/**
 * Bloques temporales de duración fija sobre el periodo de evaluación.
 * Límites [inicio, fin) en días UTC.
 */
export function buildBlocks({ from, to, blockDays }) {
  const startMs = dayStartMs(from);
  const endMs = dayStartMs(to);
  const size = Number(blockDays);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) throw new Error("Periodo de evaluación inválido.");
  if (!Number.isFinite(size) || size <= 0) throw new Error("La duración del bloque debe ser positiva.");
  if (endMs <= startMs) throw new Error("El fin del periodo debe ser posterior al inicio.");

  const blocks = [];
  let cursor = startMs;
  let index = 0;
  while (cursor < endMs) {
    const next = Math.min(cursor + size * DAY_MS, endMs);
    blocks.push({
      index,
      from: new Date(cursor).toISOString().slice(0, 10),
      to: new Date(next - DAY_MS).toISOString().slice(0, 10),
      fromMs: cursor,
      toMs: next
    });
    cursor = next;
    index += 1;
  }
  return blocks;
}

/** Normaliza y valida el conjunto: deduplica, separa procedencia y ordena. */
export function prepareDataset(records) {
  const duplicates = findDuplicates(records);
  const { records: unique, conflicts } = dedupeByFixtureId(records);
  const provenance = partitionByProvenance(unique);
  const valid = [];
  const invalid = [];
  for (const record of provenance.real) {
    const day = dayOf(record);
    const validScore = Number.isFinite(record?.homeGoals) && Number.isFinite(record?.awayGoals);
    if (!day || !validScore) {
      invalid.push({ fixtureId: record?.fixtureId ?? null, reason: !day ? "fecha inválida" : "sin marcador final" });
      continue;
    }
    valid.push(record);
  }
  return {
    records: sortChronologically(valid),
    duplicates: { count: duplicates.count, ids: duplicates.ids.slice(0, 50) },
    duplicateConflicts: conflicts.length,
    duplicateConflictsDifferentScore: conflicts.filter((conflict) => !conflict.sameScore).length,
    provenance: {
      total: provenance.total,
      real: provenance.real.length,
      synthetic: provenance.synthetic.length,
      unlabelled: provenance.unlabelled.length
    },
    invalid
  };
}

function flattenMarkets(report) {
  const markets = [];
  for (const family of report?.families ?? []) {
    for (const market of family.markets ?? []) {
      markets.push({ ...market, family: market.family ?? family.id });
    }
  }
  return markets;
}

function compactProbabilities(market) {
  return (market.probabilities ?? []).map((selection) => ({
    label: selection.label,
    p: Number(Number(selection.probability).toFixed(6))
  }));
}

/**
 * Ejecuta el backtest.
 *
 * @param {{
 *   records: object[],
 *   config: object,
 *   onBlock?: (info: object) => void
 * }} args
 */
export function runWalkForward({ records, config, onBlock = null }) {
  const prepared = prepareDataset(records);
  const blocks = buildBlocks(config.evaluation);
  const evaluationStartMs = blocks.length ? blocks[0].fromMs : 0;

  const tracker = createBaselineTracker({
    cardProfile: config.cardSettlement ?? "STANDARD",
    minObservations: config.baselines?.minObservations ?? 20
  });

  const all = prepared.records;
  const cohorts = new Map(); // marketId -> { model: [], baseline: [], uniform: [] }
  const byLeague = new Map();
  const byBlock = new Map();
  const blockSeries = new Map(); // marketId -> [{id, value}] (Brier del modelo)
  const pairedSeriesByMarket = new Map(); // marketId -> [{id, value}] (Brier modelo − baseline)
  const coverage = new Map();
  const controls = { blocks: [], summary: { leakedFixtures: 0, sameDayRecords: 0, blocksWithFutureHistory: 0 } };
  let scoredMatches = 0;
  let evaluatedMatches = 0;
  let abstainedMatches = 0;

  const cohort = (marketId) => {
    if (!cohorts.has(marketId)) {
      cohorts.set(marketId, { all: [], model: [], baseline: [], uniform: [], pairs: [], meta: null });
    }
    return cohorts.get(marketId);
  };

  const coverageEntry = (marketId, family) => {
    if (!coverage.has(marketId)) {
      coverage.set(marketId, {
        marketId,
        family,
        attempted: 0,
        available: 0,
        scored: 0,
        pushed: 0,
        notSettleable: 0,
        abstained: 0,
        baselineScored: 0,
        baselineSkipped: 0,
        reasons: {}
      });
    }
    return coverage.get(marketId);
  };

  const bumpReason = (entry, reason) => {
    const key = String(reason ?? "sin motivo").slice(0, 120);
    entry.reasons[key] = (entry.reasons[key] ?? 0) + 1;
  };

  // Descubrimiento de mercados: se evalúan algunos partidos previos a la
  // evaluación solo para conocer id, línea y etiquetas de cada mercado. No se
  // puntúan ni se usan sus probabilidades.
  const preEvaluation = all.filter((record) => dayStartMs(dayOf(record)) < evaluationStartMs);
  const discovery = new Map();
  for (const record of [...preEvaluation].reverse()) {
    const list = discovery.get(record.leagueId) ?? [];
    if (list.length >= 3) continue;
    list.push(record);
    discovery.set(record.leagueId, list);
  }
  for (const [, sample] of discovery) {
    for (const match of sample) {
      const report = buildMatchReport({
        dataset: historyBeforeDay(all, dayOf(match)),
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        kickoff: match.date,
        leagueId: match.leagueId,
        season: null,
        cardSettlement: config.cardSettlement ?? "STANDARD",
        formSize: config.formSize ?? 5
      });
      tracker.registerMarkets(flattenMarkets(report));
    }
  }

  // El baseline se alimenta solo con partidos anteriores al bloque actual.
  for (const record of preEvaluation) tracker.observe(record);

  const predictions = [];

  for (const block of blocks) {
    const blockMatches = all.filter((record) => {
      const day = dayOf(record);
      const ms = dayStartMs(day);
      return ms >= block.fromMs && ms < block.toMs;
    });

    const history = historyBeforeDay(all, block.from);
    // Controles ejecutables de fuga temporal: se calculan sobre los datos
    // reales de cada bloque, no se afirman sin comprobarlos.
    const blockIds = new Set(blockMatches.map((match) => String(match.fixtureId)));
    const blockDays = new Set(blockMatches.map((match) => dayOf(match)));
    const leakedFixtures = history.filter((record) => blockIds.has(String(record.fixtureId))).length;
    const sameDayRecords = history.filter((record) => blockDays.has(dayOf(record))).length;
    const historyMaxDay = history.reduce((max, record) => {
      const day = dayOf(record);
      return day && (!max || day > max) ? day : max;
    }, null);
    controls.blocks.push({
      block: block.index,
      from: block.from,
      to: block.to,
      historyRecords: history.length,
      historyMaxDay,
      historyBeforeBlockStart: historyMaxDay === null || historyMaxDay < block.from,
      evaluatedFixturesInHistory: leakedFixtures,
      sameDayRecordsInHistory: sameDayRecords,
      evaluatedMatches: blockMatches.length
    });
    controls.summary.leakedFixtures += leakedFixtures;
    controls.summary.sameDayRecords += sameDayRecords;
    if (historyMaxDay !== null && historyMaxDay >= block.from) controls.summary.blocksWithFutureHistory += 1;

    const blockObservations = [];
    const blockLog = [];
    let blockScored = 0;

    for (const match of blockMatches) {
      evaluatedMatches += 1;
      const report = buildMatchReport({
        dataset: history,
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        kickoff: match.date,
        leagueId: match.leagueId,
        season: config.scope?.season === "match" ? match.season : null,
        cardSettlement: config.cardSettlement ?? "STANDARD",
        formSize: config.formSize ?? 5
      });

      const markets = flattenMarkets(report);
      tracker.registerMarkets(markets);

      const row = {
        fixtureId: match.fixtureId,
        leagueId: match.leagueId,
        season: match.season,
        day: dayOf(match),
        kickoffPrecision: kickoffPrecision(match),
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        homeGoals: match.homeGoals,
        awayGoals: match.awayGoals,
        engineStatus: report.status,
        blocked: report.blocked,
        markets: []
      };

      let matchScored = 0;
      for (const market of markets) {
        let baselineRow = null;
        const entry = coverageEntry(market.id, market.family);
        entry.attempted += 1;

        // Un mercado no disponible no tiene línea ni selecciones: no se liquida.
        const settlement = market.available
          ? settleMarket(market, match, { cardProfile: config.cardSettlement ?? "STANDARD" })
          : null;
        const observation = scoreObservation({ market, settlement, observed: match });

        const store = cohort(market.id);
        store.all.push(observation);
        const blockEntry = { marketId: market.id, observation, pair: null };
        if (!store.meta) {
          store.meta = { marketId: market.id, family: market.family, label: market.label, line: market.line ?? null, model: market.model ?? null };
        }

        if (observation.status === OBSERVATION_STATUS.SCORED) {
          entry.available += 1;
          entry.scored += 1;
          matchScored += 1;
          store.model.push(observation);
          blockObservations.push(blockEntry);

          const leagueBucket = byLeague.get(`${match.leagueId}|${market.id}`) ?? {
            leagueId: match.leagueId,
            marketId: market.id,
            model: [],
            baseline: [],
            pairs: []
          };
          leagueBucket.model.push(observation);
          byLeague.set(`${match.leagueId}|${market.id}`, leagueBucket);

          const baseline = tracker.probabilitiesFor(market, match.leagueId);
          const uniform = uniformProbabilities(market);
          if (baseline.probabilities) {
            const baselineMarket = {
              ...market,
              probabilities: (market.probabilities ?? []).map((selection, index) => ({
                label: selection.label,
                probability: baseline.probabilities[index]
              }))
            };
            const baselineObservation = scoreObservation({
              market: baselineMarket,
              settlement,
              observed: { baseline: "HISTORICAL_FREQUENCY", sources: baseline.observations }
            });
            if (baselineObservation.status === OBSERVATION_STATUS.SCORED) {
              store.baseline.push(baselineObservation);
              leagueBucket.baseline.push(baselineObservation);
              entry.baselineScored += 1;
              // Par explícito: misma observación, mismo resultado, mismo mercado.
              const pair = {
                brier: observation.brier - baselineObservation.brier,
                logLoss: (observation.logLoss ?? 0) - (baselineObservation.logLoss ?? 0)
              };
              blockEntry.pair = pair;
              store.pairs.push(pair);
              leagueBucket.pairs.push(pair);
            }
            baselineRow = {
              observations: baseline.observations,
              probabilities: (market.probabilities ?? []).map((selection, index) => ({
                label: selection.label,
                p: Number(Number(baseline.probabilities[index]).toFixed(6))
              }))
            };
          } else {
            entry.baselineSkipped += 1;
          }
          if (uniform) {
            const uniformMarket = {
              ...market,
              probabilities: (market.probabilities ?? []).map((selection, index) => ({
                label: selection.label,
                probability: uniform[index]
              }))
            };
            const uniformObservation = scoreObservation({ market: uniformMarket, settlement, observed: { baseline: UNIFORM_BASELINE } });
            if (uniformObservation.status === OBSERVATION_STATUS.SCORED) store.uniform.push(uniformObservation);
          }
        } else if (observation.status === OBSERVATION_STATUS.PUSHED) {
          entry.available += 1;
          entry.pushed += 1;
        } else if (observation.status === OBSERVATION_STATUS.NOT_SETTLEABLE) {
          entry.available += 1;
          entry.notSettleable += 1;
          bumpReason(entry, observation.reason);
        } else if (observation.status === OBSERVATION_STATUS.UNKNOWN_MARKET) {
          entry.notSettleable += 1;
          bumpReason(entry, observation.reason);
        } else {
          entry.abstained += 1;
          bumpReason(entry, observation.reason);
        }

        row.markets.push({
          id: market.id,
          available: Boolean(market.available),
          probabilities: compactProbabilities(market),
          settlement: settlement ? settlement.status : "UNAVAILABLE",
          outcome: settlement ? settlement.outcome : null,
          baseline: baselineRow,
          scored: observation.status === OBSERVATION_STATUS.SCORED,
          brier: observation.brier === null ? null : Number(observation.brier.toFixed(6)),
          logLoss: observation.logLoss === null ? null : Number(observation.logLoss.toFixed(6)),
          reason: observation.reason ?? null
        });
      }

      if (matchScored > 0) {
        scoredMatches += 1;
        blockScored += 1;
      } else {
        abstainedMatches += 1;
      }
      predictions.push(row);
      blockLog.push({ fixtureId: match.fixtureId, markets: markets.length, scored: matchScored });
    }

    // Serie por bloque para el bootstrap temporal.
    const perMarketBlock = new Map();
    for (const entry of blockObservations) {
      const list = perMarketBlock.get(entry.marketId) ?? [];
      list.push(entry);
      perMarketBlock.set(entry.marketId, list);
    }
    for (const [marketId, entries] of perMarketBlock) {
      const series = blockSeries.get(marketId) ?? [];
      series.push({
        id: `block-${block.index}`,
        value: entries.reduce((acc, entry) => acc + entry.observation.brier, 0) / entries.length,
        n: entries.length
      });
      blockSeries.set(marketId, series);

      const paired = entries.filter((entry) => entry.pair !== null).map((entry) => entry.pair);
      if (paired.length) {
        const pairedSeries = pairedSeriesByMarket.get(marketId) ?? [];
        pairedSeries.push({
          id: `block-${block.index}`,
          value: paired.reduce((acc, entry) => acc + entry.brier, 0) / paired.length
        });
        pairedSeriesByMarket.set(marketId, pairedSeries);
      }
    }
    byBlock.set(block.index, {
      index: block.index,
      from: block.from,
      to: block.to,
      matches: blockMatches.length,
      scoredMatches: blockScored,
      marketsScored: blockObservations.length
    });

    // El bloque recién evaluado pasa a ser historia para el siguiente bloque.
    for (const match of blockMatches) tracker.observe(match);

    if (typeof onBlock === "function") {
      onBlock({ block, matches: blockMatches.length, scoredMatches: blockScored, marketsScored: blockObservations.length });
    }
  }

  const metrics = {};
  for (const [marketId, store] of [...cohorts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const model = aggregateObservations(store.all);
    const baseline = aggregateObservations(store.baseline);
    const uniform = aggregateObservations(store.uniform);
    const delta = pairedDeltaFromPairs(store.pairs);
    const series = blockSeries.get(marketId) ?? [];
    // El veredicto necesita el intervalo: se calcula antes y se pasa completo.
    const deltaWithInterval = {
      ...delta,
      brierCI: blockBootstrap(series, {
        iterations: config.bootstrap?.iterations ?? 2000,
        seed: config.bootstrap?.seed ?? 1,
        confidence: config.bootstrap?.confidence ?? 0.95
      }),
      deltaCI: blockBootstrap(pairedSeriesByMarket.get(marketId) ?? [], {
        iterations: config.bootstrap?.iterations ?? 2000,
        seed: (config.bootstrap?.seed ?? 1) + 7,
        confidence: config.bootstrap?.confidence ?? 0.95
      })
    };
    metrics[marketId] = {
      ...store.meta,
      model,
      baseline: { name: "HISTORICAL_FREQUENCY", ...baseline },
      uniform: { name: UNIFORM_BASELINE, ...uniform },
      delta: deltaWithInterval,
      verdict: verdictFor(model, baseline, deltaWithInterval, config.criteria ?? {})
    };
  }

  const coverageList = [...coverage.values()].sort((a, b) => a.marketId.localeCompare(b.marketId));

  return {
    summary: {
      records: all.length,
      evaluatedMatches,
      scoredMatches,
      abstainedMatches,
      blocks: blocks.length,
      markets: coverageList.length,
      marketsScored: coverageList.filter((entry) => entry.scored > 0).length,
      provenance: prepared.provenance,
      duplicates: prepared.duplicates,
      duplicateConflicts: prepared.duplicateConflicts,
      duplicateConflictsDifferentScore: prepared.duplicateConflictsDifferentScore,
      invalid: prepared.invalid.length
    },
    blocks: blocks.map((block) => ({ ...block, ...byBlock.get(block.index) })),
    coverage: coverageList,
    metrics,
    byLeague: [...byLeague.values()].map((bucket) => ({
      leagueId: bucket.leagueId,
      marketId: bucket.marketId,
      model: aggregateObservations(bucket.model),
      baseline: aggregateObservations(bucket.baseline),
      delta: pairedDeltaFromPairs(bucket.pairs)
    })),
    predictions,
    baselines: tracker.snapshot(),
    controls
  };
}

/**
 * Veredicto por mercado. No valida nada: solo describe si supera al baseline
 * con la información disponible. Cualquier duda deja el mercado NO_VALIDADO.
 */
export function verdictFor(model, baseline, delta, criteria = {}) {
  const minObservations = Number(criteria.minObservations ?? 100);
  if (!model || model.n === 0) return { state: "NO_EVALUABLE", reason: "Sin observaciones puntuables." };
  if (model.n < minObservations) return { state: "NO_VALIDADO", reason: `Muestra insuficiente (${model.n} < ${minObservations} observaciones).` };
  if (!baseline || baseline.n === 0 || delta.brierDelta === null) {
    return { state: "NO_VALIDADO", reason: "Sin baseline comparable." };
  }
  if (delta.brierDelta < 0 && delta.logLossDelta < 0) {
    // El motivo debe describir la situación real: excluir cero del intervalo
    // no es lo mismo que un intervalo que lo incluye.
    const ci = delta.deltaCI ?? {};
    const excludesZero =
      Number.isFinite(ci.lower) && Number.isFinite(ci.upper) && (ci.upper < 0 || ci.lower > 0);
    return {
      state: "NO_VALIDADO",
      reason: excludesZero
        ? "Mejora al baseline y el intervalo del delta excluye cero, pero no hay criterio aprobado ni revisión humana registrada."
        : "Mejora al baseline en Brier y log-loss, pero el intervalo del delta incluye cero y no hay criterio aprobado."
    };
  }
  return { state: "NO_SUPERA_BASELINE", reason: "No mejora al baseline histórico en Brier y log-loss." };
}

/** Resumen de mercados no evaluables por falta de cuotas históricas. */
export function oddsEvaluationState() {
  return {
    state: "NO EVALUABLE — CUOTAS HISTÓRICAS INSUFICIENTES",
    reason:
      "El conjunto histórico no incluye cuotas con timestamp anterior al kickoff. No se calculan ROI, yield ni EV y no se reconstruyen cuotas con precios actuales."
  };
}
