/**
 * AXIOM FOOTBALL — Manifiestos y checksums de ingesta.
 *
 * Cada temporada descargada se resume en un manifiesto reproducible: conteos,
 * rango de fechas, paginas, solicitudes y un SHA-256 del contenido. El checksum
 * ignora timestamps de ingesta y orden de llegada, de modo que dos descargas
 * de los mismos partidos producen el mismo valor.
 */

export const MANIFEST_SCHEMA_VERSION = 1;
export const INTEGRITY_VERSION = "integrity-v1";

/** Campos que definen el contenido de un partido para el checksum. */
export const CHECKSUM_FIELDS = Object.freeze([
  "fixtureId",
  "leagueId",
  "season",
  "date",
  "status",
  "homeTeamId",
  "awayTeamId",
  "homeGoals",
  "awayGoals"
]);

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Huella estable de un partido: solo contenido, sin procedencia ni orden. */
export function recordFingerprint(record) {
  const picked = {};
  for (const field of CHECKSUM_FIELDS) {
    picked[field] = record?.[field] ?? null;
  }
  if (record?.stats) picked.stats = record.stats;
  if (Array.isArray(record?.players) && record.players.length > 0) {
    picked.players = [...record.players].sort((a, b) => String(a.playerId).localeCompare(String(b.playerId)));
  }
  return canonicalize(picked);
}

async function sha256Hex(text) {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle) {
    throw new Error("Web Crypto no disponible: no se puede calcular el checksum.");
  }
  const bytes = new TextEncoder().encode(text);
  const digest = await cryptoApi.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** SHA-256 de los partidos, independiente del orden de llegada. */
export async function computeDatasetChecksum(records) {
  const list = Array.isArray(records) ? records : [];
  const payload = list.map(recordFingerprint).sort().join("\n");
  return `sha256:${await sha256Hex(payload)}`;
}

function coverageOf(records) {
  const coverage = { FT: 0, AET: 0, PEN: 0 };
  for (const record of records) {
    const status = String(record.status || "").toUpperCase();
    if (status in coverage) coverage[status] += 1;
  }
  return coverage;
}

function kickoffRange(records) {
  const times = records
    .map((record) => new Date(record.date).getTime())
    .filter((ms) => Number.isFinite(ms))
    .sort((a, b) => a - b);
  if (times.length === 0) return { firstKickoff: null, lastKickoff: null };
  return { firstKickoff: new Date(times[0]).toISOString(), lastKickoff: new Date(times[times.length - 1]).toISOString() };
}

export async function buildManifest({
  leagueId,
  season,
  records,
  pages = null,
  requestsUsed = null,
  validatorVersion = INTEGRITY_VERSION,
  integrity = null,
  now = new Date().toISOString()
} = {}) {
  const list = Array.isArray(records) ? records : [];
  const league = Number(leagueId);
  const year = Number(season);
  if (!Number.isInteger(league) || league <= 0) {
    throw new Error("leagueId es obligatorio para el manifiesto.");
  }
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error("season es obligatoria para el manifiesto.");
  }

  const { firstKickoff, lastKickoff } = kickoffRange(list);
  const sources = new Set(list.map((record) => record.dataSource ?? record.source));

  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    leagueId: league,
    season: year,
    status: list.length === 0 ? "EMPTY" : integrity && integrity.ok === false ? "PARTIAL" : "COMPLETE",
    fixtures: list.length,
    pages,
    requestsUsed,
    firstKickoff,
    lastKickoff,
    checksum: await computeDatasetChecksum(list),
    validatorVersion,
    coverage: coverageOf(list),
    sources: [...sources].sort(),
    integrity: integrity
      ? {
          ok: Boolean(integrity.ok),
          incomplete: integrity.incompleteCount ?? 0,
          duplicates: integrity.duplicateCount ?? 0,
          duplicateMatches: integrity.duplicateMatches?.length ?? 0,
          teamConflicts: integrity.teamConflicts?.length ?? 0
        }
      : null,
    createdAt: now,
    updatedAt: now
  };
}

export function manifestKey(leagueId, season) {
  return `${Number(leagueId)}:${Number(season)}`;
}

/** Verifica que el manifiesto describe realmente a los registros. */
export async function verifyManifest(records, manifest) {
  const list = Array.isArray(records) ? records : [];
  const issues = [];

  if (!manifest || typeof manifest !== "object") {
    return { ok: false, issues: ["Manifiesto ausente."], checksum: null };
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    issues.push(`schemaVersion no soportada: ${manifest.schemaVersion}.`);
  }

  const checksum = await computeDatasetChecksum(list);
  if (checksum !== manifest.checksum) {
    issues.push("El checksum no coincide con los registros.");
  }
  if (Number(manifest.fixtures) !== list.length) {
    issues.push(`fixtures declarados ${manifest.fixtures} != ${list.length} registros.`);
  }

  for (const record of list) {
    if (Number(record.leagueId) !== Number(manifest.leagueId)) {
      issues.push(`Registro ${record.fixtureId} de otra liga.`);
      break;
    }
    if (Number(record.season) !== Number(manifest.season)) {
      issues.push(`Registro ${record.fixtureId} de otra temporada.`);
      break;
    }
  }

  const { firstKickoff, lastKickoff } = kickoffRange(list);
  if (manifest.firstKickoff !== firstKickoff || manifest.lastKickoff !== lastKickoff) {
    issues.push("El rango de fechas no coincide con los registros.");
  }

  return { ok: issues.length === 0, issues, checksum };
}

/**
 * Fusion idempotente por fixtureId. Solo cuenta como actualizado el partido
 * cuyo contenido cambió; el resto se conserva.
 */
export function mergeSeasonRecords(existing, incoming) {
  const base = Array.isArray(existing) ? existing : [];
  const next = Array.isArray(incoming) ? incoming : [];
  const byId = new Map();

  for (const record of base) {
    byId.set(String(record.fixtureId), record);
  }

  let added = 0;
  let updated = 0;
  let unchanged = 0;

  for (const record of next) {
    const key = String(record.fixtureId);
    const previous = byId.get(key);
    if (!previous) {
      byId.set(key, record);
      added += 1;
    } else if (recordFingerprint(previous) !== recordFingerprint(record)) {
      byId.set(key, record);
      updated += 1;
    } else {
      unchanged += 1;
    }
  }

  const records = [...byId.values()].sort((a, b) => {
    const diff = new Date(a.date).getTime() - new Date(b.date).getTime();
    return diff !== 0 ? diff : Number(a.fixtureId) - Number(b.fixtureId);
  });

  return { records, added, updated, unchanged };
}
