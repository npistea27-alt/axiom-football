/**
 * AXIOM FOOTBALL — Resolución de equipos por nombre o ID.
 *
 * Los históricos guardan el nombre tal cual lo entrega la fuente. El usuario
 * escribe como habla: sin tildes, en minúsculas, con el nombre a medias o con
 * una abreviatura. Este módulo normaliza ambos lados y resuelve por capas
 * (ID → nombre exacto → prefijo → subcadena → todas las palabras), de modo que
 * un nombre repetido se devuelve como ambiguo en vez de elegirse al azar.
 *
 * Sin DOM: se prueba en Node.
 */

/** Minúsculas, sin tildes, sin puntuación y con espacios simples. */
export function normalizeTeamText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Distancia de edición, para proponer alternativas cuando no hay ninguna coincidencia. */
export function editDistance(a, b) {
  const left = String(a ?? "");
  const right = String(b ?? "");
  if (left === right) return 0;
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

/**
 * Un ID de equipo válido es un entero positivo. Un nombre de equipo escrito en
 * el campo del ID no se convierte en equipo: se ignora, para no inventar
 * identidades a partir de un archivo mal mapeado.
 */
export function teamIdOf(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return null;
  const numeric = Number(text);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

/** Nombre visible de un equipo; si el histórico no lo trae, se identifica por su ID. */
export function teamDisplayName(id, name) {
  const clean = String(name ?? "").trim();
  return clean || `Equipo ${id}`;
}

/**
 * Índice de equipos presentes en el dataset, ordenado por nombre.
 * Un equipo con ID pero sin nombre sigue siendo seleccionable como «Equipo <ID>»:
 * antes desaparecía y el formulario decía que no existía ninguno.
 */
export function teamIndex(dataset) {
  const names = new Map();
  for (const record of Array.isArray(dataset) ? dataset : []) {
    for (const [rawId, rawName] of [
      [record?.homeTeamId, record?.homeTeamName],
      [record?.awayTeamId, record?.awayTeamName]
    ]) {
      const id = teamIdOf(rawId);
      if (id === null) continue;
      const name = String(rawName ?? "").trim();
      const current = names.get(id);
      if (current === undefined || (!current && name)) names.set(id, name);
    }
  }
  return [...names]
    .map(([id, name]) => {
      const display = teamDisplayName(id, name);
      return { id, name: display, normalized: normalizeTeamText(display) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Abreviaturas frecuentes en las fuentes: se expanden en los dos lados. */
const TOKEN_ALIASES = Object.freeze({
  utd: "united",
  nott: "nottingham",
  st: "saint",
  ath: "athletic",
  atletico: "athletic",
  int: "internazionale"
});

function expandToken(token) {
  return TOKEN_ALIASES[token] ?? token;
}

/** Una palabra encaja si es igual, o si una es prefijo de la otra ("man" ↔ "manchester"). */
function tokensMatch(nameTokens, queryTokens) {
  return queryTokens.map(expandToken).every((queryToken) =>
    nameTokens.map(expandToken).some(
      (nameToken) =>
        nameToken === queryToken ||
        (queryToken.length >= 2 && nameToken.startsWith(queryToken)) ||
        (nameToken.length >= 2 && queryToken.startsWith(nameToken))
    )
  );
}

/** Palabras normalizadas de un texto. */
export function tokenize(value) {
  return normalizeTeamText(value).split(" ").filter(Boolean);
}

/**
 * ¿Todas las palabras de la consulta encajan en el texto? Se usa para buscar
 * en la lista de partidos con el mismo criterio que el resolutor: alias,
 * prefijos («man» ↔ «manchester») y sin tildes.
 */
export function matchQueryTokens(text, query) {
  const queryTokens = Array.isArray(query) ? query : tokenize(query);
  if (queryTokens.length === 0) return true;
  const nameTokens = Array.isArray(text) ? text : tokenize(text);
  if (nameTokens.length === 0) return false;
  return tokensMatch(nameTokens, queryTokens);
}

function closestTeams(teams, query, limit) {
  return [...teams]
    .map((team) => ({ team, distance: editDistance(query, team.normalized) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .filter((entry) => entry.distance <= Math.max(3, Math.floor(query.length / 3)))
    .map((entry) => entry.team);
}

/**
 * Resuelve un equipo escrito por el usuario.
 * `reason`: empty | id | unknown-id | name | fuzzy | ambiguous | not-found.
 */
export function resolveTeam(value, dataset, { limit = 6 } = {}) {
  const text = String(value ?? "").trim();
  if (!text) return { id: null, candidates: [], suggestions: [], reason: "empty" };

  const teams = teamIndex(dataset);

  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0 && String(numeric) === text.replace(/^0+(?=\d)/, "")) {
    const known = teams.some((team) => team.id === numeric);
    return {
      id: numeric,
      candidates: [{ id: numeric, name: teams.find((team) => team.id === numeric)?.name ?? `ID ${numeric}` }],
      suggestions: [],
      reason: known ? "id" : "unknown-id"
    };
  }

  const query = normalizeTeamText(text);
  if (!query) return { id: null, candidates: [], suggestions: [], reason: "not-found" };

  const exact = teams.filter((team) => team.normalized === query);
  if (exact.length === 1) return { id: exact[0].id, candidates: exact, suggestions: [], reason: "name" };
  if (exact.length > 1) return { id: null, candidates: exact.slice(0, limit), suggestions: [], reason: "ambiguous" };

  const byPrefix = teams.filter(
    (team) => team.normalized.startsWith(query) || (team.normalized.length >= 3 && query.startsWith(team.normalized))
  );
  const bySubstring = byPrefix.length ? byPrefix : teams.filter((team) => team.normalized.includes(query));
  const tokens = query.split(" ").filter(Boolean);
  const byTokens = bySubstring.length ? bySubstring : teams.filter((team) => tokensMatch(team.normalized.split(" "), tokens));

  if (byTokens.length === 1) return { id: byTokens[0].id, candidates: byTokens, suggestions: [], reason: "fuzzy" };
  if (byTokens.length > 1) return { id: null, candidates: byTokens.slice(0, limit), suggestions: [], reason: "ambiguous" };

  return { id: null, candidates: [], suggestions: closestTeams(teams, query, limit), reason: "not-found" };
}
