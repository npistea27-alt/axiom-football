/**
 * Conversión entre hora local de una zona IANA y UTC, sin dependencias.
 * La referencia del informe debe ser el kickoff real: si se usa medianoche o
 * el final del día, un partido ya jugado puede colarse como histórico.
 */

export const DEFAULT_TIME_ZONE = "America/Bogota";

export const TIME_ZONES = Object.freeze([
  { id: "America/Bogota", label: "Colombia (America/Bogota)" },
  { id: "Europe/London", label: "Reino Unido (Europe/London)" },
  { id: "Europe/Madrid", label: "España (Europe/Madrid)" },
  { id: "America/New_York", label: "Nueva York (America/New_York)" },
  { id: "America/Mexico_City", label: "México (America/Mexico_City)" },
  { id: "America/Argentina/Buenos_Aires", label: "Argentina (America/Argentina/Buenos_Aires)" },
  { id: "America/Sao_Paulo", label: "Brasil (America/Sao_Paulo)" },
  { id: "UTC", label: "UTC" }
]);

export function isValidTimeZone(timeZone) {
  if (typeof timeZone !== "string" || timeZone.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Desfase de la zona respecto a UTC en un instante dado, en milisegundos. */
export function zoneOffsetMs(instantMs, timeZone) {
  if (!Number.isFinite(instantMs) || !isValidTimeZone(timeZone)) return null;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
  const parts = {};
  for (const part of formatter.formatToParts(new Date(instantMs))) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour) % 24,
    Number(parts.minute),
    Number(parts.second)
  );
  if (!Number.isFinite(asUtc)) return null;
  return asUtc - instantMs;
}

/**
 * `date` = YYYY-MM-DD, `time` = HH:mm en la zona indicada → ISO UTC.
 * Devuelve null si falta algún dato o la zona no existe.
 */
export function zonedDateTimeToUtc({ date, time = "00:00", timeZone = DEFAULT_TIME_ZONE } = {}) {
  if (!isValidTimeZone(timeZone)) return null;
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date ?? "").trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(String(time ?? "").trim());
  if (!dateMatch || !timeMatch) return null;

  const [, year, month, day] = dateMatch.map(Number);
  const [, hour, minute] = timeMatch.map(Number);
  if (hour > 23 || minute > 59) return null;

  const naive = Date.UTC(year, month - 1, day, hour, minute);
  if (!Number.isFinite(naive)) return null;

  const firstPass = naive - zoneOffsetMs(naive, timeZone);
  const secondPass = naive - zoneOffsetMs(firstPass, timeZone);
  return new Date(secondPass).toISOString();
}

/** Etiquetas legibles de un instante en su zona y en UTC. */
export function describeInstant(iso, timeZone = DEFAULT_TIME_ZONE) {
  const instantMs = new Date(iso).getTime();
  if (!Number.isFinite(instantMs) || !isValidTimeZone(timeZone)) return null;
  const local = new Intl.DateTimeFormat("es-ES", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(instantMs));
  const utc = new Date(instantMs).toISOString().slice(0, 16).replace("T", " ");
  return { zoneLabel: `${local} (${timeZone})`, utcLabel: `${utc} UTC`, iso: new Date(instantMs).toISOString() };
}
