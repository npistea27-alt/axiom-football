/**
 * AXIOM FOOTBALL — Arquitectura independiente de proveedores de cuotas.
 *
 * Nunca inventa cuotas ni realiza llamadas externas sin autorización.
 * Calcula probabilidad implícita, margen de la casa (overround),
 * probabilidades ajustadas sin margen (devigged) y frescura de la cuota.
 */

export const ODDS_STATUS = Object.freeze({
  AVAILABLE: "AVAILABLE",
  UNAVAILABLE: "UNAVAILABLE",
  STALE: "STALE",
  INVALID: "INVALID"
});

export function removeBookmakerMargin(oddsArray) {
  const valid = Array.isArray(oddsArray) ? oddsArray : [];
  if (valid.length < 2 || valid.some((o) => !Number.isFinite(o) || o <= 1.0)) {
    return null;
  }
  const implied = valid.map((o) => 1 / o);
  const sum = implied.reduce((acc, p) => acc + p, 0);
  if (sum <= 0) return null;

  return {
    overround: Number((sum - 1).toFixed(4)),
    impliedProbabilities: implied.map((p) => Number(p.toFixed(4))),
    fairProbabilities: implied.map((p) => Number((p / sum).toFixed(4)))
  };
}

export function assessOddsFreshness(capturedAt, referenceDate = new Date().toISOString(), maxAgeMinutes = 60) {
  const capMs = capturedAt ? new Date(capturedAt).getTime() : NaN;
  const refMs = referenceDate ? new Date(referenceDate).getTime() : NaN;
  if (!Number.isFinite(capMs) || !Number.isFinite(refMs)) {
    return { status: ODDS_STATUS.UNAVAILABLE, ageMinutes: null };
  }
  const ageMinutes = Math.round((refMs - capMs) / 60000);
  if (ageMinutes < -5) {
    // Cuota con marca temporal futura respecto a referencia -> inválida
    return { status: ODDS_STATUS.INVALID, ageMinutes };
  }
  if (ageMinutes > maxAgeMinutes) {
    return { status: ODDS_STATUS.STALE, ageMinutes };
  }
  return { status: ODDS_STATUS.AVAILABLE, ageMinutes: Math.max(0, ageMinutes) };
}

export function normalizeOddsSnapshot({
  fixtureId = null,
  market = "1X2",
  bookmaker = null,
  odds = null,
  capturedAt = null,
  source = null,
  referenceDate = new Date().toISOString(),
  maxAgeMinutes = 60
} = {}) {
  if (!odds || typeof odds !== "object" || !source) {
    return {
      fixtureId,
      market,
      bookmaker,
      status: ODDS_STATUS.UNAVAILABLE,
      odds: null,
      margin: null,
      freshness: { status: ODDS_STATUS.UNAVAILABLE, ageMinutes: null },
      source: null
    };
  }

  const values = market === "1X2" ? [odds.home, odds.draw, odds.away] : Object.values(odds);
  const margin = removeBookmakerMargin(values);
  if (!margin) {
    return {
      fixtureId,
      market,
      bookmaker,
      status: ODDS_STATUS.INVALID,
      odds: null,
      margin: null,
      freshness: { status: ODDS_STATUS.INVALID, ageMinutes: null },
      source
    };
  }

  const freshness = assessOddsFreshness(capturedAt, referenceDate, maxAgeMinutes);
  return {
    fixtureId,
    market,
    bookmaker,
    status: freshness.status,
    odds,
    margin,
    freshness,
    capturedAt,
    source
  };
}
