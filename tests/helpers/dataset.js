/**
 * Utilidades compartidas por la suite de pruebas.
 * Genera datasets deterministas en memoria: no se escribe nada en disco ni se
 * consulta ninguna fuente externa.
 */

export const LEAGUE = 39;
export const SEASON = 2024;

/**
 * Registro sintético por defecto: ningún dato de prueba se etiqueta como REAL
 * salvo que el test lo pida explícitamente con `makeRealMatch`.
 */
export function makeMatch({
  id,
  leagueId = LEAGUE,
  season = SEASON,
  date,
  homeTeamId,
  homeTeamName = "",
  awayTeamId,
  awayTeamName = "",
  homeGoals,
  awayGoals,
  status = "FT",
  dataSource = "SYNTHETIC_TEST_FIXTURE",
  fetchedAt = "2025-01-01T00:00:00.000Z"
}) {
  return {
    fixtureId: id,
    leagueId,
    season,
    date,
    homeTeamId,
    homeTeamName,
    awayTeamId,
    awayTeamName,
    homeGoals,
    awayGoals,
    status,
    dataSource,
    fetchedAt
  };
}

/** Igual que makeMatch pero etiquetado como dato real, solo cuando el test lo necesita. */
export function makeRealMatch(options = {}) {
  return makeMatch({ dataSource: "REAL", ...options });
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
 * Cada jornada ocupa tres días (dos partidos por día) para que ningún equipo
 * juegue dos veces el mismo día, como en un calendario real.
 * `dataSource` es sintético por defecto; los tests que simulan una temporada
 * real deben pasar `dataSource: "REAL"` de forma explícita.
 */
export function buildLeagueDataset({ rounds = 20, seed = 42, dataSource = "SYNTHETIC_TEST_FIXTURE" } = {}) {
  const random = createRandom(seed);
  const days = [
    [
      [1, 2],
      [3, 4]
    ],
    [
      [1, 3],
      [2, 4]
    ],
    [
      [1, 4],
      [2, 3]
    ]
  ];
  const records = [];
  const firstDay = Date.UTC(2024, 5, 1);
  let id = 1;

  for (let round = 0; round < rounds; round += 1) {
    for (let group = 0; group < days.length; group += 1) {
      const date = new Date(firstDay + (round * days.length + group) * 86400000).toISOString();
      for (const [homeTeamId, awayTeamId] of days[group]) {
        records.push(
          makeMatch({
            id: id++,
            date,
            homeTeamId,
            awayTeamId,
            homeGoals: randomGoals(random),
            awayGoals: randomGoals(random),
            dataSource
          })
        );
      }
    }
  }

  const lastDay = firstDay + (rounds * days.length - 1) * 86400000;
  const referenceDate = new Date(lastDay + 2 * 86400000).toISOString();

  return { records, teamIds: [1, 2, 3, 4], referenceDate };
}

/** Historial mínimo para que Dixon-Coles salga de la muestra insuficiente. */
export function buildTeamHistory({ count = 12, goalsFor = 1, goalsAgainst = 1 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    date: `2024-${String((index % 12) + 1).padStart(2, "0")}-10T12:00:00.000Z`,
    goalsFor,
    goalsAgainst
  }));
}
