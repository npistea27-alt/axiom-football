/**
 * AXIOM FOOTBALL — Liquidacion y rendimiento de pronosticos.
 *
 * Convierte registros con mercado y seleccion estructurados en resultados
 * liquidados (ganado, perdido, nulo) y agrega ROI, acierto y calibracion.
 * No inventa resultados: sin marcador final el registro queda sin resolver.
 */

export const SETTLE_STATES = Object.freeze({
  WON: "won",
  LOST: "lost",
  VOID: "void",
  UNRESOLVED: "unresolved"
});

const VOID_STATUSES = new Set(["PST", "CANC", "ABD", "AWD", "WO"]);

const SELECTIONS = {
  "1X2": { home: 0, draw: 1, away: 2 },
  OU25: { over: true, under: false },
  BTTS: { yes: true, no: false }
};

export function settleBet(record, result) {
  if (!record || typeof record !== "object") {
    return { state: SETTLE_STATES.UNRESOLVED, reason: "Registro invalido." };
  }

  const market = String(record.market || "").toUpperCase();
  const selection = String(record.selection || "").toLowerCase();
  const table = SELECTIONS[market];

  if (!table || !(selection in table)) {
    return { state: SETTLE_STATES.UNRESOLVED, reason: "Mercado o seleccion no reconocidos." };
  }

  if (!result || !Number.isInteger(result.homeGoals) || !Number.isInteger(result.awayGoals)) {
    return { state: SETTLE_STATES.UNRESOLVED, reason: "Sin marcador final." };
  }

  const status = String(result.status || "FT").toUpperCase();
  if (VOID_STATUSES.has(status)) {
    return { state: SETTLE_STATES.VOID, reason: `Partido ${status}.` };
  }

  let won;
  if (market === "1X2") {
    const outcome = result.homeGoals > result.awayGoals ? 0 : result.homeGoals === result.awayGoals ? 1 : 2;
    won = outcome === table[selection];
  } else if (market === "OU25") {
    won = result.homeGoals + result.awayGoals >= 3 === table[selection];
  } else {
    won = (result.homeGoals >= 1 && result.awayGoals >= 1) === table[selection];
  }

  return { state: won ? SETTLE_STATES.WON : SETTLE_STATES.LOST, reason: null };
}

function numericStake(record) {
  const value = Number(record?.stake);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function numericOdds(record) {
  const value = Number(record?.odds);
  return Number.isFinite(value) && value > 1.01 ? value : null;
}

/**
 * Agrega rendimiento. Solo cuentan ganados y perdidos; nulos y no resueltos
 * se informan aparte para no inflar el ROI.
 */
export function summarizePerformance(records, { defaultStake = 1 } = {}) {
  const list = Array.isArray(records) ? records : [];
  const settled = [];
  let voidCount = 0;
  let unresolvedCount = 0;
  let missingOdds = 0;
  let imputedStakes = 0;

  for (const record of list) {
    const state = record?.state;
    if (state === SETTLE_STATES.VOID) {
      voidCount += 1;
      continue;
    }
    if (state !== SETTLE_STATES.WON && state !== SETTLE_STATES.LOST) {
      unresolvedCount += 1;
      continue;
    }
    const odds = numericOdds(record);
    if (odds === null) {
      missingOdds += 1;
      continue;
    }
    let stake = numericStake(record);
    if (stake === null) {
      stake = defaultStake;
      imputedStakes += 1;
    }
    settled.push({ ...record, odds, stake });
  }

  const bets = settled.length;
  if (bets === 0) {
    return {
      bets: 0,
      won: 0,
      lost: 0,
      hitRate: null,
      staked: 0,
      returned: 0,
      profit: 0,
      roi: null,
      avgOdds: null,
      voidCount,
      unresolvedCount,
      missingOdds,
      imputedStakes,
      byMarket: {}
    };
  }

  const won = settled.filter((record) => record.state === SETTLE_STATES.WON).length;
  const staked = settled.reduce((acc, record) => acc + record.stake, 0);
  const returned = settled
    .filter((record) => record.state === SETTLE_STATES.WON)
    .reduce((acc, record) => acc + record.stake * record.odds, 0);
  const profit = returned - staked;

  const byMarket = {};
  for (const record of settled) {
    const market = String(record.market || "OTRO").toUpperCase();
    if (!byMarket[market]) byMarket[market] = { bets: 0, won: 0, staked: 0, returned: 0 };
    const bucket = byMarket[market];
    bucket.bets += 1;
    bucket.staked += record.stake;
    if (record.state === SETTLE_STATES.WON) {
      bucket.won += 1;
      bucket.returned += record.stake * record.odds;
    }
  }
  for (const bucket of Object.values(byMarket)) {
    bucket.profit = Number((bucket.returned - bucket.staked).toFixed(2));
    bucket.roi = bucket.staked > 0 ? Number(((bucket.returned - bucket.staked) / bucket.staked).toFixed(4)) : null;
    bucket.hitRate = bucket.bets > 0 ? Number((bucket.won / bucket.bets).toFixed(4)) : null;
  }

  return {
    bets,
    won,
    lost: bets - won,
    hitRate: Number((won / bets).toFixed(4)),
    staked: Number(staked.toFixed(2)),
    returned: Number(returned.toFixed(2)),
    profit: Number(profit.toFixed(2)),
    roi: Number((profit / staked).toFixed(4)),
    avgOdds: Number((settled.reduce((acc, record) => acc + record.odds, 0) / bets).toFixed(3)),
    voidCount,
    unresolvedCount,
    missingOdds,
    imputedStakes,
    byMarket
  };
}

/**
 * Calibracion de pronosticos registrados: necesita la probabilidad propia
 * guardada en cada registro (`modelProb`).
 */
export function calibrationPairs(records) {
  return (Array.isArray(records) ? records : [])
    .filter(
      (record) =>
        record &&
        (record.state === SETTLE_STATES.WON || record.state === SETTLE_STATES.LOST) &&
        Number.isFinite(record.modelProb)
    )
    .map((record) => ({ p: record.modelProb, y: record.state === SETTLE_STATES.WON ? 1 : 0 }));
}
