/**
 * Exportación del informe a texto: mismo contenido que la interfaz, sin
 * inventar datos. Sirve para guardar la evidencia (procedencia, muestra y
 * manifiesto) junto a las probabilidades.
 */

const defaultLeagueLabel = (id) => `Liga ${id}`;

/** Etiqueta única del informe de un partido ya jugado. No se traduce ni se abrevia. */
export const RETROSPECTIVE_LABEL = "INFORME RETROSPECTIVO — PARTIDO FINALIZADO";

/**
 * Etiqueta única de alcance: la usan la interfaz, el Markdown y el registro de
 * seguimiento. Nunca dice «todas» si la muestra es de una sola competición.
 */
export function reportScopeLabel(report, { leagueLabel = defaultLeagueLabel } = {}) {
  if (!report) return "Sin alcance";
  const scope = report.scope ?? {};
  const leagues = Array.isArray(scope.leagues) ? scope.leagues : [];
  const seasons = Array.isArray(scope.seasons) ? scope.seasons : [];
  const selected = report.leagueId ?? scope.leagueId ?? null;

  let competition;
  if (selected) competition = leagueLabel(selected);
  else if (leagues.length === 1) competition = leagueLabel(leagues[0]);
  else if (leagues.length > 1) competition = `${leagues.length} competiciones: ${leagues.map((id) => leagueLabel(id)).join(" · ")}`;
  else competition = "Competición sin identificar";

  const season = report.season ?? scope.season ?? null;
  let seasonLabel = null;
  if (season) seasonLabel = `temporada ${season}`;
  else if (seasons.length === 1) seasonLabel = `temporada ${seasons[0]}`;
  else if (seasons.length > 1) seasonLabel = `${seasons.length} temporadas: ${seasons.join(" · ")}`;

  return seasonLabel ? `${competition} · ${seasonLabel}` : competition;
}

/**
 * Resumen del partido histórico para cabeceras y exportaciones. Acepta tanto un
 * registro canónico (`homeTeamName`, `homeGoals`) como un objeto ya resumido.
 * Sin resultado final devuelve `result: null` en vez de inventarlo.
 */
export function retrospectiveSummary(historical) {
  if (!historical) return null;
  const home = String(historical.homeTeamName ?? historical.home?.name ?? "Local").trim();
  const away = String(historical.awayTeamName ?? historical.away?.name ?? "Visitante").trim();
  const homeGoals = Number.isFinite(historical.homeGoals) ? historical.homeGoals : null;
  const awayGoals = Number.isFinite(historical.awayGoals) ? historical.awayGoals : null;
  const day = String(historical.date ?? "").slice(0, 10);
  return {
    label: RETROSPECTIVE_LABEL,
    home,
    away,
    homeGoals,
    awayGoals,
    result: homeGoals !== null && awayGoals !== null ? `${home} ${homeGoals}–${awayGoals} ${away}` : null,
    day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null,
    kickoffPrecision: historical.kickoffPrecision === "time" ? "time" : "date"
  };
}

function pct(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : "—";
}

function odds(value) {
  return Number.isFinite(value) && value > 0 ? value.toFixed(2) : "—";
}

function teamLine(team) {
  if (!team) return "| — | — | — | — | — |";
  const played = team.played ?? team.matches ?? 0;
  const record = `${team.wins ?? 0}-${team.draws ?? 0}-${team.losses ?? 0}`;
  const goals = `${Number(team.goalsFor ?? 0).toFixed(2)} / ${Number(team.goalsAgainst ?? 0).toFixed(2)}`;
  const leagues = Array.isArray(team.competitions) && team.competitions.length > 0 ? team.competitions.join(", ") : "—";
  return `| ${team.name} | ${played} | ${record} | ${goals} | ${leagues} |`;
}

export function reportToMarkdown(report, { generatedAt = new Date().toISOString(), competition = null, historical = null } = {}) {
  if (!report) return "";
  const lines = [];
  const trace = report.traceability ?? {};
  const records = trace.records ?? {};
  const manifest = trace.manifest;
  const retro = retrospectiveSummary(historical);

  lines.push(`# AXIOM · ${report.teams.home.name} vs ${report.teams.away.name}`);
  lines.push("");

  // La etiqueta va antes que cualquier otra línea: un informe de un partido ya
  // jugado no puede circular como si fuera una predicción previa.
  if (retro) {
    lines.push(`> **${RETROSPECTIVE_LABEL}**`);
    lines.push(">");
    lines.push(`> Partido: ${retro.home} vs ${retro.away}${retro.day ? ` · ${retro.day}` : ""}`);
    lines.push(`> Resultado real: ${retro.result ?? "no disponible en los históricos"}`);
    lines.push(`> ${retro.kickoffPrecision === "time" ? "Hora del partido según la fuente" : "Hora no disponible en la fuente"}`);
    lines.push(">");
    lines.push("> Las probabilidades usan solo datos anteriores al kickoff. El resultado se muestra como comprobación, no como recomendación.");
    lines.push("");
  }
  lines.push(`- Generado: ${generatedAt}`);
  lines.push(`- Competición: ${competition ?? reportScopeLabel(report)}`);
  const reference = report.reference ?? {};
  if (retro && retro.kickoffPrecision !== "time") {
    lines.push(`- Kickoff: ${retro.day ?? String(report.referenceDate ?? "").slice(0, 10)} · hora no disponible en la fuente (referencia de cálculo ${reference.utcLabel ?? report.referenceDate})`);
  } else {
    lines.push(`- Kickoff: ${reference.zoneLabel ? `${reference.zoneLabel} · ` : ""}${reference.utcLabel ?? report.referenceDate}`);
  }
  lines.push(`- Modelo: ${report.status ?? "NO_VALIDADO"} · Modo: ${trace.modeLabel ?? "sin etiqueta"}`);
  lines.push(`- Procedencia: ${report.provenance?.label ?? "no declarada"}`);
  lines.push(
    `- Registros: ${records.considered ?? 0} considerados · ${records.used ?? 0} usados · ${records.excluded ?? 0} excluidos (reales ${records.real ?? 0}, prueba ${records.test ?? 0})`
  );
  lines.push(
    manifest
      ? `- Manifiesto: ${manifest.leagueId}:${manifest.season} · ${manifest.fixtures ?? "?"} partidos · ${manifest.status ?? "—"} · ${manifest.checksum ?? "sin checksum"}`
      : "- Manifiesto: no disponible"
  );
  lines.push("");

  lines.push("## Muestra");
  lines.push("");
  lines.push("| Equipo | Partidos | V-E-D | GF / GC | Ligas de la muestra |");
  lines.push("| --- | --- | --- | --- | --- |");
  lines.push(teamLine(report.teams.home));
  lines.push(teamLine(report.teams.away));
  lines.push("");

  if (report.headToHead) {
    const h2h = report.headToHead;
    lines.push(
      `Enfrentamientos registrados: ${h2h.played ?? h2h.matches ?? 0} · ${h2h.homeWins ?? 0} del local · ${h2h.draws ?? 0} empates · ${h2h.awayWins ?? 0} del visitante.`
    );
    lines.push("");
  }

  if (report.blocked) {
    lines.push("## Informe bloqueado");
    lines.push("");
    lines.push("No se publican probabilidades con estos datos. Motivos:");
    lines.push("");
    for (const note of report.notes ?? []) lines.push(`- ${note}`);
    lines.push("");
    return lines.join("\n");
  }

  const families = Array.isArray(report.families) ? report.families : [];
  const withoutData = families.filter((family) => (family.available ?? family.summary?.available ?? 0) === 0).map((family) => family.label);

  for (const family of families) {
    const available = family.available ?? family.summary?.available ?? 0;
    const total = family.total ?? family.summary?.total ?? family.markets.length;
    if (available === 0) continue;
    lines.push(`## ${family.label} (${available}/${total} mercados con datos)`);
    lines.push("");
    lines.push("| Mercado | Selección | Probabilidad | Cuota justa | Devolución |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const market of family.markets) {
      if (!market.available) continue;
      for (const selection of market.probabilities) {
        const push = selection.push > 0 ? pct(selection.push) : "—";
        lines.push(`| ${market.label} | ${selection.label} | ${pct(selection.probability)} | ${odds(selection.fairOdds)} | ${push} |`);
      }
    }
    lines.push("");
  }

  if (withoutData.length > 0) {
    lines.push(`Familias sin datos suficientes: ${withoutData.join(", ")}.`);
    lines.push("");
  }

  if (Array.isArray(report.notes) && report.notes.length > 0) {
    lines.push("## Notas");
    lines.push("");
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("");
  }

  lines.push("---");
  lines.push("AXIOM no ejecuta apuestas. Probabilidades propias con modelo NO_VALIDADO: no son recomendaciones.");
  return lines.join("\n");
}
