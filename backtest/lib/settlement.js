/**
 * Liquidación real de cada mercado publicado por `engine/market-catalog.js`.
 *
 * No reutiliza los modelos: solo traduce el id del mercado al evento que se
 * liquida y lo resuelve con los datos del partido ya jugado. Si un id o una
 * etiqueta no están reconocidos se devuelve `UNKNOWN_MARKET` en vez de adivinar.
 */

export const SETTLEMENT_STATUS = Object.freeze({
  SETTLED: "SETTLED",
  PUSHED: "PUSHED",
  NOT_SETTLEABLE: "NOT_SETTLEABLE",
  UNKNOWN_MARKET: "UNKNOWN_MARKET"
});

export const CARD_PROFILES = Object.freeze({
  STANDARD: Object.freeze({ id: "STANDARD", yellow: 1, red: 1 }),
  RED_DOUBLE: Object.freeze({ id: "RED_DOUBLE", yellow: 1, red: 2 }),
  YELLOW_ONLY: Object.freeze({ id: "YELLOW_ONLY", yellow: 1, red: 0 })
});

const finite = (value) => (Number.isFinite(value) ? value : null);

function sum(values) {
  return values.every((value) => Number.isFinite(value)) ? values.reduce((acc, value) => acc + value, 0) : null;
}

function goals(record) {
  return { home: finite(record?.homeGoals), away: finite(record?.awayGoals) };
}

function halftimeGoals(record) {
  return { home: finite(record?.homeGoalsHT), away: finite(record?.awayGoalsHT) };
}

function cardsOf(stats, profile) {
  if (!stats) return null;
  const yellow = finite(stats.yellowCards);
  if (yellow === null) return null;
  const red = finite(stats.redCards) ?? 0;
  return yellow * profile.yellow + red * profile.red;
}

/**
 * Valor observado por evento. Cada extractor devuelve el número necesario para
 * liquidar, o `null` cuando el dato no existe en el registro.
 */
function valueOf(record, event, options) {
  const stats = record?.stats ?? null;
  const home = stats?.home ?? null;
  const away = stats?.away ?? null;
  const halves = stats?.halves ?? null;
  const profile = resolveProfile(options.cardProfile);
  const { home: hg, away: ag } = goals(record);
  const ht = halftimeGoals(record);

  switch (event) {
    case "GOALS_TOTAL":
      return sum([hg, ag]);
    case "GOALS_HOME":
      return hg;
    case "GOALS_AWAY":
      return ag;
    case "GOALS_FIRST_HALF":
      return sum([ht.home, ht.away]);
    case "GOALS_SECOND_HALF":
      return Number.isFinite(hg) && Number.isFinite(ag) ? sum([hg - ht.home, ag - ht.away]) : null;
    case "CORNERS_TOTAL":
      return sum([finite(home?.corners), finite(away?.corners)]);
    case "CORNERS_HOME":
      return finite(home?.corners);
    case "CORNERS_AWAY":
      return finite(away?.corners);
    case "CORNERS_FIRST_HALF":
      return sum([finite(halves?.first?.home?.corners), finite(halves?.first?.away?.corners)]);
    case "CORNERS_SECOND_HALF":
      return sum([finite(halves?.second?.home?.corners), finite(halves?.second?.away?.corners)]);
    case "CARDS_TOTAL":
      return sum([cardsOf(home, profile), cardsOf(away, profile)]);
    case "CARDS_HOME":
      return cardsOf(home, profile);
    case "CARDS_AWAY":
      return cardsOf(away, profile);
    case "CARDS_YELLOW":
      return sum([finite(home?.yellowCards), finite(away?.yellowCards)]);
    case "CARDS_RED":
      return sum([finite(home?.redCards), finite(away?.redCards)]);
    case "CARDS_FIRST_HALF":
      return sum([cardsOf(halves?.first?.home, profile), cardsOf(halves?.first?.away, profile)]);
    case "CARDS_SECOND_HALF":
      return sum([cardsOf(halves?.second?.home, profile), cardsOf(halves?.second?.away, profile)]);
    case "SHOTS_TOTAL":
      return sum([finite(home?.shotsTotal), finite(away?.shotsTotal)]);
    case "SHOTS_HOME":
      return finite(home?.shotsTotal);
    case "SHOTS_AWAY":
      return finite(away?.shotsTotal);
    case "SHOTS_ON_TARGET":
      return sum([finite(home?.shotsOnTarget), finite(away?.shotsOnTarget)]);
    case "FOULS_TOTAL":
      return sum([finite(home?.fouls), finite(away?.fouls)]);
    case "OFFSIDES_TOTAL":
      return sum([finite(home?.offsides), finite(away?.offsides)]);
    default:
      return null;
  }
}

/**
 * Id → definición de liquidación.
 * `side` indica si el mercado compara un total (OVER_UNDER), un margen
 * (HANDICAP) o un enfrentamiento a tres bandas (THREE_WAY).
 */
export function describeMarket(marketId) {
  const id = String(marketId ?? "");
  const rules = [
    { test: /^result_1x2$/, kind: "THREE_WAY", event: "GOALS", family: "RESULT" },
    { test: /^result_double_chance$/, kind: "DOUBLE_CHANCE", event: "GOALS_TOTAL", family: "RESULT" },
    { test: /^result_dnb$/, kind: "DNB", event: "GOALS_TOTAL", family: "RESULT" },
    { test: /^result_ou(25|_05|_15|_35|_45)$/, kind: "OVER_UNDER", event: "GOALS_TOTAL", family: "RESULT" },
    { test: /^result_btts$/, kind: "BTTS", event: "GOALS_TOTAL", family: "RESULT" },
    { test: /^result_ah_/, kind: "HANDICAP", event: "GOALS", family: "RESULT" },
    { test: /^result_team_home_/, kind: "OVER_UNDER", event: "GOALS_HOME", family: "RESULT" },
    { test: /^result_team_away_/, kind: "OVER_UNDER", event: "GOALS_AWAY", family: "RESULT" },
    { test: /^result_1h_ou_/, kind: "OVER_UNDER", event: "GOALS_FIRST_HALF", family: "RESULT" },
    { test: /^result_2h_ou_/, kind: "OVER_UNDER", event: "GOALS_SECOND_HALF", family: "RESULT" },
    { test: /^corners_total_/, kind: "OVER_UNDER", event: "CORNERS_TOTAL", family: "CORNERS" },
    { test: /^corners_home_/, kind: "OVER_UNDER", event: "CORNERS_HOME", family: "CORNERS" },
    { test: /^corners_away_/, kind: "OVER_UNDER", event: "CORNERS_AWAY", family: "CORNERS" },
    { test: /^corners_handicap_/, kind: "HANDICAP", event: "CORNERS", family: "CORNERS" },
    { test: /^corners_most$/, kind: "THREE_WAY", event: "CORNERS", family: "CORNERS" },
    { test: /^corners_1h_/, kind: "OVER_UNDER", event: "CORNERS_FIRST_HALF", family: "CORNERS" },
    { test: /^corners_2h_/, kind: "OVER_UNDER", event: "CORNERS_SECOND_HALF", family: "CORNERS" },
    { test: /^cards_total_/, kind: "OVER_UNDER", event: "CARDS_TOTAL", family: "CARDS" },
    { test: /^cards_yellow_/, kind: "OVER_UNDER", event: "CARDS_YELLOW", family: "CARDS" },
    { test: /^cards_red_/, kind: "OVER_UNDER", event: "CARDS_RED", family: "CARDS" },
    { test: /^cards_home_/, kind: "OVER_UNDER", event: "CARDS_HOME", family: "CARDS" },
    { test: /^cards_away_/, kind: "OVER_UNDER", event: "CARDS_AWAY", family: "CARDS" },
    { test: /^cards_handicap_/, kind: "HANDICAP", event: "CARDS", family: "CARDS" },
    { test: /^cards_1h_/, kind: "OVER_UNDER", event: "CARDS_FIRST_HALF", family: "CARDS" },
    { test: /^cards_2h_/, kind: "OVER_UNDER", event: "CARDS_SECOND_HALF", family: "CARDS" },
    { test: /^shots_total_/, kind: "OVER_UNDER", event: "SHOTS_TOTAL", family: "SHOTS" },
    { test: /^shots_on_target_/, kind: "OVER_UNDER", event: "SHOTS_ON_TARGET", family: "SHOTS" },
    { test: /^fouls_total_/, kind: "OVER_UNDER", event: "FOULS_TOTAL", family: "SHOTS" },
    { test: /^offsides_total_/, kind: "OVER_UNDER", event: "OFFSIDES_TOTAL", family: "SHOTS" },
    { test: /^shots_home_/, kind: "OVER_UNDER", event: "SHOTS_HOME", family: "SHOTS" },
    { test: /^shots_away_/, kind: "OVER_UNDER", event: "SHOTS_AWAY", family: "SHOTS" },
    { test: /^player_/, kind: "UNSUPPORTED", event: null, family: "PLAYERS" },
    // Mercados de posición que el motor publica cuando la familia no tiene datos:
    // no llevan línea, así que no hay nada que liquidar.
    { test: /^(corners_total|corners_1h|corners_2h|cards_total|cards_1h|cards_2h|shots_total|shots_on_target|fouls_total|offsides_total|players_unavailable)$/, kind: "UNSUPPORTED", event: null, family: null }
  ];
  const rule = rules.find((entry) => entry.test.test(id));
  return rule ? { ...rule, id } : { id, kind: "UNKNOWN", event: null, family: null };
}

function sideValues(market, record, rule, options, describe) {
  if (rule.event === "GOALS") {
    const { home, away } = goals(record);
    return {
      left: home,
      right: away,
      labelLeft: describe.left,
      labelRight: describe.right
    };
  }
  if (rule.event === "CORNERS" || rule.event === "CARDS") {
    const homeEvent = `${rule.event}_HOME`;
    const awayEvent = `${rule.event}_AWAY`;
    return {
      left: valueOf(record, homeEvent, options),
      right: valueOf(record, awayEvent, options),
      labelLeft: describe.left,
      labelRight: describe.right
    };
  }
  return { left: null, right: null };
}

function resolveProfile(option) {
  if (!option) return CARD_PROFILES.STANDARD;
  if (typeof option === "string") return CARD_PROFILES[option.toUpperCase()] ?? CARD_PROFILES.STANDARD;
  return option;
}

function isOverLabel(label) {
  return String(label ?? "").toLowerCase().includes("más de");
}

function isUnderLabel(label) {
  return String(label ?? "").toLowerCase().includes("menos de");
}

function classifyThreeWay(label) {
  const text = String(label ?? "").trim().toLowerCase();
  if (text === "local") return "HOME";
  if (text === "empate") return "DRAW";
  if (text === "visitante") return "AWAY";
  return null;
}

/**
 * Liquida un mercado sobre un partido jugado.
 *
 * @returns {{
 *   status: string, reason: string|null, outcome: string|null,
 *   selections: Array<{label: string, won: 0|1|null}>
 * }}
 */
export function settleMarket(market, record, options = {}) {
  const rule = describeMarket(market?.id);
  const empty = (status, reason) => ({ status, reason, outcome: null, selections: [] });

  if (rule.kind === "UNKNOWN") return empty(SETTLEMENT_STATUS.UNKNOWN_MARKET, `Mercado sin regla de liquidación: ${market?.id}`);
  if (rule.kind === "UNSUPPORTED") return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Sin datos de jugadores en el conjunto histórico.");

  const selections = Array.isArray(market?.probabilities) ? market.probabilities : [];
  if (selections.length === 0) return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "El mercado no publicó selecciones.");

  const line = finite(market?.line);
  const profile = resolveProfile(options.cardProfile);

  if (rule.kind === "OVER_UNDER") {
    if (line === null) return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Mercado sin línea declarada.");
    const total = valueOf(record, rule.event, { cardProfile: profile });
    if (total === null) return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Sin dato para liquidar ${rule.event}.`);
    if (total === line) {
      return { status: SETTLEMENT_STATUS.PUSHED, reason: null, outcome: "PUSH", selections: selections.map((s) => ({ label: s.label, won: null })) };
    }
    const over = total > line;
    const resolved = selections.map((selection) => {
      const label = selection.label;
      if (isOverLabel(label)) return { label, won: over ? 1 : 0 };
      if (isUnderLabel(label)) return { label, won: over ? 0 : 1 };
      return { label, won: null };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome: over ? "OVER" : "UNDER", selections: resolved };
  }

  if (rule.kind === "THREE_WAY") {
    const values = sideValues(market, record, rule, { cardProfile: profile }, {});
    if (values.left === null || values.right === null) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Sin dato para liquidar ${rule.event}.`);
    }
    const outcome = values.left > values.right ? "HOME" : values.left < values.right ? "AWAY" : "DRAW";
    const resolved = selections.map((selection) => {
      const side = classifyThreeWay(selection.label);
      if (!side) return { label: selection.label, won: null };
      return { label: selection.label, won: side === outcome ? 1 : 0 };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome, selections: resolved };
  }

  if (rule.kind === "DOUBLE_CHANCE") {
    const { home, away } = goals(record);
    if (!Number.isFinite(home) || !Number.isFinite(away)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Sin marcador final.");
    }
    const outcome = home > away ? "HOME" : home < away ? "AWAY" : "DRAW";
    const wonByLabel = {
      "local o empate": outcome === "HOME" || outcome === "DRAW",
      "local o visitante": outcome === "HOME" || outcome === "AWAY",
      "empate o visitante": outcome === "DRAW" || outcome === "AWAY"
    };
    const resolved = selections.map((selection) => {
      const key = String(selection.label ?? "").trim().toLowerCase();
      if (!(key in wonByLabel)) return { label: selection.label, won: null };
      return { label: selection.label, won: wonByLabel[key] ? 1 : 0 };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome, selections: resolved };
  }

  if (rule.kind === "DNB") {
    const { home, away } = goals(record);
    if (!Number.isFinite(home) || !Number.isFinite(away)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Sin marcador final.");
    }
    if (home === away) {
      return { status: SETTLEMENT_STATUS.PUSHED, reason: null, outcome: "PUSH", selections: selections.map((s) => ({ label: s.label, won: null })) };
    }
    const outcome = home > away ? "HOME" : "AWAY";
    const resolved = selections.map((selection) => {
      const side = classifyThreeWay(selection.label);
      if (!side || side === "DRAW") return { label: selection.label, won: null };
      return { label: selection.label, won: side === outcome ? 1 : 0 };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome, selections: resolved };
  }

  if (rule.kind === "BTTS") {
    const { home, away } = goals(record);
    if (!Number.isFinite(home) || !Number.isFinite(away)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Sin marcador final.");
    }
    const both = home >= 1 && away >= 1;
    const resolved = selections.map((selection) => {
      const key = String(selection.label ?? "").trim().toLowerCase();
      if (key === "sí" || key === "si") return { label: selection.label, won: both ? 1 : 0 };
      if (key === "no") return { label: selection.label, won: both ? 0 : 1 };
      return { label: selection.label, won: null };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome: both ? "YES" : "NO", selections: resolved };
  }

  if (rule.kind === "HANDICAP") {
    if (line === null) return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, "Hándicap sin línea declarada.");
    const values = sideValues(market, record, rule, { cardProfile: profile }, {});
    if (values.left === null || values.right === null) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Sin dato para liquidar ${rule.event}.`);
    }
    const margin = values.left + line - values.right;
    if (margin === 0) {
      return { status: SETTLEMENT_STATUS.PUSHED, reason: null, outcome: "PUSH", selections: selections.map((s) => ({ label: s.label, won: null })) };
    }
    const homeWins = margin > 0;
    const resolved = selections.map((selection) => {
      const key = String(selection.label ?? "").trim().toLowerCase();
      if (key.startsWith("local")) return { label: selection.label, won: homeWins ? 1 : 0 };
      if (key.startsWith("visitante")) return { label: selection.label, won: homeWins ? 0 : 1 };
      return { label: selection.label, won: null };
    });
    if (resolved.some((entry) => entry.won === null)) {
      return empty(SETTLEMENT_STATUS.NOT_SETTLEABLE, `Etiqueta no reconocida en ${market.id}.`);
    }
    return { status: SETTLEMENT_STATUS.SETTLED, reason: null, outcome: homeWins ? "HOME" : "AWAY", selections: resolved };
  }

  return empty(SETTLEMENT_STATUS.UNKNOWN_MARKET, `Tipo de mercado sin regla: ${rule.kind}`);
}

/** Mercados cuya liquidación requiere datos que la fuente no publica. */
export const UNSETTLEABLE_BY_DESIGN = Object.freeze([
  "corners_1h",
  "corners_2h",
  "cards_1h",
  "cards_2h",
  "players_*"
]);
