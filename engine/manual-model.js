/**
 * AXIOM FOOTBALL — Modelo manual de goles esperados.
 *
 * Cálculo puro (sin DOM) para que el mismo código alimente la interfaz y la
 * suite de pruebas. Trabaja con promedios declarados por el usuario y una
 * rejilla de marcadores truncada que se renormaliza para que la masa de
 * probabilidad sume exactamente 1.
 */

export const MANUAL_MAX_GOALS = 15;
export const SAMPLE_SHRINK = 5;
export const BASELINE_HOME_GOALS = 1.35;
export const BASELINE_AWAY_GOALS = 1.1;
export const HOME_FACTOR = 1.06;
export const AWAY_FACTOR = 0.94;
export const MIN_LAMBDA = 0.15;
export const MAX_LAMBDA = 4.5;
export const MAX_GOALS_INPUT = 8;
export const MIN_SAMPLE_INPUT = 1;
export const MAX_SAMPLE_INPUT = 30;
export const MAX_LEAGUE_LENGTH = 80;

function clampLambda(value) {
  return Math.max(MIN_LAMBDA, Math.min(MAX_LAMBDA, value));
}

/**
 * Normaliza la competición opcional: acepta texto o un id numérico, descarta
 * objetos/booleanos, elimina caracteres de control y limita la longitud para
 * que un valor inválido nunca llegue a la interfaz ni rompa el cálculo.
 */
export function normalizeLeague(value) {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value !== "string") return "";
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LEAGUE_LENGTH)
    .trim();
}

function normalizeName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function poissonPmf(goals, lambda) {
  if (!Number.isInteger(goals) || goals < 0) return 0;
  if (!Number.isFinite(lambda) || lambda <= 0) return goals === 0 ? 1 : 0;
  let probability = Math.exp(-lambda);
  for (let i = 1; i <= goals; i += 1) probability *= lambda / i;
  return probability;
}

export function estimateExpectedGoals({ homeFor, homeAgainst, awayFor, awayAgainst, sample }) {
  const reliability = sample / (sample + SAMPLE_SHRINK);
  const lambdaHome = clampLambda(
    (reliability * ((homeFor + awayAgainst) / 2) + (1 - reliability) * BASELINE_HOME_GOALS) * HOME_FACTOR
  );
  const lambdaAway = clampLambda(
    (reliability * ((awayFor + homeAgainst) / 2) + (1 - reliability) * BASELINE_AWAY_GOALS) * AWAY_FACTOR
  );
  return { lambdaHome, lambdaAway };
}

export function buildScoreMatrix(lambdaHome, lambdaAway, maxGoals = MANUAL_MAX_GOALS) {
  if (!Number.isInteger(maxGoals) || maxGoals < 1) {
    throw new Error("maxGoals inválido para la rejilla de marcadores.");
  }
  const homeGoals = Array.from({ length: maxGoals + 1 }, (_, goals) => poissonPmf(goals, lambdaHome));
  const awayGoals = Array.from({ length: maxGoals + 1 }, (_, goals) => poissonPmf(goals, lambdaAway));

  const cells = [];
  let totalMass = 0;
  for (let home = 0; home <= maxGoals; home += 1) {
    for (let away = 0; away <= maxGoals; away += 1) {
      const probability = homeGoals[home] * awayGoals[away];
      cells.push({ homeGoals: home, awayGoals: away, probability });
      totalMass += probability;
    }
  }

  return {
    maxGoals,
    cells,
    totalMass,
    residualMass: Math.max(0, 1 - totalMass)
  };
}

export function summarizeScoreMatrix(matrix) {
  if (!matrix || !Array.isArray(matrix.cells) || !(matrix.totalMass > 0)) {
    throw new Error("Matriz de marcadores inválida.");
  }

  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  let over05 = 0;
  let over15 = 0;
  let over25 = 0;
  let over35 = 0;
  let bttsYes = 0;
  const scores = [];

  for (const cell of matrix.cells) {
    const probability = cell.probability / matrix.totalMass;
    if (cell.homeGoals > cell.awayGoals) homeWin += probability;
    else if (cell.homeGoals === cell.awayGoals) draw += probability;
    else awayWin += probability;

    const total = cell.homeGoals + cell.awayGoals;
    if (total >= 1) over05 += probability;
    if (total >= 2) over15 += probability;
    if (total >= 3) over25 += probability;
    if (total >= 4) over35 += probability;
    if (cell.homeGoals >= 1 && cell.awayGoals >= 1) bttsYes += probability;

    scores.push({
      score: `${cell.homeGoals}-${cell.awayGoals}`,
      homeGoals: cell.homeGoals,
      awayGoals: cell.awayGoals,
      probability
    });
  }

  scores.sort((a, b) => b.probability - a.probability);

  const markets = {
    homeWin,
    draw,
    awayWin,
    doubleChance1X: homeWin + draw,
    doubleChance12: homeWin + awayWin,
    doubleChanceX2: draw + awayWin,
    over05,
    under05: 1 - over05,
    over15,
    under15: 1 - over15,
    over25,
    under25: 1 - over25,
    over35,
    under35: 1 - over35,
    bttsYes,
    bttsNo: 1 - bttsYes
  };

  return { markets, topScores: scores.slice(0, 3) };
}

export function runManualAnalysis(input = {}) {
  const home = String(input.home ?? "").trim();
  const away = String(input.away ?? "").trim();
  const league = normalizeLeague(input.league);
  const sample = Number(input.sample);
  const homeFor = Number(input.homeFor);
  const homeAgainst = Number(input.homeAgainst);
  const awayFor = Number(input.awayFor);
  const awayAgainst = Number(input.awayAgainst);

  const numericInputs = [homeFor, homeAgainst, awayFor, awayAgainst, sample];
  const outOfRange =
    [homeFor, homeAgainst, awayFor, awayAgainst].some((value) => value < 0 || value > MAX_GOALS_INPUT) ||
    sample < MIN_SAMPLE_INPUT ||
    sample > MAX_SAMPLE_INPUT;

  if (
    !home ||
    !away ||
    normalizeName(home) === normalizeName(away) ||
    numericInputs.some((value) => !Number.isFinite(value)) ||
    outOfRange
  ) {
    throw new Error(
      "Revisa nombres, promedios (0–8) y muestra (1–30). Los equipos deben ser distintos."
    );
  }

  const { lambdaHome, lambdaAway } = estimateExpectedGoals({
    homeFor,
    homeAgainst,
    awayFor,
    awayAgainst,
    sample
  });

  const matrix = buildScoreMatrix(lambdaHome, lambdaAway);
  const { markets, topScores } = summarizeScoreMatrix(matrix);

  const best = [
    { label: "Victoria local", probability: markets.homeWin },
    { label: "Empate", probability: markets.draw },
    { label: "Victoria visitante", probability: markets.awayWin }
  ].sort((a, b) => b.probability - a.probability)[0];

  return {
    home,
    away,
    league,
    sample,
    lambdaHome,
    lambdaAway,
    markets,
    topScores,
    best,
    maxGoals: matrix.maxGoals,
    residualMass: matrix.residualMass
  };
}
