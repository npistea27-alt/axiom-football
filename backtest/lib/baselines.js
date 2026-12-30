/**
 * Baselines solo con el pasado.
 *
 * Para cada mercado se calcula la frecuencia histórica de cada selección en la
 * misma liga, usando únicamente partidos anteriores al inicio del bloque
 * evaluado. Las frecuencias se suavizan con Laplace para que una selección sin
 * observaciones no tenga probabilidad cero.
 */

import { CARD_PROFILES, SETTLEMENT_STATUS, settleMarket } from "./settlement.js";

export const UNIFORM_BASELINE = "UNIFORM";
export const HISTORICAL_BASELINE = "HISTORICAL_FREQUENCY";

/**
 * @param {{cardProfile?: string, minObservations?: number, alpha?: number}} options
 */
export function createBaselineTracker({ cardProfile = "STANDARD", minObservations = 20, alpha = 1 } = {}) {
  const profile = CARD_PROFILES[cardProfile] ?? CARD_PROFILES.STANDARD;
  const shapes = new Map();
  const counts = new Map();
  const observed = [];

  const keyOf = (leagueId, marketId) => `${leagueId}|${marketId}`;

  function shapeOf(market) {
    return {
      id: market.id,
      line: Number.isFinite(market?.line) ? market.line : null,
      labels: (market.probabilities ?? []).map((selection) => selection.label)
    };
  }

  /**
   * Recalcula el historial de un mercado desde cero releyendo los partidos ya
   * observados (nunca partidos futuros). Se usa cuando su forma cambia.
   */
  function rebuild(shapeList) {
    const ids = new Set(shapeList.map((shape) => shape.id));
    for (const key of [...counts.keys()]) {
      const marketId = key.slice(key.indexOf("|") + 1);
      if (ids.has(marketId)) counts.delete(key);
    }
    for (const record of observed) observeWith(record, shapeList);
  }

  /**
   * Registra la forma (id, línea, etiquetas) de cada mercado.
   *
   * Un mercado puede aparecer primero sin selecciones (abstención por muestra
   * insuficiente) y publicarse después: si solo se guardara la primera forma,
   * el baseline quedaría vacío para siempre. Por eso la forma se actualiza
   * cuando llegan etiquetas y el historial se recalcula con los partidos ya
   * observados, nunca con partidos futuros.
   */
  function registerMarkets(markets) {
    const changed = [];
    for (const market of Array.isArray(markets) ? markets : []) {
      if (!market?.id) continue;
      const shape = shapeOf(market);
      const existing = shapes.get(market.id);
      if (!existing) {
        shapes.set(market.id, shape);
        changed.push(shape);
        continue;
      }
      const sameLabels =
        existing.labels.length === shape.labels.length &&
        existing.labels.every((label, index) => label === shape.labels[index]);
      if (shape.labels.length > 0 && (!sameLabels || existing.line !== shape.line)) {
        shapes.set(market.id, shape);
        changed.push(shape);
      }
    }
    if (changed.length) rebuild(changed);
  }

  function ensure(leagueId, marketId, labels) {
    const key = keyOf(leagueId, marketId);
    if (!counts.has(key)) {
      counts.set(key, { perLabel: new Map(labels.map((label) => [label, 0])), total: 0 });
    }
    return counts.get(key);
  }

  function observeWith(record, shapesToUse) {
    const leagueId = record?.leagueId;
    if (leagueId === undefined || leagueId === null) return 0;
    let seen = 0;
    for (const shape of shapesToUse) {
      const market = { id: shape.id, line: shape.line, probabilities: shape.labels.map((label) => ({ label })) };
      const settlement = settleMarket(market, record, { cardProfile: profile.id });
      if (settlement.status !== SETTLEMENT_STATUS.SETTLED) continue;
      // Solo mercados binarios o a tres bandas: los de doble oportunidad
      // solapan selecciones y no definen una frecuencia excluyente.
      if (settlement.selections.length > 3) continue;
      const bucket = ensure(leagueId, shape.id, shape.labels);
      for (const selection of settlement.selections) {
        if (selection.won === 1) bucket.perLabel.set(selection.label, (bucket.perLabel.get(selection.label) ?? 0) + 1);
      }
      bucket.total += 1;
      seen += 1;
    }
    return seen;
  }

  /** Incorpora un partido ya jugado al historial de frecuencias. */
  function observe(record) {
    observed.push(record);
    return observeWith(record, [...shapes.values()]);
  }

  /**
   * Probabilidades del baseline alineadas con las selecciones del mercado.
   * Devuelve null si la liga no tiene observaciones suficientes.
   */
  function probabilitiesFor(market, leagueId) {
    const bucket = counts.get(keyOf(leagueId, market?.id));
    if (!bucket) return { probabilities: null, observations: 0, reason: "Sin historial previo para este mercado." };
    const labels = (market.probabilities ?? []).map((selection) => selection.label);
    if (bucket.total < minObservations) {
      return { probabilities: null, observations: bucket.total, reason: `Historial insuficiente (${bucket.total} < ${minObservations}).` };
    }
    const k = labels.length || 1;
    const denominator = bucket.total + alpha * k;
    return {
      probabilities: labels.map((label) => ((bucket.perLabel.get(label) ?? 0) + alpha) / denominator),
      observations: bucket.total,
      reason: null
    };
  }

  function snapshot() {
    return [...counts.entries()]
      .map(([key, bucket]) => ({ key, total: bucket.total }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  return { registerMarkets, observe, probabilitiesFor, snapshot, minObservations };
}

/** Baseline trivial: reparto uniforme entre las selecciones publicadas. */
export function uniformProbabilities(market) {
  const selections = Array.isArray(market?.probabilities) ? market.probabilities : [];
  if (selections.length === 0) return null;
  return selections.map(() => 1 / selections.length);
}
