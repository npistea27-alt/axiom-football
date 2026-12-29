/**
 * Utilidades compartidas por la suite de pruebas.
 * Genera datasets deterministas en memoria: no se escribe nada en disco ni se
 * consulta ninguna fuente externa.
 */

export const LEAGUE = 39;
export const SEASON = 2024;

export function makeMatch({
  id,
  leagueId = LEAGUE,
  season = SEASON,
  date,
  homeTeamId,
  awayTeamId,
  homeGoals,
  awayGoals,
  status = "FT",
  dataSource = "REAL",
  fetchedAt = "2025-01-01T00:00:00.000Z"
}) {
  return {
    fixtureId: id,
    leagueId,
    season,
    date,
    homeTeamId,
    awayTeamId,
    homeGoals,
    awayGoals,
    status,
    dataSource,
    fetchedAt
  };
}

/** Generador lineal congruencial: mismos números en cada ejecución. */
export function createRandom(seed = 42) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

export function randomGoals(random) {
  const value = random();
  if (value < 0.25) return 0;
  if (value < 0.6) return 1;
  if (value < 0.85) return 2;
  if (value < 0.96) return 3;
  return 4;
}

/**
 * Dataset de una sola liga con 4 equipos y 6 partidos por jornada.
 */
export function buildLeagueDataset({ rounds = 20, seed = 42 } = {}) {
  const random = createRandom(seed);
  const pairings = [
    [1, 2],
    [3, 4],
    [1, 3],
    [2, 4],
    [1, 4],
    [2, 3]
  ];
  const records = [];
  let id = 1;

  for (let round = 0; round < rounds; round += 1) {
    const day = String(round + 1).padStart(2, "0");
    for (const [homeTeamId, awayTeamId] of pairings) {
      records.push(
        makeMatch({
          id: id++,
          date: `2024-06-${day}T18:00:00.000Z`,
          homeTeamId,
          awayTeamId,
          homeGoals: randomGoals(random),
          awayGoals: randomGoals(random)
        })
      );
    }
  }

  return { records, teamIds: [1, 2, 3, 4], referenceDate: "2024-07-01T00:00:00.000Z" };
}

/** Historial mínimo para que Dixon-Coles salga de la muestra insuficiente. */
export function buildTeamHistory({ count = 12, goalsFor = 1, goalsAgainst = 1 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    date: `2024-${String((index % 12) + 1).padStart(2, "0")}-10T12:00:00.000Z`,
    goalsFor,
    goalsAgainst
  }));
}
