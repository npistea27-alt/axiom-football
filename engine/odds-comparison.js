/**
 * AXIOM FOOTBALL — Comparador manual de cuotas.
 *
 * El usuario introduce las cuotas que ve en cada casa. El motor nunca inventa
 * cuotas ni consulta fuentes externas: solo valida, normaliza y compara.
 */

export const MARKETS = ["home", "draw", "away"];
export const MIN_ODDS = 1.01;
export const MAX_ODDS = 1000;
export const MAX_LINES = 12;
export const HIGH_MARGIN = 0.1;

const LABELS = { home: "1", draw: "X", away: "2" };

function round(value, digits = 4) {
  return Number(value.toFixed(digits));
}

export function isValidOdds(value) {
  return Number.isFinite(value) && value >= MIN_ODDS && value <= MAX_ODDS;
}

/** Probabilidades implicitas, margen y probabilidades sin margen. */
export function summarizeOdds(odds) {
  if (!Array.isArray(odds) || odds.length !== 3 || odds.some((o) => !isValidOdds(o))) return null;
  const probs = odds.map((o) => 1 / o);
  const sum = probs.reduce((acc, p) => acc + p, 0);
  if (!(sum > 0)) return null;
  return {
    probs: probs.map((p) => round(p)),
    margin: round(sum - 1),
    fair: probs.map((p) => round(p / sum, 6))
  };
}

/**
 * Lee una casa por linea: `Pinnacle 2.10 3.40 3.60`.
 * Acepta comas, punto y coma o tabuladores como separadores.
 */
export function parseOddsLines(text) {
  const books = [];
  const errors = [];
  const seen = new Set();

  String(text ?? "").split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    if (books.length >= MAX_LINES) {
      errors.push({ line: index + 1, reason: `Maximo ${MAX_LINES} casas por comparacion.` });
      return;
    }

    const tokens = line.split(/[\s;\t]+/).filter(Boolean);
    const nums = tokens
      .filter((token) => /^\d+([.,]\d+)?$/.test(token))
      .map((token) => Number(token.replace(",", ".")));

    if (nums.length !== 3) {
      errors.push({ line: index + 1, reason: "Se esperaban tres cuotas (1, X, 2)." });
      return;
    }
    if (nums.some((value) => !isValidOdds(value))) {
      errors.push({ line: index + 1, reason: `Cuota fuera de rango (${MIN_ODDS}-${MAX_ODDS}).` });
      return;
    }

    const book = tokens.filter((token) => !/^\d+([.,]\d+)?$/.test(token)).join(" ").trim();
    const name = book || `Casa ${books.length + 1}`;
    const key = name.toLowerCase();
    if (seen.has(key)) {
      errors.push({ line: index + 1, reason: `Casa duplicada: ${name}.` });
      return;
    }
    seen.add(key);

    const summary = summarizeOdds(nums);
    books.push({
      book: name,
      odds: { home: nums[0], draw: nums[1], away: nums[2] },
      margin: summary.margin,
      fair: { home: summary.fair[0], draw: summary.fair[1], away: summary.fair[2] }
    });
  });

  return { books, errors };
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compara las cuotas introducidas. Con `modelProbs` (1X2 propio) anade el
 * valor esperado frente a la mejor cuota de cada resultado.
 */
export function compareOdds(books, { modelProbs = null } = {}) {
  const list = Array.isArray(books) ? books : [];
  if (list.length === 0) {
    return {
      books: 0,
      best: null,
      consensus: null,
      margins: null,
      arb: null,
      value: null,
      warnings: ["Sin cuotas introducidas."]
    };
  }

  const best = {};
  for (const market of MARKETS) {
    let winner = null;
    for (const entry of list) {
      const price = entry?.odds?.[market];
      if (!isValidOdds(price)) continue;
      if (!winner || price > winner.price) winner = { price, book: entry.book };
    }
    best[market] = winner;
  }

  const fair = { home: [], draw: [], away: [] };
  for (const entry of list) {
    for (const market of MARKETS) {
      if (Number.isFinite(entry?.fair?.[market])) fair[market].push(entry.fair[market]);
    }
  }
  const raw = {
    home: median(fair.home),
    draw: median(fair.draw),
    away: median(fair.away)
  };
  const total = raw.home + raw.draw + raw.away;
  const consensus = {
    home: round(raw.home / total),
    draw: round(raw.draw / total),
    away: round(raw.away / total)
  };

  const marginValues = list.map((entry) => entry.margin).filter(Number.isFinite);
  const margins = {
    min: round(Math.min(...marginValues)),
    median: round(median(marginValues)),
    max: round(Math.max(...marginValues))
  };

  const inverseSum = MARKETS.reduce(
    (acc, market) => acc + (best[market] ? 1 / best[market].price : 0),
    0
  );
  const arb = {
    available: inverseSum < 1,
    profit: round(1 - inverseSum),
    stakeSplit:
      inverseSum < 1
        ? Object.fromEntries(
            MARKETS.map((market) => [market, round((1 / best[market].price) / inverseSum)])
          )
        : null
  };

  let value = null;
  if (modelProbs && typeof modelProbs === "object") {
    // Solo 1X2: no existe devolución (push), así que la cuota justa es 1/p
    // y el EV es p × cuota − 1. Los mercados con línea usan market-models.js.
    value = MARKETS.map((market) => {
      const probability = modelProbs[market];
      const price = best[market]?.price ?? null;
      const valid = Number.isFinite(probability) && probability > 0 && probability < 1;
      return {
        market,
        label: LABELS[market],
        modelProb: valid ? round(probability) : null,
        bestPrice: price,
        book: best[market]?.book ?? null,
        fairOdds: valid ? round(1 / probability, 3) : null,
        expectedValue: valid && price ? round(probability * price - 1) : null,
        edge: valid && price ? round(probability - 1 / price) : null
      };
    });
  }

  const warnings = [];
  if (margins.max > HIGH_MARGIN) {
    warnings.push(`Margen alto en alguna casa (${(margins.max * 100).toFixed(1)} %).`);
  }
  if (list.length < 2) warnings.push("Con una sola casa no se puede comparar precios.");
  if (arb.available) warnings.push("Suma inversa < 1: posible arbitraje; verifica comisiones y limites.");

  return { books: list.length, best, consensus, margins, arb, value, warnings };
}

export function describeOdds(result) {
  if (!result || !result.books) return "Sin cuotas para comparar.";
  const parts = MARKETS.map(
    (market) => `${LABELS[market]} ${result.best[market]?.price ?? "-"} (${result.best[market]?.book ?? "-"})`
  );
  return `Mejor precio: ${parts.join(" / ")}. Margen mediano ${(result.margins.median * 100).toFixed(1)} %.`;
}
