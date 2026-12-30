const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];

const CONFIG = window.AXIOM_CONFIG || {};
const API_BASE = String(CONFIG.apiBaseUrl || "").trim().replace(/\/+$/, "");
const REFRESH_COOLDOWN_MS = Math.max(5, Number(CONFIG.refreshCooldownSeconds) || 30) * 1000;
const REQUEST_TIMEOUT_MS = Math.max(3000, Number(CONFIG.requestTimeoutMs) || 12000);

function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  return undefined;
}

const titles = {
  inicio: "Panel principal",
  partidos: "Partidos",
  mercados: "Mercados",
  clasificacion: "Clasificación",
  seguimiento: "Seguimiento",
  historial: "Historial",
  sistema: "Sistema"
};

const STATUS_LABELS = {
  NS: "Por jugar",
  TBD: "Por confirmar",
  "1H": "1T en vivo",
  HT: "Descanso",
  "2H": "2T en vivo",
  ET: "Prórroga",
  BT: "Descanso prórroga",
  P: "Penales",
  FT: "Finalizado",
  AET: "Final (prórroga)",
  PEN: "Final (penales)",
  PST: "Pospuesto",
  CANC: "Cancelado",
  ABD: "Suspendido",
  SUSP: "Interrumpido",
  INT: "Interrumpido"
};

let allFixtures = [];
let lastFixturesError = null;
let lastRefreshAt = 0;
let lastFixturesMeta = null;
let currentView = null;
let lastManualMarkets = null;

function showView(name, { historyMode = "push" } = {}) {
  if (!titles[name]) name = "inicio";
  if (name === currentView && historyMode === "none") return;
  currentView = name;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
  $$(".nav-item").forEach((b) => {
    const active = b.dataset.view === name;
    b.classList.toggle("active", active);
    if (active) {
      b.setAttribute("aria-current", "page");
      // En móvil la barra inferior se desplaza: la pestaña activa debe quedar a la vista.
      b.scrollIntoView({ block: "nearest", inline: "nearest" });
    } else {
      b.removeAttribute("aria-current");
    }
  });
  const pageTitle = titles[name] || "AXIOM FOOTBALL";
  $("#page-title").textContent = pageTitle;
  document.title = name === "inicio" ? "AXIOM FOOTBALL" : `${pageTitle} · AXIOM FOOTBALL`;
  if (historyMode === "push") history.pushState(null, "", `#${name}`);
  else if (historyMode === "replace") history.replaceState(null, "", `#${name}`);
  if (name === "seguimiento") renderBets();
  if (name === "historial") renderHistory();
  if (name === "sistema") renderSystemQualityPanel();
  if (typeof window.scrollTo === "function") window.scrollTo({ top: 0, behavior: "smooth" });
}

function viewFromHash() {
  const hash = location.hash.slice(1);
  return titles[hash] ? hash : "inicio";
}

window.addEventListener("popstate", () => showView(viewFromHash(), { historyMode: "none" }));
window.addEventListener("hashchange", () => showView(viewFromHash(), { historyMode: "none" }));

$("#main-nav").addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]");
  if (b) showView(b.dataset.view);
});
$$("[data-go]").forEach((b) => b.addEventListener("click", () => showView(b.dataset.go)));

$("#date-label").textContent = new Intl.DateTimeFormat("es-CO", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "America/Bogota"
}).format(new Date()).toUpperCase() + " · COLOMBIA";

const KEY = "axiom-football-user-records-v1";
const REPORT_LOG_KEY = "axiom-football-report-log-v1";

function makeRecordId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function readBets() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(parsed)) return [];
    let migrated = false;
    const normalized = parsed.map((item) => {
      if (item && typeof item === "object" && !item.id) {
        migrated = true;
        return { ...item, id: makeRecordId() };
      }
      return item;
    });
    if (migrated) saveBets(normalized);
    return normalized;
  } catch {
    return [];
  }
}

function saveBets(records) {
  try {
    localStorage.setItem(KEY, JSON.stringify(records));
    return true;
  } catch {
    showBetFeedback("No se pudo guardar en este navegador (almacenamiento lleno o bloqueado).", "error");
    return false;
  }
}

function showBetFeedback(message, tone = "ok") {
  const el = $("#bet-feedback");
  if (!el) return;
  el.textContent = message;
  el.className = `bet-feedback ${tone}`;
  el.hidden = !message;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function safeHttpUrl(url) {
  try {
    const parsed = new URL(String(url || ""));
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : "";
  } catch {
    return "";
  }
}

function normalizeText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function teamInitials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return String(name || "FC").slice(0, 3).toUpperCase();
}

function renderBets() {
  const data = readBets();
  const list = $("#bet-list");
  if (!list) return;
  list.innerHTML = data.length
    ? data.map((x) => {
        const stakeNum = x.stake ? Number(x.stake) : NaN;
        const stakeText = Number.isFinite(stakeNum) && stakeNum > 0
          ? ` · $${stakeNum.toLocaleString("es-CO")} COP`
          : "";
        return `<article class="record"><div><b>${esc(x.match)} — ${esc(x.selection)}</b><small>${esc(x.statusLabel)} · ${esc(x.mode)}${x.odds ? ` · Cuota ${esc(x.odds)}` : ""}${stakeText} · ${esc(new Date(x.created).toLocaleString("es-CO"))}</small>${x.notes ? `<small>${esc(x.notes)}</small>` : ""}</div><button type="button" data-delete-id="${esc(x.id)}" aria-label="Eliminar registro">Eliminar</button></article>`;
      }).join("")
    : `<div class="empty-state"><h3>Aún no hay registros</h3><p>Las selecciones que registres aparecerán aquí.</p></div>`;

  $$("[data-delete-id]", list).forEach((b) => {
    b.addEventListener("click", () => {
      const targetId = b.dataset.deleteId;
      const next = readBets().filter((item) => item.id !== targetId);
      if (saveBets(next)) {
        renderBets();
        renderHistory();
        showBetFeedback("Registro eliminado de este dispositivo.", "ok");
      }
    });
  });
}

$("#bet-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.currentTarget);
  const status = String(f.get("status") || "elegida");
  const statusLabel = {
    elegida: "Elegida por mí",
    confirmada: "Apuesta confirmada por mí",
    no_aposte: "No aposté"
  }[status] || "Elegida por mí";

  const next = readBets();
  next.unshift({
    id: makeRecordId(),
    match: String(f.get("match") || "").trim(),
    selection: String(f.get("selection") || "").trim(),
    status,
    statusLabel,
    mode: String(f.get("mode") || "Individual"),
    odds: String(f.get("odds") || "").trim(),
    stake: String(f.get("stake") || "").trim(),
    notes: String(f.get("notes") || "").trim(),
    created: new Date().toISOString()
  });

  if (saveBets(next)) {
    e.currentTarget.reset();
    renderBets();
    renderHistory();
    showBetFeedback("Registro guardado localmente en este dispositivo.", "ok");
  }
});

const exportBtn = $("#export-bets-btn");
if (exportBtn) {
  exportBtn.addEventListener("click", () => {
    const data = readBets();
    if (!data.length) {
      showBetFeedback("No hay registros todavía para exportar.", "warn");
      return;
    }
    const payload = JSON.stringify({
      app: "AXIOM FOOTBALL",
      exportedAt: new Date().toISOString(),
      count: data.length,
      records: data
    }, null, 2);
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
    link.href = url;
    link.download = `axiom-seguimiento-${day}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showBetFeedback(`Respaldo exportado (${data.length} registros).`, "ok");
  });
}

function renderHistory() {
  const a = readBets();
  $("#h-count").textContent = a.length;
  $("#h-confirmed").textContent = a.filter((x) => x.status === "confirmada").length;
  renderReportLog();
}

function readReportLog() {
  try {
    const parsed = JSON.parse(localStorage.getItem(REPORT_LOG_KEY) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeReportLog(list) {
  try {
    localStorage.setItem(REPORT_LOG_KEY, JSON.stringify(list));
    return true;
  } catch {
    setMatchReportStatus("No se pudo guardar el informe en este navegador.", "warning");
    return false;
  }
}

function saveMatchReport() {
  const logApi = window.AXIOM_REPORT_LOG;
  if (!lastMatchReport || !logApi?.snapshotFromReport) {
    setMatchReportStatus("Genera un informe antes de guardarlo.", "warning");
    return;
  }
  const snapshot = logApi.snapshotFromReport(reportWithSelection(lastMatchReport.report), {
    competition: lastMatchReport.competition,
    historical: historicalContext?.record ?? null
  });
  const next = logApi.appendSnapshot(readReportLog(), snapshot);
  if (!writeReportLog(next)) return;
  renderReportLog();
  setMatchReportStatus(
    `Informe guardado con ${snapshot.markets.length} mercados publicados y su procedencia.`,
    "ok"
  );
}

function deleteReportSnapshot(id) {
  const next = readReportLog().filter((entry) => entry?.id !== id);
  if (writeReportLog(next)) {
    renderReportLog();
    renderSavedSnapshot(null);
  }
}

function renderReportLog() {
  const list = readReportLog();
  const summary = window.AXIOM_REPORT_LOG?.summarizeSnapshots?.(list) ?? { total: list.length, families: [] };
  const count = $("#h-reports");
  if (count) count.textContent = summary.total;
  const tag = $("#h-reports-tag");
  if (tag) {
    tag.textContent = summary.total ? `${summary.total} · ${summary.families.length} familias` : "SIN INFORMES";
    tag.className = summary.total ? "tag neutral" : "tag neutral";
  }
  const container = $("#report-log-list");
  if (!container) return;
  if (list.length === 0) {
    container.innerHTML = '<p class="subtle tiny">Aún no has guardado informes. Genera uno en Partidos y pulsa «Guardar informe».</p>';
    return;
  }
  container.innerHTML = list
    .map((entry) => {
      const checksum = entry.manifest?.checksum ? entry.manifest.checksum.slice(0, 16) : "sin manifiesto";
      const kickoff = entry.retrospective?.day
        ? `partido ${entry.retrospective.day} (hora no disponible)`
        : entry.kickoff ? String(entry.kickoff).replace("T", " ").slice(0, 16) : "—";
      const families = [...new Set((entry.markets ?? []).map((market) => market.familyId))].join(" · ") || "sin mercados";
      return `<article class="record">
        <div>
          <b>${esc(entry.teams?.home?.name ?? "—")} vs ${esc(entry.teams?.away?.name ?? "—")}</b>${entry.retrospective ? ' <span class="tag warning">RETROSPECTIVO</span>' : ""}
          <small>${esc(entry.competition ?? `Liga ${entry.leagueId ?? "?"}`)} · kickoff ${esc(kickoff)} · ${entry.markets?.length ?? 0} mercados · ${esc(families)}</small>
          <small>${esc(entry.provenance?.label ?? "sin procedencia")} · ${esc(checksum)} · guardado ${esc(String(entry.savedAt).slice(0, 16).replace("T", " "))}</small>
        </div>
        <div class="record-actions">
          <button type="button" data-report-log-view="${esc(entry.id)}" aria-label="Ver informe guardado">Ver</button>
          <button type="button" data-report-log-delete="${esc(entry.id)}" aria-label="Quitar informe">Quitar</button>
        </div>
      </article>`;
    })
    .join("");
}

function setConnectionPill(text, tone = "") {
  const pill = $("#connection-pill");
  const label = $("#connection-text");
  if (!pill || !label) return;
  label.textContent = text;
  pill.className = tone ? `live-pill ${tone}` : "live-pill";
}

function setInicioNotice(title, text) {
  const t = $("#inicio-notice-title");
  const p = $("#inicio-notice-text");
  if (t) t.textContent = title;
  if (p) p.textContent = text;
}

function formatBogotaKickoff(isoDate) {
  const date = new Date(isoDate);
  if (!Number.isFinite(date.getTime())) return "Hora por confirmar";
  return new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "America/Bogota"
  }).format(date);
}

/** Fecha sin hora: la fuente solo publica el día. */
function formatDayLabel(isoDate) {
  const date = new Date(isoDate);
  if (!Number.isFinite(date.getTime())) return "Fecha por confirmar";
  return new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "America/Bogota"
  }).format(date);
}

/**
 * Kickoff de un histórico. La hora solo se muestra si la fuente la publica:
 * con `kickoffPrecision !== "time"` el mediodía UTC es una referencia interna,
 * no la hora real del partido.
 */
function historicalKickoffLabel(record) {
  if (record?.kickoffPrecision === "time") return formatBogotaKickoff(record?.date);
  return `${formatDayLabel(record?.date)} · Hora no disponible en la fuente`;
}

function statusBadgeClass(code) {
  if (["1H", "HT", "2H", "ET", "BT", "P"].includes(code)) return "live";
  if (["PST", "CANC", "ABD", "SUSP", "INT"].includes(code)) return "warn";
  if (["FT", "AET", "PEN"].includes(code)) return "done";
  return "neutral";
}

function renderCoverage(fixtures) {
  const counts = new Map();
  fixtures.forEach((f) => {
    const id = String(f.leagueId || "");
    counts.set(id, (counts.get(id) || 0) + 1);
  });

  $$("#coverage-list li[data-league-id]").forEach((li) => {
    const ids = li.dataset.leagueId.split(",").map((s) => s.trim());
    const total = ids.reduce((acc, id) => acc + (counts.get(id) || 0), 0);
    const badge = li.querySelector("b");
    if (!badge) return;
    if (!API_BASE) {
      badge.textContent = "Pendiente";
      badge.className = "pending";
      return;
    }
    badge.textContent = total > 0 ? `${total} partido${total === 1 ? "" : "s"}` : "0 hoy (24h)";
    badge.className = total > 0 ? "active-count" : "muted-count";
  });
}

function setMetric(selector, value) {
  const el = $(selector);
  if (el) el.textContent = String(value);
}

function updateDashboardMetrics(fixtures = allFixtures) {
  if (!API_BASE) return;

  const engine = window.AXIOM_ANALYTICS;
  if (!engine || typeof engine.summarizeDashboardMetrics !== "function") {
    setMetric("#m-analyses", "—");
    setMetric("#m-pending", "—");
    setMetric("#m-approved", "—");
    return;
  }

  const summary = engine.summarizeDashboardMetrics(fixtures, {
    dataset: readHistoricalDataset(),
    minSample: Number(engine.MIN_SAMPLE_MATCHES) || undefined
  });

  setMetric("#m-analyses", summary.analyzable);
  setMetric("#m-pending", summary.pendingReview);
  setMetric("#m-approved", summary.approved);
}

function renderRadar(fixtures, meta) {
  const tag = $("#radar-tag");
  const body = $("#radar-body");
  if (!tag || !body) return;

  if (!fixtures.length) {
    tag.textContent = meta ? "SIN PARTIDOS 24H" : "SIN DATOS EN VIVO";
    body.className = "radar-empty";
    body.innerHTML = `<div class="radar-ring"><span>AX</span></div><div><b>${meta ? "No hay partidos en las ligas seguidas" : "Radar en espera de datos"}</b><p>${meta ? "No se detectaron encuentros en las próximas 24 horas para las 9 competiciones configuradas." : "Ordenará partidos por calidad de información y potencial estadístico, nunca por cuota alta."}</p></div>`;
    return;
  }

  tag.textContent = `${fixtures.length} EN VENTANA`;
  const nextUp = fixtures.slice(0, 4);
  body.className = "radar-list";
  body.innerHTML = nextUp.map((f) => {
    const code = f.status || "NS";
    const statusLabel = STATUS_LABELS[code] || code;
    return `<div class="radar-item"><div><b>${esc(f.home?.name)} vs ${esc(f.away?.name)}</b><small>${esc(f.league)} · ${esc(formatBogotaKickoff(f.date))}</small></div><span class="tag ${statusBadgeClass(code)}">${esc(statusLabel)}</span></div>`;
  }).join("");
}

function renderFixturesList(fixtures, { query = "", selectedComp = "" } = {}) {
  const container = $("#fixtures-list");
  if (!container) return;

  if (fixtures.length) {
    renderFixtureCards(container, fixtures);
    return;
  }

  // Los históricos no se listan aquí: esta sección es solo para encuentros
  // próximos y los jugados viven en «Históricos importados».
  const dataset = readHistoricalDataset();
  const realRecords = dataset.filter((record) => record.dataSource === "REAL");
  if (dataset.length > 0 && realRecords.length === 0) {
    container.className = "empty-state large";
    container.innerHTML = `<div class="empty-icon">◷</div><h3>Históricos de prueba: no sirven para el informe</h3><p>Hay ${dataset.length} partido${dataset.length === 1 ? "" : "s"} guardado${dataset.length === 1 ? "" : "s"}, pero ${dataset.length === 1 ? "está marcado" : "están marcados"} como datos de prueba (sintéticos). El informe solo se calcula con históricos reales: importa un archivo de API-Football y vuelve a intentarlo.</p>`;
    return;
  }

  container.className = "empty-state large";
  if (!API_BASE) {
    container.innerHTML = `<div class="empty-icon">◷</div><h3>Esperando conexión al Worker</h3><p>Configura <code>apiBaseUrl</code> en <code>config.js</code> con la URL de tu Cloudflare Worker para cargar los partidos verificados de las próximas 24 horas en horario de Colombia. Mientras tanto puedes importar históricos en Sistema → Importación manual de históricos y analizarlos desde «Históricos importados».</p><button class="secondary-btn" type="button" data-go-inline="sistema">Ver estado de conexión</button>`;
    const btn = container.querySelector("[data-go-inline]");
    if (btn) btn.addEventListener("click", () => showView("sistema"));
    return;
  }
  if (lastFixturesError) {
    container.innerHTML = `<div class="empty-icon">◷</div><h3>Calendario no disponible</h3><p>El Worker no devolvió encuentros (ver el aviso de conexión arriba). Los partidos analizables ahora mismo son los de «Históricos importados».</p><button class="secondary-btn" type="button" data-scroll-historical>Ver históricos</button>`;
    container.querySelector("[data-scroll-historical]")?.addEventListener("click", () => {
      $("#historical-matches-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return;
  }
  container.innerHTML = `<div class="empty-icon">◷</div><h3>Sin partidos para este filtro</h3><p>No hay encuentros en las próximas 24 horas que coincidan con tu búsqueda o competición seleccionada. Importa históricos en Sistema → Importación manual de históricos para analizar un partido con datos locales.</p>`;
}

function renderFixtureCards(container, fixtures) {
  const groups = new Map();
  fixtures.forEach((f) => {
    const league = f.league || (f.leagueId != null ? leagueName(f.leagueId) : "Otra competición");
    if (!groups.has(league)) groups.set(league, []);
    groups.get(league).push(f);
  });

  container.className = "fixtures-groups";
  container.innerHTML = [...groups.entries()].map(([league, items]) => `
    <div class="fixture-group">
      <div class="fixture-group-head"><h4>${esc(league)}</h4><span class="tag neutral">${items.length}</span></div>
      <div class="fixtures-grid">
        ${items.map((f) => {
          const code = f.status || "NS";
          const statusLabel = STATUS_LABELS[code] || code;
          const homeLogo = safeHttpUrl(f.home?.logo);
          const awayLogo = safeHttpUrl(f.away?.logo);
          const scoreText = (f.goals && Number.isFinite(f.goals.home) && Number.isFinite(f.goals.away))
            ? `${f.goals.home} – ${f.goals.away}`
            : "VS";
          return `
            <article class="fixture-card">
              <div class="fixture-meta">
                <span>${esc(formatBogotaKickoff(f.date))}</span>
                <span class="tag ${statusBadgeClass(code)}">${esc(statusLabel)}${f.elapsed ? ` ${esc(f.elapsed)}'` : ""}</span>
              </div>
              <div class="fixture-teams">
                <div class="fixture-team">
                  ${homeLogo ? `<img class="fixture-logo" src="${esc(homeLogo)}" alt="" loading="lazy">` : ""}
                  <span class="fixture-fallback"${homeLogo ? " hidden" : ""}>${esc(teamInitials(f.home?.name))}</span>
                  <span class="fixture-name">${esc(f.home?.name)}</span>
                </div>
                <span class="fixture-score">${esc(scoreText)}</span>
                <div class="fixture-team away">
                  <span class="fixture-name">${esc(f.away?.name)}</span>
                  ${awayLogo ? `<img class="fixture-logo" src="${esc(awayLogo)}" alt="" loading="lazy">` : ""}
                  <span class="fixture-fallback"${awayLogo ? " hidden" : ""}>${esc(teamInitials(f.away?.name))}</span>
                </div>
              </div>
              <div class="fixture-actions">
                <button class="secondary-btn analyze-fixture-btn" type="button" data-analyze-id="${esc(f.id)}">Analizar partido</button>
              </div>
            </article>
          `;
        }).join("")}
      </div>
    </div>
  `).join("");

  $$(".fixture-logo", container).forEach((img) => {
    img.addEventListener("error", () => {
      img.hidden = true;
      const fallback = img.nextElementSibling;
      if (fallback && fallback.classList.contains("fixture-fallback")) fallback.hidden = false;
    }, { once: true });
  });
}

function fixtureLeagueLabel(fixture) {
  return fixture.league || (fixture.leagueId != null ? leagueName(fixture.leagueId) : "");
}

function fixtureMatchesFilters(fixture, query, selectedComp) {
  const league = fixtureLeagueLabel(fixture);
  const matchesComp = !selectedComp || normalizeText(league) === selectedComp;
  if (!matchesComp) return false;
  if (!query) return true;
  const fields = [fixture.home?.name || "", fixture.away?.name || "", league, fixture.country || ""];
  const teams = window.AXIOM_TEAMS;
  const tokens = teams?.tokenize ? teams.tokenize(query) : query.split(" ").filter(Boolean);
  return fields.some((field) => (teams?.matchQueryTokens ? teams.matchQueryTokens(field, tokens) : normalizeText(field).includes(query)));
}

function filterFixtures() {
  const query = normalizeText($("#fixture-search")?.value || "");
  const selectedComp = normalizeText($("#competition-filter")?.value || "");

  const filtered = allFixtures.filter((f) => fixtureMatchesFilters(f, query, selectedComp));
  renderFixturesList(filtered, { query, selectedComp });
}

function updateSystemCard(health, fixturesMeta, errMessage) {
  const apiHeading = $("#sys-api-heading");
  const apiText = $("#sys-api-text");
  const statusTag = $("#sys-status-tag");

  if (!API_BASE) {
    if (statusTag) { statusTag.textContent = "SIN CONFIGURAR"; statusTag.className = "tag warning"; }
    return;
  }

  if (errMessage) {
    if (apiHeading) apiHeading.innerHTML = `<span class="warn-dot"></span> Con error temporal`;
    if (apiText) apiText.textContent = errMessage;
    if (statusTag) { statusTag.textContent = "DEGRADADO"; statusTag.className = "tag warning"; }
    return;
  }

  if (health && health.status === "online") {
    const ok = Boolean(health.apiKeyConfigured && health.cacheConfigured);
    if (apiHeading) apiHeading.innerHTML = `<span class="${ok ? "ok-dot" : "warn-dot"}"></span> ${ok ? "Worker conectado" : "Configuración incompleta"}`;
    const sourceSummary = fixturesMeta?.sources?.length
      ? ` Últimas fuentes: ${fixturesMeta.sources.map((s) => `${s.date} (${s.source})`).join(", ")}.`
      : "";
    if (apiText) {
      apiText.textContent = `API key: ${health.apiKeyConfigured ? "configurada" : "faltante"} · Caché KV: ${health.cacheConfigured ? "vinculada" : "faltante"}.${sourceSummary}`;
    }
    if (statusTag) {
      statusTag.textContent = ok ? "FIXTURES CONECTADOS" : "REVISAR WORKER";
      statusTag.className = ok ? "tag green-tag" : "tag warning";
    }
  }
}

function renderFixturesDiagnostic() {
  const el = $("#fixtures-diagnostic");
  if (!el) return;
  if (!lastFixturesError) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = `<div class="fixtures-diagnostic-body">
    <div><b>Calendario de próximos encuentros no disponible</b>
      <p>${esc(lastFixturesError.message)}</p>
      <p class="subtle tiny">Fuente configurada: <code>${esc(lastFixturesError.apiBase || "sin configurar")}</code> · Última comprobación: ${esc(lastFixturesError.at)} · No se muestran encuentros inventados: mientras el Worker no responda, los partidos analizables son los históricos importados.</p>
    </div>
    <button class="secondary-btn" type="button" data-retry-fixtures>Reintentar</button>
  </div>`;
  el.querySelector("[data-retry-fixtures]")?.addEventListener("click", () => loadData(true));
}

function setFixturesError(message) {
  lastFixturesError = message ? { message, apiBase: API_BASE, at: new Date().toLocaleString("es-CO") } : null;
  renderFixturesDiagnostic();
}

async function loadData(isManual = false) {
  if (!API_BASE) {
    setFixturesError("No hay URL de Worker configurada (config.js → apiBaseUrl).");
    renderCoverage([]);
    renderRadar([], null);
    renderFixturesList([]);
    updateSystemCard(null, null, null);
    return;
  }

  const now = Date.now();
  if (isManual && now - lastRefreshAt < REFRESH_COOLDOWN_MS) {
    const wait = Math.ceil((REFRESH_COOLDOWN_MS - (now - lastRefreshAt)) / 1000);
    setConnectionPill(`ESPERA ${wait}S`, "warn");
    return;
  }
  lastRefreshAt = now;
  setConnectionPill("ACTUALIZANDO…", "warn");

  let health = null;
  try {
    const hRes = await fetch(`${API_BASE}/api/health`, {
      method: "GET",
      signal: timeoutSignal(REQUEST_TIMEOUT_MS)
    });
    if (hRes.ok) health = await hRes.json();
  } catch {
    health = null;
  }

  try {
    const fRes = await fetch(`${API_BASE}/api/fixtures`, {
      method: "GET",
      signal: timeoutSignal(REQUEST_TIMEOUT_MS)
    });
    const body = await fRes.json().catch(() => ({}));

    if (!fRes.ok || !body.success) {
      const waitMsg = body.retryAfterSeconds ? ` Reintentar en ${body.retryAfterSeconds}s.` : "";
      const retainedNote = allFixtures.length > 0
        ? " Se mantienen en pantalla los partidos de la última carga válida."
        : "";
      const errMsg = `${body.error || `Error HTTP ${fRes.status}`}${waitMsg}${retainedNote}`;
      setConnectionPill(fRes.status === 429 ? "EN PAUSA (LÍMITE)" : "ERROR CONEXIÓN", "error");
      setFixturesError(`El Worker respondió HTTP ${fRes.status}: ${body.error || "sin detalle"}.${waitMsg}`);
      setInicioNotice("No se pudieron actualizar los partidos", errMsg);
      updateSystemCard(health, body.cache || null, errMsg);
      renderFixturesList(allFixtures);
      return;
    }

    allFixtures = Array.isArray(body.fixtures) ? body.fixtures : [];
    lastFixturesMeta = body.cache || null;

    const sources = lastFixturesMeta?.sources || [];
    const hasStale = sources.some((s) => String(s.source || "").startsWith("stale-cache"));
    const isPartial = Boolean(body.partial);

    $("#m-fixtures").textContent = String(allFixtures.length);
    const fNote = $("#m-fixtures-note");
    if (fNote) {
      fNote.textContent = isPartial
        ? "Ventana parcial (una fecha falló)"
        : hasStale
          ? "Datos desde caché de respaldo"
          : "Actualizado desde Worker AXIOM";
    }

    setConnectionPill(
      isPartial ? "DATOS PARCIALES" : hasStale ? "CACHÉ RESPALDO" : "WORKER ACTIVO",
      isPartial || hasStale ? "warn" : "online"
    );

    setInicioNotice(
      isPartial || hasStale ? "Conexión activa con advertencia de caché" : "Calendario conectado al Worker de Cloudflare",
      isPartial || hasStale
        ? "Se muestran los últimos datos válidos disponibles para proteger el límite diario de API-Football. Las estadísticas avanzadas, cuotas y T−30 siguen pendientes."
        : `${allFixtures.length} partidos detectados en las próximas 24 horas (hora Colombia). Las estadísticas avanzadas, cuotas multicasa y revisión T−30 siguen pendientes.`
    );

    setFixturesError(null);
    renderCoverage(allFixtures);
    updateDashboardMetrics(allFixtures);
    renderRadar(allFixtures, lastFixturesMeta);
    filterFixtures();
    updateSystemCard(health, lastFixturesMeta, null);
  } catch (caught) {
    const isTimeout = caught && (caught.name === "TimeoutError" || caught.name === "AbortError");
    const retainedNote = allFixtures.length > 0
      ? " Se mantienen en pantalla los partidos de la última carga válida."
      : "";
    const errMsg = isTimeout
      ? `La consulta al Worker superó el tiempo máximo (${Math.round(REQUEST_TIMEOUT_MS / 1000)}s).${retainedNote}`
      : `No fue posible contactar el Worker configurado. Verifica la URL en config.js y CORS.${retainedNote}`;
    setConnectionPill(isTimeout ? "TIMEOUT CONEXIÓN" : "OFFLINE / ERROR", "error");
    setFixturesError(errMsg);
    setInicioNotice(isTimeout ? "Tiempo de espera agotado" : "Error de conexión con el Worker", errMsg);
    updateSystemCard(health, null, errMsg);
  }
}

$("#refresh-btn").addEventListener("click", () => {
  const b = $("#refresh-btn");
  b.style.transform = "rotate(180deg)";
  setTimeout(() => { b.style.transform = ""; }, 250);
  loadData(true);
});

$("#fixture-search")?.addEventListener("input", filterFixtures);
$("#competition-filter")?.addEventListener("change", filterFixtures);
$("#report-competition")?.addEventListener("change", refreshMatchReportOptions);
$("#report-season")?.addEventListener("change", refreshMatchReportOptions);

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => {
      // Sin aviso, un precache roto parecía "sin service worker" y nadie se enteraba.
      console.warn("No se pudo registrar el service worker:", error?.message || error);
    });
  });
}

let installPrompt;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  installPrompt = e;
  $("#install-btn").hidden = false;
});
$("#install-btn").addEventListener("click", async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $("#install-btn").hidden = true;
});

const initial = location.hash.slice(1);
showView(titles[initial] ? initial : "inicio", { historyMode: "replace" });
renderHistory();
loadData(false);

/* ------------------------------------------------------------------ *
 * Arranque del motor: aviso, diagnóstico y reintento.
 * Un módulo que no se descarga deja la app navegable pero sin análisis;
 * el aviso lo dice sin exponer rutas con parámetros ni credenciales.
 * ------------------------------------------------------------------ */

function engineState() {
  return window.AXIOM_ENGINE_STATE ?? { status: "loading", attempts: 1, slow: false, failures: [] };
}

function engineFailureList(state) {
  const failures = Array.isArray(state.failures) ? state.failures : [];
  if (failures.length === 0) return "";
  const items = failures.slice(0, 3)
    .map((failure) => `<li><b>${esc(failure.label ?? "módulo")}</b> · <code>${esc(failure.module ?? "")}</code> · ${esc(failure.reason ?? "")}</li>`)
    .join("");
  const rest = failures.length > 3 ? `<li>y ${failures.length - 3} módulo${failures.length - 3 === 1 ? "" : "s"} más</li>` : "";
  return `<ul class="engine-failures">${items}${rest}</ul>`;
}

function renderEngineNotice(state = engineState()) {
  const el = $("#engine-notice");
  if (!el) return;
  if (state.status === "ready" || (state.status === "loading" && !state.slow)) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }

  const attempts = Number(state.attempts) || 1;
  if (state.status === "loading") {
    el.className = "engine-notice warning";
    el.innerHTML = `<div class="engine-notice-body"><b>El motor de análisis sigue cargando</b><p>Tarda más de lo normal. La navegación y tus datos siguen disponibles mientras termina.</p></div>`;
    el.hidden = false;
    return;
  }

  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  el.className = "engine-notice danger";
  el.innerHTML = `
    <div class="engine-notice-body">
      <b>El motor de análisis no está disponible</b>
      <p>La navegación, el seguimiento de apuestas y los datos ya guardados siguen funcionando. El informe de partido, los mercados, la importación y el panel de calidad necesitan el motor.</p>
      ${engineFailureList(state)}
      <details class="engine-diagnostic">
        <summary>Diagnóstico técnico</summary>
        <ul>
          <li>Versión del arranque: ${esc(String(state.version ?? "—"))}</li>
          <li>Intento: ${attempts}</li>
          <li>Último fallo: ${esc(String(state.finishedAt ?? "—"))}</li>
          <li>Conexión: ${online ? "en línea" : "sin conexión"}</li>
        </ul>
        <p class="subtle tiny">Solo se muestra el módulo y el motivo. Ninguna credencial ni dirección con parámetros.</p>
      </details>
    </div>
    <div class="engine-actions">
      <button type="button" class="secondary-btn" data-engine-retry>Reintentar carga</button>
      ${attempts >= 2 ? '<button type="button" class="secondary-btn" data-engine-reload>Recargar página</button>' : ""}
    </div>`;
  el.hidden = false;
}

/**
 * Reintento en caliente: vuelve a importar el arranque con un parámetro de
 * versión para que el navegador no reutilice el módulo fallido. No toca
 * IndexedDB ni localStorage, así que es seguro repetirlo.
 */
async function retryEngineLoad() {
  const previous = engineState();
  const attempt = (Number(previous.attempts) || 1) + 1;
  renderEngineNotice({ ...previous, status: "loading", slow: false, attempts: attempt });
  try {
    const module = await import(`./engine/bootstrap.js?retry=${attempt}`);
    await module.bootEngine({ retry: attempt, attempts: attempt });
  } catch (error) {
    const state = {
      status: "failed",
      attempts: attempt,
      slow: false,
      failures: [{
        module: "./engine/bootstrap.js",
        label: "arranque",
        reason: String(error && error.message ? error.message : error).slice(0, 160)
      }],
      version: 0,
      startedAt: null,
      finishedAt: new Date().toISOString()
    };
    window.AXIOM_ENGINE_STATE = state;
    renderEngineNotice(state);
  }
}

window.AXIOM_ENGINE_RETRY = retryEngineLoad;

$("#engine-notice")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-engine-retry]")) {
    retryEngineLoad();
    return;
  }
  if (event.target.closest("[data-engine-reload]")) location.reload();
});

function engineUnavailableMessage() {
  const state = engineState();
  if (state.status === "loading") {
    return "El motor de análisis se está cargando. Espera unos segundos y vuelve a intentarlo.";
  }
  return "El motor de análisis no está disponible. Revisa el aviso superior y pulsa «Reintentar carga».";
}

function runManualEngine(input) {
  const engine = window.AXIOM_ANALYTICS;
  if (!engine || typeof engine.runManualAnalysis !== "function") {
    throw new Error(engineUnavailableMessage());
  }
  return engine.runManualAnalysis(input);
}

function formatPct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

$("#manual-analysis-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const el = $("#manual-analysis-result");
  try {
    const r = runManualEngine(Object.fromEntries(new FormData(event.currentTarget).entries()));
    const m = r.markets;
    lastManualMarkets = m;
    const rows = [
      [`1 · ${r.home}`, m.homeWin],
      ["X · Empate", m.draw],
      [`2 · ${r.away}`, m.awayWin]
    ];
    el.innerHTML = `<article class="manual-result-card">
      <div class="panel-head"><div><div class="eyebrow">PROYECCIÓN ESTADÍSTICA</div><h3>${esc(r.home)} vs ${esc(r.away)}</h3><small>${esc(r.league || "Competición no especificada")} · ${r.sample} partidos por equipo</small></div><span class="tag warning">NO VALIDADO</span></div>
      <div class="manual-xg-grid"><div><small>Goles esperados local</small><b>${r.lambdaHome.toFixed(2)}</b></div><div><small>Goles esperados visitante</small><b>${r.lambdaAway.toFixed(2)}</b></div></div>
      <h4>Probabilidades 1X2</h4>
      <div class="manual-prob-list">${rows.map(([label, value]) => `<div><span>${esc(label)}</span><b>${formatPct(value)}</b></div>`).join("")}</div>
      <h4>Mercados de goles</h4>
      <div class="manual-prob-list">
        <div><span>Más de 2.5 goles</span><b>${formatPct(m.over25)}</b></div>
        <div><span>Menos de 2.5 goles</span><b>${formatPct(m.under25)}</b></div>
        <div><span>Ambos marcan</span><b>${formatPct(m.bttsYes)}</b></div>
      </div>
      <h4>Marcadores más probables</h4>
      <p>${r.topScores.map((x) => `<b>${esc(x.score)}</b> (${formatPct(x.probability)})`).join(" · ")}</p>
      <p class="subtle tiny">Masa de probabilidad normalizada sobre ${(r.maxGoals + 1) ** 2} marcadores (0–${r.maxGoals} goles). Residual fuera de rejilla: ${(r.residualMass * 100).toFixed(4)}%.</p>
      <div class="notice"><span>ⓘ</span><div><b>Lectura AXIOM: ${esc(r.best.label)} es el resultado más probable (${formatPct(r.best.probability)}).</b><p>Poisson con ajuste de localía y regresión a promedios base (1.35 goles local / 1.10 visitante). Usa los promedios que introdujiste; no se verifican automáticamente. Sin cuotas reales, alineaciones ni validación histórica: no es recomendación de apuesta.</p></div></div>
    </article>`;
  } catch (err) {
    el.innerHTML = `<p class="bet-feedback error">${esc(err.message)}</p>`;
  }
});

$("#market-analysis-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const el = $("#market-analysis-result");
  try {
    const r = runManualEngine(Object.fromEntries(new FormData(event.currentTarget).entries()));
    const m = r.markets;
    const lines = [
      ["Victoria local", m.homeWin],
      ["Empate", m.draw],
      ["Victoria visitante", m.awayWin],
      ["Doble oportunidad 1X", m.doubleChance1X],
      ["Doble oportunidad 12", m.doubleChance12],
      ["Doble oportunidad X2", m.doubleChanceX2],
      ["Más de 0.5 goles", m.over05],
      ["Más de 1.5 goles", m.over15],
      ["Más de 2.5 goles", m.over25],
      ["Menos de 2.5 goles", m.under25],
      ["Más de 3.5 goles", m.over35],
      ["Ambos marcan: Sí", m.bttsYes],
      ["Ambos marcan: No", m.bttsNo]
    ];
    el.innerHTML = `<article class="manual-result-card">
      <div class="panel-head"><div><div class="eyebrow">RESULTADO DE EVALUACIÓN</div><h3>${esc(r.home)} vs ${esc(r.away)}</h3><small>${esc(r.league || "Competición no especificada")} · muestra ${r.sample} por equipo</small></div><span class="tag warning">NO VALIDADO · SIN CUOTAS</span></div>
      <div class="manual-xg-grid"><div><small>xG local estimado</small><b>${r.lambdaHome.toFixed(2)}</b></div><div><small>xG visitante estimado</small><b>${r.lambdaAway.toFixed(2)}</b></div></div>
      <h4>Mercados evaluados · probabilidad del modelo</h4>
      <div class="manual-prob-list">${lines.map(([label, value]) => `<div><span>${esc(label)}</span><b>${formatPct(value)}</b></div>`).join("")}</div>
      <p class="subtle tiny">Cada mercado se deriva de la misma matriz normalizada: 1X2 y dobles oportunidades suman 1 por familia, O/U y BTTS son complementarios.</p>
      <h4>Mercados no evaluables</h4>
      <p class="subtle">Córners, tarjetas, tiros, goleadores y asistencias: faltan estadísticas específicas de equipos, árbitro y jugadores. Hándicaps asiáticos/europeos requieren línea y cuota verificables para evaluar valor.</p>
      <div class="notice"><span>⚑</span><div><b>Conclusión: probabilidades, no apuestas aprobadas.</b><p>Sin cuotas actuales verificables no se calcula EV ni se declara valor. El modelo usa Poisson con ajuste de localía y regresión a promedios base; es experimental y no está validado históricamente.</p></div></div>
    </article>`;
  } catch (err) {
    el.innerHTML = `<p class="bet-feedback error">${esc(err.message)}</p>`;
  }
});

function buildStrengthAwareInputs(fixture) {
  const referenceDate = fixture.date || new Date().toISOString();
  const dataset = readHistoricalDataset();
  const inputs = window.AXIOM_HISTORY.getMatchHistoryInputs(dataset, {
    homeTeamId: fixture.home?.id ?? null,
    awayTeamId: fixture.away?.id ?? null,
    leagueId: fixture.leagueId ?? null,
    referenceDate,
    limit: 20
  });

  const analytics = window.AXIOM_ANALYTICS;
  if (!analytics || typeof analytics.computeTeamRatings !== "function") return inputs;

  const ratings = analytics.computeTeamRatings(dataset, {
    referenceDate,
    leagueId: fixture.leagueId ?? null
  });

  return {
    ...inputs,
    homeMatches: analytics.attachOpponentStrength(inputs.homeMatches, ratings),
    awayMatches: analytics.attachOpponentStrength(inputs.awayMatches, ratings)
  };
}


$("#odds-compare-btn")?.addEventListener("click", () => {
  const output = $("#odds-output");
  if (!output) return;
  const analytics = window.AXIOM_ANALYTICS;
  if (!analytics || typeof analytics.compareOdds !== "function") {
    output.innerHTML = `<p class="bet-feedback error">Comparador de cuotas no disponible.</p>`;
    return;
  }

  const parsed = analytics.parseOddsLines($("#odds-input")?.value || "");
  const modelProbs = lastManualMarkets
    ? { home: lastManualMarkets.homeWin, draw: lastManualMarkets.draw, away: lastManualMarkets.awayWin }
    : null;
  const result = analytics.compareOdds(parsed.books, { modelProbs });
  output.innerHTML = renderOddsComparison(result, parsed.errors);
});

function renderOddsComparison(result, errors) {
  if (!result || !result.books) {
    const detail = errors && errors.length ? errors[0].reason : "sin cuotas válidas";
    return `<p class="bet-feedback error">No se pudo comparar: ${esc(detail)}.</p>`;
  }

  const labels = { home: "1", draw: "X", away: "2" };
  const best = ["home", "draw", "away"]
    .map((market) => {
      const item = result.best[market];
      return `<div><span>Mejor ${labels[market]}</span><b>${item ? `${item.price.toFixed(2)} · ${esc(item.book)}` : "—"}</b></div>`;
    })
    .join("");

  const valueRows = Array.isArray(result.value)
    ? result.value
        .map((row) => {
          const ev =
            row.expectedValue == null
              ? "—"
              : `${row.expectedValue >= 0 ? "+" : ""}${(row.expectedValue * 100).toFixed(1)} %`;
          return `<div><span>${esc(row.label)} · cuota ${row.bestPrice ?? "—"} · justa ${row.fairOdds ?? "—"}</span><b>${ev}</b></div>`;
        })
        .join("")
    : "";

  const warnings = (result.warnings || []).map((warning) => `<p class="subtle tiny">⚠ ${esc(warning)}</p>`).join("");
  const errorText =
    errors && errors.length
      ? `<p class="bet-feedback error">${esc(errors.map((item) => `Línea ${item.line}: ${item.reason}`).join(" "))}</p>`
      : "";

  return `<article class="manual-result-card">
    <div class="panel-head"><div><div class="eyebrow">COMPARACIÓN MANUAL</div><h3>${result.books} casa(s)</h3><small>Margen mínimo ${(result.margins.min * 100).toFixed(1)} % · mediano ${(result.margins.median * 100).toFixed(1)} % · máximo ${(result.margins.max * 100).toFixed(1)} %</small></div><span class="tag warning">CUOTAS DEL USUARIO</span></div>
    <div class="manual-prob-list">${best}</div>
    ${result.arb.available ? `<p class="subtle tiny">Suma inversa ${(1 - result.arb.profit).toFixed(3)} · posible arbitraje ${(result.arb.profit * 100).toFixed(1)} %.</p>` : ""}
    ${valueRows ? `<h4>Valor frente al último análisis manual</h4><div class="manual-prob-list">${valueRows}</div>` : `<p class="subtle tiny">Ejecuta el evaluador multimercado para calcular valor esperado con tus probabilidades.</p>`}
    ${warnings}${errorText}
  </article>`;
}

/**
 * «Analizar partido» no ejecuta un segundo motor: rellena el formulario y usa
 * el mismo `buildMatchReport` que el flujo guiado, para que no existan dos
 * resultados distintos del mismo partido.
 */
function applyFixtureToReportForm(fixture) {
  const request = window.AXIOM_REPORT_REQUEST;
  const zone = $("#report-zone")?.value || window.AXIOM_TIME?.DEFAULT_TIME_ZONE || "America/Bogota";
  const setValue = (selector, value) => {
    const el = $(selector);
    if (el && value !== null && value !== undefined) el.value = String(value);
  };

  setValue("#report-home", fixture.home?.name || (fixture.home?.id != null ? `ID ${fixture.home.id}` : ""));
  setValue("#report-away", fixture.away?.name || (fixture.away?.id != null ? `ID ${fixture.away.id}` : ""));

  const setOption = (selector, value, label) => {
    const select = $(selector);
    if (!select || value === null || value === undefined) return;
    const raw = String(value);
    if (![...select.options].some((option) => option.value === raw)) {
      const option = document.createElement("option");
      option.value = raw;
      option.textContent = label;
      select.append(option);
    }
    select.value = raw;
  };
  setOption("#report-competition", fixture.leagueId, leagueName(fixture.leagueId));
  setOption("#report-season", fixture.season, String(fixture.season ?? ""));

  // Un partido ya jugado no puede reutilizar su fecha: el motor la trataría
  // como histórica y el resultado del propio partido entraría en la muestra.
  const fixtureMs = new Date(fixture.date ?? NaN).getTime();
  const isFuture = Number.isFinite(fixtureMs) && fixtureMs > Date.now();
  const parts = request?.kickoffPartsInZone?.(isFuture ? fixture.date : new Date().toISOString(), zone);
  if (parts) {
    setValue("#report-date", parts.date);
    if (isFuture) setValue("#report-time", parts.time);
  }
  return { reusedFixtureDate: isFuture, fromHistory: fixture.origin === "LOCAL" };
}

function analyzeFixture(fixture) {
  if (!fixture) return null;
  // Un partido ya jugado genera siempre informe retrospectivo, venga de donde
  // venga, y con su propio kickoff (no con la fecha de hoy).
  if (fixture.origin === "LOCAL") {
    const report = openHistoricalReport({
      fixtureId: fixture.id,
      date: fixture.historyDate ?? fixture.date,
      homeTeamName: fixture.home?.name ?? "",
      awayTeamName: fixture.away?.name ?? "",
      homeGoals: Number.isFinite(fixture.goals?.home) ? fixture.goals.home : null,
      awayGoals: Number.isFinite(fixture.goals?.away) ? fixture.goals.away : null,
      kickoffPrecision: fixture.kickoffPrecision === "time" ? "time" : "date"
    });
    $(".match-report-panel")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    return report;
  }

  applyFixtureToReportForm(fixture);
  historicalContext = null;
  const panel = $(".match-report-panel");
  if (panel && typeof panel.scrollIntoView === "function") {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  return generateMatchReport();
}

function renderSystemQualityPanel() {
  const container = $("#model-quality-container");
  if (!container) return;
  const analytics = window.AXIOM_ANALYTICS;
  if (!analytics || typeof analytics.renderModelQualityPanel !== "function") return;
  const dataset = readHistoricalDataset();
  const checked = window.AXIOM_HISTORY?.validateHistoricalDataset(dataset);
  const realMatches = checked?.summary?.realCount || 0;
  const leaguesCovered = new Set((checked?.real || []).map((r) => Number(r.leagueId))).size;
  container.innerHTML = analytics.renderModelQualityPanel({
    dataOrigin: realMatches ? "REAL" : "UNAVAILABLE",
    isModelValidated: false,
    datasetVersion: realMatches ? "local-import-v1" : "0.0.0-empty",
    oddsStatus: "No conectadas",
    realMatches,
    leaguesCovered,
    provenanceVerified: false,
    incompleteCount: checked?.summary?.incompleteCount || 0,
    brier1X2: "N/D", logLoss1X2: "N/D", evaluated: 0
  });
}


let datasetStore = null;
let historicalCache = [];
let pendingPreview = null;
let historicalLoadError = null;
let historicalWarning = null;
let datasetLoad = null;
const lazyEngineModules = new Map();

function readHistoricalDataset() {
  return historicalCache;
}

/**
 * Módulos del motor cargados bajo demanda. El informe no puede depender de que
 * el arranque completo del motor termine: si algo falla ahí, se importa solo lo
 * que hace falta.
 */
async function lazyEngineModule(path) {
  if (!lazyEngineModules.has(path)) {
    lazyEngineModules.set(path, import(path).catch(() => null));
  }
  return lazyEngineModules.get(path);
}

async function loadHistoricalStoreApi() {
  if (window.AXIOM_IMPORT?.createBrowserDatasetStore) return window.AXIOM_IMPORT;
  return lazyEngineModule("./engine/dataset-store.js");
}

async function loadIntakeApi() {
  if (window.AXIOM_INTAKE?.prepareReportRequest) return window.AXIOM_INTAKE;
  return lazyEngineModule("./engine/report-intake.js");
}

async function loadReportApi() {
  if (window.AXIOM_REPORT?.buildMatchReport) return window.AXIOM_REPORT;
  return lazyEngineModule("./engine/match-report.js");
}

async function loadTimeApi() {
  if (window.AXIOM_TIME?.zonedDateTimeToUtc) return window.AXIOM_TIME;
  return lazyEngineModule("./engine/time-zone.js");
}

let leagueNameMap = null;

/**
 * Nombres de competición sin depender del arranque del motor: se cachean del
 * módulo compartido para que las etiquetas no degraden a «Liga 78».
 */
async function primeLeagueNames() {
  if (leagueNameMap) return leagueNameMap;
  const module = await lazyEngineModule("./engine/leagues.js");
  if (module?.LEAGUE_NAMES) leagueNameMap = module.LEAGUE_NAMES;
  return leagueNameMap;
}

/**
 * Carga (una sola vez por llamada, compartida) y devuelve el dataset de
 * históricos. Se puede esperar antes de generar un informe: así la vista no
 * lee una caché vacía mientras IndexedDB todavía está abriendo.
 */
async function ensureHistoricalDataset() {
  if (datasetLoad) return datasetLoad;
  datasetLoad = (async () => {
    await primeLeagueNames();
    const module = await loadHistoricalStoreApi();
    const factory = module?.createBrowserDatasetStore;
    if (typeof factory !== "function") {
      historicalLoadError = "el módulo de almacenamiento no está disponible";
      return historicalCache;
    }
    try {
      if (!datasetStore) datasetStore = factory();
      await datasetStore.ready;
      historicalCache = datasetStore.getAll();
      const status = datasetStore.status?.() || {};
      historicalLoadError = status.error || null;
      historicalWarning = status.warning || null;
    } catch (error) {
      historicalLoadError = error?.message || "no se pudo leer el almacenamiento local";
    }
    return historicalCache;
  })().finally(() => {
    datasetLoad = null;
  });
  return datasetLoad;
}

/** Compatibilidad: los flujos de importación ya esperaban esta función. */
async function initHistoricalStore() {
  return ensureHistoricalDataset();
}

function setHistoricalImportStatus(message, tone = "") {
  const el = $("#historical-import-status");
  if (el) { el.textContent = message; el.dataset.tone = tone; }
}

function groupByLeagueSeason(records) {
  const map = new Map();
  for (const record of records) {
    const key = `${record.leagueId}:${record.season}`;
    const entry = map.get(key) || { leagueId: record.leagueId, season: record.season, count: 0 };
    entry.count += 1;
    map.set(key, entry);
  }
  return [...map.values()].sort(
    (a, b) => Number(a.leagueId) - Number(b.leagueId) || Number(a.season) - Number(b.season)
  );
}

function renderHistoricalSummary() {
  const summaryEl = $("#historical-summary");
  const integrityEl = $("#historical-integrity");
  const records = readHistoricalDataset();
  if (!summaryEl || !integrityEl) return;

  const statusEl = $("#historical-import-status");
  if (records.length === 0) {
    summaryEl.innerHTML = '<p class="historical-empty">Sin históricos guardados en este dispositivo.</p>';
    integrityEl.innerHTML = "";
    if (statusEl) {
      statusEl.textContent = historicalLoadError
        ? `No se pudo leer el almacenamiento local: ${historicalLoadError}.`
        : "Sin históricos importados. Se guardan solo en este dispositivo.";
    }
    return;
  }
  if (statusEl) {
    statusEl.textContent = `${records.length} partidos en este dispositivo (${records.length === 1 ? "1 registro" : "importación local"}).`;
  }

  const groups = groupByLeagueSeason(records);
  const real = records.filter((record) => (record.dataSource ?? record.source) === "REAL").length;
  const unverified = records.filter((record) => record.provenance?.verification === "UNVERIFIED").length;
  summaryEl.innerHTML = `
    <div class="historical-metrics">
      <span><b>${records.length}</b> partidos</span>
      <span><b>${groups.length}</b> liga-temporada</span>
      <span><b>${real}</b> reales</span>
      <span><b>${unverified}</b> sin verificar</span>
    </div>
    <ul class="historical-seasons">${groups.map((group) => `<li>${esc(leagueName(group.leagueId))} · ${esc(String(group.season))}: ${group.count} partidos</li>`).join("")}</ul>`;

  const manifests = window.AXIOM_IMPORT_STATE?.manifests || [];
  integrityEl.innerHTML = manifests.length
    ? `<p class="historical-integrity-title">Integridad por liga y temporada</p><ul class="historical-seasons">${manifests.map((manifest) => `<li>${esc(leagueName(manifest.leagueId))} · ${esc(String(manifest.season))}: ${manifest.fixtures} partidos · ${esc(String(manifest.status))} · <code>${esc(String(manifest.checksum).slice(0, 19))}…</code></li>`).join("")}</ul>`
    : '<p class="historical-empty">Integridad pendiente: confirma una importación para calcular manifiestos y checksums.</p>';
}

async function refreshHistoricalViews() {
  await initHistoricalStore();
  const records = readHistoricalDataset();
  if (records.length > 0 && typeof window.AXIOM_IMPORT?.buildImportManifests === "function") {
    try {
      window.AXIOM_IMPORT_STATE = { manifests: await window.AXIOM_IMPORT.buildImportManifests(records) };
    } catch {
      window.AXIOM_IMPORT_STATE = { manifests: [] };
    }
  }
  renderHistoricalSummary();
  renderReportLog();
  renderSystemQualityPanel();
  updateDashboardMetrics();
  refreshMatchReportOptions();
  renderFixturesList(allFixtures);
  renderHistoricalMatches();
}

const MAX_IMPORT_BYTES = 25 * 1024 * 1024;

function importSizeError(file) {
  if (!file || file.size <= MAX_IMPORT_BYTES) return null;
  return `El archivo pesa ${(file.size / 1024 / 1024).toFixed(1)} MB; el límite local es 25 MB. Divide la temporada en varios archivos.`;
}

/** Lista corta de identificadores para no inundar la vista previa. */
function idList(ids, limit = 10) {
  const list = ids.slice(0, limit).map((id) => `<code>${esc(String(id))}</code>`).join(", ");
  return ids.length > limit ? `${list} y ${ids.length - limit} más` : list;
}

function renderHistoricalPreview(preview) {
  const container = $("#historical-preview");
  if (!container) return;
  container.hidden = false;

  const groups = preview.summary.byLeagueSeason
    .map((group) => `<li>${esc(leagueName(group.leagueId))} · ${esc(String(group.season))}: ${group.accepted}</li>`)
    .join("");
  const duplicates = preview.duplicates
    .slice(0, 20)
    .map((entry) => `<li>Fila ${entry.row} · fixture ${esc(String(entry.fixtureId))} · ${esc(entry.kind)}</li>`)
    .join("");
  const rows = preview.rejected
    .slice(0, 20)
    .map((entry) => `<tr><td>${entry.row}</td><td>${esc(String(entry.record?.fixtureId ?? "—"))}</td><td>${esc(entry.errors.join(" · "))}</td></tr>`)
    .join("");

  container.innerHTML = `
    <div class="historical-metrics">
      <span><b>${preview.summary.accepted}</b> aceptados</span>
      <span><b>${preview.summary.rejected}</b> rechazados</span>
      <span><b>${preview.summary.duplicates}</b> duplicados</span>
      <span><b>${preview.summary.updates}</b> actualizaciones</span>
    </div>
    <p>Formato detectado: <b>${esc(preview.format)}</b> · Checksum: <code>${preview.checksum ? `${esc(preview.checksum.slice(0, 19))}…` : "N/D"}</code></p>
    <p>Procedencia declarada: <b>${preview.summary.sources.real}</b> reales · <b>${preview.summary.sources.synthetic}</b> sintéticos.</p>
    ${groups ? `<p>Ligas y temporadas:</p><ul class="historical-seasons">${groups}</ul>` : ""}
    ${duplicates ? `<p>Duplicados:</p><ul class="historical-seasons">${duplicates}</ul>` : ""}
    ${rows ? `<table class="historical-table"><thead><tr><th>Fila</th><th>Fixture</th><th>Motivo</th></tr></thead><tbody>${rows}</tbody></table>` : ""}
    ${preview.blockers.length
      ? `<div class="historical-blockers">${preview.blockers.map((blocker) => `<p>${esc(blocker)}</p>`).join("")}</div>`
      : '<p class="historical-ok">Listo para confirmar.</p>'}`;
}

$("#historical-import-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("#historical-json-file")?.files?.[0];
  if (!file) return setHistoricalImportStatus("Selecciona un archivo JSON o CSV.", "error");
  if (!$("#historical-source-confirm")?.checked) return setHistoricalImportStatus("Declara que el archivo procede de datos reales.", "error");
  const sizeError = importSizeError(file);
  if (sizeError) return setHistoricalImportStatus(sizeError, "error");
  const importApi = window.AXIOM_IMPORT;
  if (!importApi?.buildImportPreview) return setHistoricalImportStatus("El módulo de importación no está disponible.", "error");

  try {
    const content = await file.text();
    const delimiter = $("#historical-csv-delimiter")?.value || null;
    pendingPreview = await importApi.buildImportPreview({
      content,
      format: $("#historical-format")?.value || "AUTO",
      fileName: file.name,
      existingRecords: readHistoricalDataset(),
      csv: delimiter ? { delimiter } : {}
    });
    renderHistoricalPreview(pendingPreview);
    const confirmBtn = $("#historical-confirm-btn");
    const cancelBtn = $("#historical-cancel-btn");
    if (confirmBtn) confirmBtn.disabled = !pendingPreview.ok;
    if (cancelBtn) cancelBtn.disabled = false;
    setHistoricalImportStatus(
      pendingPreview.ok
        ? `Vista previa: ${pendingPreview.summary.accepted} aceptados, ${pendingPreview.summary.rejected} rechazados, ${pendingPreview.summary.duplicates} duplicados. Confirma para guardar.`
        : `Vista previa bloqueada: ${pendingPreview.blockers.join(" ")}`,
      pendingPreview.ok ? "ok" : "error"
    );
  } catch (error) {
    pendingPreview = null;
    setHistoricalImportStatus(error?.message || "No se pudo leer el archivo.", "error");
  }
});

$("#historical-confirm-btn")?.addEventListener("click", async () => {
  if (!pendingPreview?.ok) return;
  const importApi = window.AXIOM_IMPORT;
  try {
    const merged = importApi.applyImport(pendingPreview, readHistoricalDataset());
    await initHistoricalStore();
    if (datasetStore) await datasetStore.replaceAll(merged.records);
    // La caché en memoria también se actualiza: sin esto el informe, el panel y
    // las tarjetas seguían leyendo el dataset anterior hasta recargar la página.
    historicalCache = merged.records;
    const accepted = pendingPreview.summary.accepted;
    const noop = pendingPreview.noop === true;
    const duplicateCount = pendingPreview.summary.duplicates;
    pendingPreview = null;
    const previewEl = $("#historical-preview");
    if (previewEl) { previewEl.hidden = true; previewEl.innerHTML = ""; }
    const confirmBtn = $("#historical-confirm-btn");
    const cancelBtn = $("#historical-cancel-btn");
    if (confirmBtn) confirmBtn.disabled = true;
    if (cancelBtn) cancelBtn.disabled = true;
    $("#historical-import-form")?.reset();
    renderMatchReport(null);
    setMatchReportStatus("Históricos actualizados: vuelve a analizar el partido.");
    await refreshHistoricalViews();
    setHistoricalImportStatus(
      noop
        ? `Nada que importar: los ${duplicateCount} registros ya estaban guardados. Total: ${merged.records.length}.`
        : `Importación completada: ${accepted} aceptados (${merged.added} nuevos, ${merged.updated} actualizados). Total: ${merged.records.length}. Procedencia declarada por el usuario, no verificada.`,
      noop ? "warning" : "ok"
    );
  } catch (error) {
    setHistoricalImportStatus(error?.message || "No se pudo guardar la importación.", "error");
  }
});

$("#historical-cancel-btn")?.addEventListener("click", () => {
  pendingPreview = null;
  const previewEl = $("#historical-preview");
  if (previewEl) { previewEl.hidden = true; previewEl.innerHTML = ""; }
  const confirmBtn = $("#historical-confirm-btn");
  const cancelBtn = $("#historical-cancel-btn");
  if (confirmBtn) confirmBtn.disabled = true;
  if (cancelBtn) cancelBtn.disabled = true;
  setHistoricalImportStatus("Importación cancelada. No se guardó nada.");
});

$("#historical-clear-btn")?.addEventListener("click", async () => {
  if (!confirm("¿Eliminar todos los históricos guardados en este dispositivo?")) return;
  try {
    await initHistoricalStore();
    if (datasetStore) await datasetStore.clear();
    historicalCache = [];
    window.AXIOM_IMPORT_STATE = { manifests: [] };
    renderMatchReport(null);
    setMatchReportStatus("Históricos borrados: el informe anterior ya no se puede reproducir.");
    await refreshHistoricalViews();
    const warning = datasetStore?.status?.().warning || null;
    setHistoricalImportStatus(warning || "Históricos locales eliminados.", warning ? "warning" : "");
  } catch (error) {
    setHistoricalImportStatus(error?.message || "No se pudieron borrar los históricos.", "error");
  }
});

$("#historical-backtest-btn")?.addEventListener("click", () => {
  const container = $("#historical-backtest");
  const validation = window.AXIOM_VALIDATION;
  if (!container || !validation?.runWalkForwardBacktest) return;

  const records = readHistoricalDataset().filter((record) => (record.dataSource ?? record.source) === "REAL");
  if (records.length === 0) {
    container.innerHTML = '<p class="historical-empty">No hay históricos reales importados.</p>';
    return;
  }

  const backtest = validation.runWalkForwardBacktest(records);
  const status = validation.evaluateModelValidationStatus({
    dataOrigin: "REAL",
    provenanceVerified: records.every((record) => record.provenance?.verification === "CHECKSUM_MATCHED"),
    realMatches: records.length,
    evaluated: backtest.dixonColes.evaluated,
    leaguesCovered: new Set(records.map((record) => Number(record.leagueId))).size,
    brier1X2: backtest.dixonColes.brier1X2,
    logLoss1X2: backtest.dixonColes.logLoss1X2
  });

  const metric = (value) => (Number.isFinite(value) ? value.toFixed(4) : "N/D");
  container.innerHTML = `
    <div class="historical-metrics">
      <span><b>${backtest.dixonColes.evaluated}</b> predicciones</span>
      <span>Brier <b>${metric(backtest.dixonColes.brier1X2)}</b></span>
      <span>Log-Loss <b>${metric(backtest.dixonColes.logLoss1X2)}</b></span>
      <span>ECE <b>${metric(backtest.dixonColes.ece1X2)}</b></span>
    </div>
    <p class="historical-status ${status.isModelValidated ? "is-valid" : "is-invalid"}">${esc(status.label)}</p>
    <ul class="historical-seasons">${status.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>`;
});

const fixturesListEl = $("#fixtures-list");
if (fixturesListEl) {
  fixturesListEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-analyze-id]");
    if (!btn) return;
    const id = btn.getAttribute("data-analyze-id");
    const fixture = [...allFixtures, ...localFixtures()].find((f) => String(f.id) === String(id));
    if (fixture) analyzeFixture(fixture);
  });
}

function refreshDerivedPanels() {
  renderSystemQualityPanel();
  updateDashboardMetrics();
}

window.addEventListener("axiom:analytics-ready", refreshDerivedPanels);
const MARKET_FAMILY_TABS = [
  { id: "RESULT", label: "Resultado y goles" },
  { id: "CORNERS", label: "Corners" },
  { id: "CARDS", label: "Tarjetas" },
  { id: "SHOTS", label: "Tiros y estadísticas" },
  { id: "PLAYERS", label: "Jugadores" }
];

let statMarketsEvaluation = null;
let statMarketsFamily = "RESULT";
let pendingStatsPreview = null;

let matchReport = null;

function leagueName(leagueId) {
  const fromEngine = window.AXIOM_LEAGUES?.leagueLabel?.(leagueId);
  if (fromEngine) return fromEngine;
  const id = Number(leagueId);
  const known = leagueNameMap?.[id];
  if (known) return known;
  return `Liga ${leagueId}`;
}

/** Misma etiqueta en pantalla, Markdown y registro: una sola fuente. */
function scopeLabel(report) {
  const exportApi = window.AXIOM_REPORT_EXPORT;
  if (typeof exportApi?.reportScopeLabel === "function") {
    return exportApi.reportScopeLabel(report, { leagueLabel: leagueName });
  }
  const leagues = report?.scope?.leagues ?? [];
  if (report?.leagueId) return leagueName(report.leagueId);
  if (leagues.length === 1) return leagueName(leagues[0]);
  if (leagues.length > 1) return `${leagues.length} competiciones`;
  return "Competición sin identificar";
}

/** Partidos analizables sin calendario: uno por liga y temporada importada. */
function localFixtures() {
  const api = window.AXIOM_REPORT_REQUEST;
  if (typeof api?.localFixtureCandidates !== "function") return [];
  return api.localFixtureCandidates(readHistoricalDataset());
}

function datasetTeamIndex(dataset) {
  const teams = new Map();
  for (const record of dataset) {
    for (const [rawId, rawName] of [
      [record.homeTeamId, record.homeTeamName],
      [record.awayTeamId, record.awayTeamName]
    ]) {
      const id = Number(rawId);
      if (!Number.isInteger(id) || id <= 0) continue;
      const name = String(rawName ?? "").trim() || `Equipo ${id}`;
      const known = teams.get(id);
      if (known === undefined || (!String(known).trim() && name)) teams.set(id, name);
    }
  }
  return new Map([...teams].sort((a, b) => String(a[1]).localeCompare(String(b[1]))));
}

/** Explica al usuario qué históricos ve el formulario y qué falta si no hay. */
function renderReportDatasetHint(dataset) {
  const hint = $("#report-dataset-hint");
  if (!hint) return;
  if (!dataset.length && historicalLoadError) {
    hint.textContent = `No se pudo leer el almacenamiento local: ${historicalLoadError}.`;
    hint.dataset.tone = "error";
    return;
  }
  if (!dataset.length) {
    hint.textContent =
      "No hay históricos guardados todavía: impórtalos en Historial → «Importación manual de históricos» y vuelve a analizar.";
    hint.dataset.tone = "warning";
    return;
  }
  const teams = datasetTeamIndex(dataset).size;
  hint.textContent = `${dataset.length} partidos y ${teams} equipos disponibles. Escribe el nombre del equipo o su ID.${historicalWarning ? ` ${historicalWarning}` : ""}`;
  hint.dataset.tone = historicalWarning ? "warning" : "";
}

function refreshMatchReportOptions() {
  const dataset = readHistoricalDataset();
  const competition = $("#report-competition");
  const seasonSelect = $("#report-season");
  const leagueOf = (record) => Number(record.leagueId);
  const seasonOf = (record) => Number(record.season);
  const unique = (values) => [...new Set(values.filter((id) => Number.isFinite(id) && id > 0))].sort((a, b) => a - b);

  const fillSeasons = (records) => {
    if (!seasonSelect) return;
    const current = seasonSelect.value;
    const seasons = unique(records.map(seasonOf));
    seasonSelect.innerHTML = `<option value="">Todas las temporadas</option>${seasons
      .map((id) => `<option value="${id}">${id}</option>`)
      .join("")}`;
    seasonSelect.value = seasons.some((id) => String(id) === current) ? current : "";
  };

  if (competition) {
    const current = competition.value;
    const leagues = unique(dataset.map(leagueOf));
    competition.innerHTML = `<option value="">Todas las competiciones</option>${leagues
      .map((id) => `<option value="${id}">${esc(leagueName(id))}</option>`)
      .join("")}`;
    competition.value = leagues.some((id) => String(id) === current) ? current : "";
    // La temporada depende de la competición elegida: no se ofrecen combinaciones vacías.
    fillSeasons(competition.value ? dataset.filter((record) => String(leagueOf(record)) === competition.value) : dataset);
  } else {
    fillSeasons(dataset);
  }

  // Solo se ofrecen equipos que jugaron en la competición y temporada elegidas.
  const list = $("#report-teams");
  if (list) {
    const league = competition?.value || "";
    const season = seasonSelect?.value || "";
    const scoped = dataset.filter(
      (record) =>
        (!league || String(leagueOf(record)) === league) && (!season || String(seasonOf(record)) === season)
    );
    const source = scoped.length > 0 ? scoped : dataset;
    list.innerHTML = [...datasetTeamIndex(source)]
      .map(([id, name]) => `<option value="${esc(name)}">${esc(String(id))}</option>`)
      .join("");
  }

  const date = $("#report-date");
  if (date && !date.value) date.value = new Date().toISOString().slice(0, 10);
  renderReportDatasetHint(dataset);
}

function reportFormChip(entry) {
  const tone = entry.outcome === "W" ? "win" : entry.outcome === "L" ? "loss" : "draw";
  const venue = entry.venue === "home" ? "vs" : "@";
  const title = `${new Date(entry.date).toISOString().slice(0, 10)} ${venue} ${entry.opponent}: ${entry.goalsFor}-${entry.goalsAgainst}`;
  return `<span class="report-form-chip is-${tone}" title="${esc(title)}">${entry.outcome}</span>`;
}

function reportTeamCard(team, role) {
  const form = team.form.length
    ? team.form.map(reportFormChip).join("")
    : '<span class="subtle tiny">Sin partidos jugados</span>';
  const average = (value) => (Number.isFinite(value) ? value.toFixed(2) : "—");
  const split = team.venueSplit;
  const leagues = Array.isArray(team.competitions) && team.competitions.length > 1
    ? `<p class="report-split">Muestra de ${team.competitions.length} competiciones: ${team.competitions.map((id) => esc(leagueName(id))).join(" · ")}</p>`
    : "";
  return `<article class="report-team-card">
    <div class="report-team-head"><b>${esc(team.name)}</b><span class="tag neutral">${role}</span></div>
    <div class="report-team-metrics">
      <span><b>${team.matches}</b> partidos</span>
      <span><b>${team.wins}</b>V · <b>${team.draws}</b>E · <b>${team.losses}</b>D</span>
      <span>GF ${average(team.goalsFor)} · GC ${average(team.goalsAgainst)}</span>
    </div>
    <p class="report-split">En casa: ${split.home.matches} partidos, GF ${average(split.home.goalsFor)} · GC ${average(split.home.goalsAgainst)}</p>
    <p class="report-split">Fuera: ${split.away.matches} partidos, GF ${average(split.away.goalsFor)} · GC ${average(split.away.goalsAgainst)}</p>
    ${leagues}
    <div class="report-form">${form}</div>
  </article>`;
}

function blockedBanner(report) {
  if (!report.blocked) return "";
  const records = report.traceability?.records ?? {};
  return `<div class="report-blocked" role="alert">
      <b>Datos mezclados: informe bloqueado</b>
      <p>Hay ${esc(String(records.test ?? 0))} registros de prueba y ${esc(String(records.real ?? 0))} reales en la ventana del partido. El motor no publica probabilidades ni EV mientras convivan.</p>
      <p class="subtle tiny">Excluye los registros sintéticos (Sistema → Borrar históricos locales y vuelve a importar solo el archivo real) y genera el informe otra vez.</p>
    </div>`;
}

function traceabilityBlock(report) {
  const trace = report.traceability;
  if (!trace) return "";
  const manifest = trace.manifest
    ? `manifiesto <b>${esc(String(trace.manifest.id))}</b> · ${esc(String(trace.manifest.fixtures ?? "?"))} partidos · ${esc(String(trace.manifest.status ?? "?"))} · <code>${esc(String(trace.manifest.checksum ?? "sin checksum").slice(0, 19))}…</code>`
    : "sin manifiesto de importación";
  const scope = report.scope ?? {};
  const alcance = scope.applied
    ? `<span class="tag neutral">filtro: ${esc(
        [scope.leagueId ? `liga ${scope.leagueId}` : null, scope.season ? `temporada ${scope.season}` : null].filter(Boolean).join(" · ")
      )} · ${esc(String(scope.removed))} descartados</span>`
    : `<span class="tag ${scope.leagues?.length > 1 || scope.seasons?.length > 1 ? "warning" : "neutral"}">${esc(scopeLabel(report))}</span>`;
  return `<div class="report-trace">
      <span class="tag neutral">${esc(trace.modeLabel)}</span>
      <span class="tag ${trace.records.test > 0 ? "warning" : "neutral"}">usados ${esc(String(trace.records.used))} · excluidos ${esc(String(trace.records.excluded))}</span>
      ${alcance}
      <p class="subtle tiny">Procedencia declarada: ${esc(report.provenance.label)}. Registros considerados ${esc(String(trace.records.considered))} (reales ${esc(String(trace.records.real))}, prueba ${esc(String(trace.records.test))}). ${manifest}.</p>
    </div>`;
}

let lastMatchReport = null;

const MARKET_SELECTION_KEY = "axiom.marketSelection";

function readMarketSelection() {
  try {
    const raw = localStorage.getItem(MARKET_SELECTION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : null;
  } catch {
    return null;
  }
}

function writeMarketSelection(selection) {
  try {
    localStorage.setItem(MARKET_SELECTION_KEY, JSON.stringify(selection ? [...selection] : { all: true }));
  } catch {
    // Sin almacenamiento la selección vive solo en memoria; no rompe el informe.
  }
}

// `null` significa "todos": así los mercados nuevos entran por defecto.
let marketSelection = readMarketSelection();

function isMarketSelected(id) {
  return marketSelection === null || marketSelection.has(String(id));
}

function marketIdsOf(report, { onlyAvailable = false } = {}) {
  return (report?.families ?? []).flatMap((family) =>
    family.markets.filter((market) => !onlyAvailable || market.available).map((market) => String(market.id))
  );
}

function setMarketSelection(ids) {
  marketSelection = ids === null ? null : new Set(ids.map(String));
  writeMarketSelection(marketSelection);
  if (lastMatchReport) renderMatchReport(lastMatchReport.report);
}

/** Copia del informe limitada a los mercados seleccionados (para guardar y exportar). */
function reportWithSelection(report) {
  if (!report || marketSelection === null) return report;
  return {
    ...report,
    families: report.families
      .map((family) => ({ ...family, markets: family.markets.filter((market) => isMarketSelected(market.id)) }))
      .filter((family) => family.markets.length > 0)
  };
}

function renderMarketSelector(report) {
  const families = report?.families ?? [];
  const total = families.reduce((acc, family) => acc + family.markets.length, 0);
  if (!total) return "";
  const selected = families.reduce((acc, family) => acc + family.markets.filter((market) => isMarketSelected(market.id)).length, 0);

  const chips = families
    .map((family) => {
      const on = family.markets.every((market) => isMarketSelected(market.id));
      return `<button type="button" class="market-chip${on ? " is-on" : ""}" data-market-family="${esc(family.id)}" aria-pressed="${on}">${esc(
        family.label
      )} · ${family.markets.length}</button>`;
    })
    .join("");

  const list = families
    .map(
      (family) => `<fieldset class="market-selector-family">
        <legend>${esc(family.label)}</legend>
        ${family.markets
          .map(
            (market) => `<label class="market-selector-item${market.available ? "" : " is-missing"}">
              <input type="checkbox" data-market-select="${esc(market.id)}" ${isMarketSelected(market.id) ? "checked" : ""}>
              <span>${esc(market.label)}</span>
              <span class="tag ${market.available ? "green" : "warning"}">${market.available ? "CON DATOS" : "SIN DATOS"}</span>
            </label>`
          )
          .join("")}
      </fieldset>`
    )
    .join("");

  return `<section class="market-selector">
    <div class="market-selector-head">
      <div><b>Mercados a mostrar</b> <span class="subtle tiny">${selected} de ${total} seleccionados</span></div>
      <div class="market-selector-actions">
        <button type="button" class="secondary-btn small" data-market-bulk="all">Todos</button>
        <button type="button" class="secondary-btn small" data-market-bulk="available">Solo con datos</button>
        <button type="button" class="secondary-btn small" data-market-bulk="none">Ninguno</button>
      </div>
    </div>
    <div class="market-selector-chips">${chips}</div>
    <details class="market-selector-details">
      <summary>Elegir mercado por mercado</summary>
      <div class="market-selector-list">${list}</div>
    </details>
  </section>`;
}

function setMatchReportStatus(message, tone = "") {
  const status = $("#match-report-status");
  if (!status) return;
  status.textContent = message;
  status.className = `historical-import-status${tone ? ` is-${tone}` : ""}`;
}

async function copyMatchReport() {
  const exportApi = window.AXIOM_REPORT_EXPORT;
  if (!lastMatchReport || !exportApi?.reportToMarkdown) {
    setMatchReportStatus("Genera un informe antes de copiarlo.", "warning");
    return;
  }
  const markdown = exportApi.reportToMarkdown(reportWithSelection(lastMatchReport.report), {
    competition: lastMatchReport.competition,
    historical: historicalContext?.record ?? null
  });
  try {
    await navigator.clipboard.writeText(markdown);
    setMatchReportStatus("Informe copiado al portapapeles con su procedencia y manifiesto.", "ok");
  } catch {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date());
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `axiom-informe-${day}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setMatchReportStatus("Portapapeles no disponible: el informe se descargó en Markdown.", "warning");
  }
}


/* ---------------------------------------------------------------------------
 * Partidos históricos: lista seleccionable.
 * El calendario de próximos encuentros depende del Worker; cuando no responde
 * la única fuente de partidos reales son los históricos importados. Se listan
 * con filtros y cada tarjeta abre un informe retrospectivo etiquetado.
 * ------------------------------------------------------------------------- */

let historicalContext = null;
let pendingHistoricalAnalyze = false;

function readHistoricalFilters() {
  return {
    query: ($("#hist-filter-query")?.value || "").trim(),
    leagueId: $("#hist-filter-competition")?.value || "",
    season: $("#hist-filter-season")?.value || "",
    date: $("#hist-filter-date")?.value || "",
    state: $("#hist-filter-state")?.value || ""
  };
}

function clearHistoricalFilters() {
  for (const selector of ["#hist-filter-query", "#hist-filter-competition", "#hist-filter-season", "#hist-filter-date", "#hist-filter-state"]) {
    const el = $(selector);
    if (el) el.value = "";
  }
  renderHistoricalMatches();
}

function syncHistoricalSelect(selector, placeholder, options, current) {
  const el = $(selector);
  if (!el) return;
  el.innerHTML = [`<option value="">${esc(placeholder)}</option>`]
    .concat(options.map(([value, label]) => `<option value="${esc(String(value))}">${esc(label)}</option>`))
    .join("");
  el.value = [...el.options].some((option) => option.value === String(current ?? "")) ? String(current) : "";
}

function renderHistoricalCard(row) {
  return `<article class="fixture-card historical-match">
    <div class="fixture-meta">
      <span>${esc(row.leagueLabel)} · ${esc(String(row.season ?? ""))}</span>
      <span class="tag neutral">HISTÓRICO</span>
    </div>
    <div class="fixture-teams">
      <div class="fixture-team"><span class="fixture-fallback">${esc(teamInitials(row.homeTeamName))}</span><span class="fixture-name">${esc(row.homeTeamName)}</span></div>
      <span class="fixture-score">${esc(row.score)}</span>
      <div class="fixture-team away"><span class="fixture-name">${esc(row.awayTeamName)}</span><span class="fixture-fallback">${esc(teamInitials(row.awayTeamName))}</span></div>
    </div>
    <div class="fixture-meta">
      <span>${esc(historicalKickoffLabel(row))}</span>
      <span class="tag ${row.state === "FINISHED" ? "neutral" : statusBadgeClass(row.state === "LIVE" ? "1H" : "NS")}">${esc(row.stateLabel)}</span>
    </div>
    <div class="fixture-actions">
      ${row.analyzable
        ? `<button class="secondary-btn analyze-fixture-btn" type="button" data-analyze-historical="${esc(String(row.fixtureId))}">Analizar</button>`
        : `<span class="subtle tiny">Sin resultado final: no analizable</span>`}
    </div>
  </article>`;
}

function renderHistoricalMatches() {
  const list = $("#historical-matches-list");
  const status = $("#historical-matches-status");
  const tag = $("#historical-matches-tag");
  if (!list || !status) return;

  const api = window.AXIOM_HISTORICAL_BROWSER;
  const dataset = readHistoricalDataset();

  if (!api || typeof api.buildRows !== "function") {
    if (tag) { tag.textContent = "SIN MÓDULO"; tag.className = "tag warning"; }
    status.textContent = "El navegador de históricos no está disponible.";
    list.className = "empty-state large";
    list.innerHTML = `<div class="empty-icon">◷</div><h3>Navegador de históricos no disponible</h3><p>No se cargó <code>engine/historical-browser.js</code>. Abre «Sistema» para ver el diagnóstico del motor y reintentar la carga.</p><button class="secondary-btn" type="button" data-goto-system>Ver estado del sistema</button>`;
    list.querySelector("[data-goto-system]")?.addEventListener("click", () => showView("sistema"));
    return;
  }

  const filters = readHistoricalFilters();
  const { rows, summary } = api.buildRows(dataset, filters, leagueName);

  syncHistoricalSelect("#hist-filter-competition", "Todas las competiciones", summary.competitions.map((entry) => [entry.leagueId, entry.label]), filters.leagueId);
  syncHistoricalSelect("#hist-filter-season", "Todas las temporadas", summary.seasons.map((season) => [season, String(season)]), filters.season);

  if (tag) {
    tag.textContent = `${summary.total} ${summary.total === 1 ? "PARTIDO" : "PARTIDOS"}`;
    tag.className = "tag neutral";
  }

  if (summary.total === 0) {
    status.textContent = "Sin partidos históricos importados en este dispositivo.";
    list.className = "empty-state large";
    list.innerHTML = `<div class="empty-icon">⇪</div><h3>No hay partidos que analizar</h3><p>El calendario de próximos encuentros depende del Worker y ahora mismo no está disponible. La fuente de partidos reales son tus históricos: importa un paquete JSON en <b>Sistema → Importación manual de históricos</b> (por ejemplo <code>E0-2425.json</code>).</p><button class="secondary-btn" type="button" data-goto-import>Ir a importar históricos</button>`;
    list.querySelector("[data-goto-import]")?.addEventListener("click", () => {
      showView("sistema");
      document.querySelector(".historical-import-panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return;
  }

  if (rows.length === 0) {
    status.textContent = `${summary.total} partidos guardados; ninguno coincide con los filtros.`;
    list.className = "empty-state large";
    list.innerHTML = `<div class="empty-icon">◷</div><h3>Sin partidos para este filtro</h3><p>Cambia la competición, la temporada o la fecha.</p><button class="secondary-btn" type="button" data-clear-historical-filters>Limpiar filtros</button>`;
    list.querySelector("[data-clear-historical-filters]")?.addEventListener("click", clearHistoricalFilters);
    return;
  }

  const analyzableRows = rows.filter((row) => row.analyzable).length;
  const competitionsLabel = `${summary.competitions.length} ${summary.competitions.length === 1 ? "competición" : "competiciones"}`;
  status.textContent = `${rows.length} de ${summary.total} partidos · ${analyzableRows} analizables · ${summary.teams} equipos · ${competitionsLabel} · ${summary.withStats} con estadísticas`;
  list.className = "fixtures-groups";
  const visible = rows.slice(0, 60);
  list.innerHTML = `<div class="fixtures-grid">${visible.map(renderHistoricalCard).join("")}</div>${
    rows.length > visible.length
      ? `<p class="subtle tiny">Mostrando los ${visible.length} más recientes de ${rows.length}. Usa los filtros para acotar.</p>`
      : ""
  }`;
}

/**
 * Rellena el formulario con un partido ya jugado y genera el informe. La zona
 * se fija en UTC porque la fecha del histórico es un instante absoluto.
 */
/**
 * Rellena el formulario con un partido ya jugado y genera el informe. El
 * kickoff es el del partido, en UTC: así el modelo no puede ver datos
 * posteriores a ese instante (ni el resultado que se está comprobando).
 */
function openHistoricalReport(record) {
  const iso = String(record.date || "");
  const day = /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "";
  const clock = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso) ? iso.slice(11, 16) : "12:00";
  if (!day) {
    setMatchReportStatus("Ese partido no tiene fecha utilizable en los históricos.", "warning");
    return null;
  }

  const home = $("#report-home");
  const away = $("#report-away");
  const competition = $("#report-competition");
  const season = $("#report-season");
  const date = $("#report-date");
  const time = $("#report-time");
  const zone = $("#report-zone");
  if (home) home.value = record.homeTeamName || String(record.homeTeamId);
  if (away) away.value = record.awayTeamName || String(record.awayTeamId);
  if (competition) competition.value = [...competition.options].some((option) => option.value === String(record.leagueId)) ? String(record.leagueId) : "";
  if (season) season.value = [...season.options].some((option) => option.value === String(record.season)) ? String(record.season) : "";
  if (date) date.value = day;
  if (time) time.value = clock;
  if (zone) zone.value = "UTC";

  historicalContext = { record };
  pendingHistoricalAnalyze = true;
  try {
    $("#match-report-form")?.requestSubmit();
  } finally {
    // Si la validación nativa bloqueó el envío, el contexto no puede quedarse
    // activo: el siguiente informe manual saldría marcado como retrospectivo.
    pendingHistoricalAnalyze = false;
  }
  $("#match-report-output")?.scrollIntoView({ behavior: "smooth", block: "start" });
  return lastMatchReport?.report ?? null;
}

function analyzeHistoricalMatch(fixtureId) {
  const record = readHistoricalDataset().find((entry) => String(entry.fixtureId) === String(fixtureId));
  if (!record) {
    setMatchReportStatus("No se encontró ese partido en los históricos guardados.", "warning");
    return null;
  }
  return openHistoricalReport(record);
}

function renderHistoricalBanner() {
  if (!historicalContext?.record) return "";
  const record = historicalContext.record;
  const exportApi = window.AXIOM_REPORT_EXPORT;
  const summary = exportApi?.retrospectiveSummary?.(record) ?? null;
  const label = summary?.label ?? "INFORME RETROSPECTIVO — PARTIDO FINALIZADO";
  const played = summary?.result ?? `${record.homeTeamName} vs ${record.awayTeamName}`;
  return `<div class="report-historical-banner"><b>${esc(label)}</b><p>${esc(played)} · ${esc(historicalKickoffLabel(record))} — las probabilidades usan solo datos anteriores al kickoff; el resultado real se muestra como comprobación, no como recomendación.</p></div>`;
}

const BUNDLED_PACKAGES = [
  "E0-2324.json", "E0-2425.json",
  "SP1-2324.json", "SP1-2425.json",
  "D1-2324.json", "D1-2425.json",
  "F1-2324.json", "F1-2425.json",
  "I1-2324.json", "I1-2425.json"
];

let bundledPackages = [];

/** Lista declarada en `data/_manifest.json`, si existe y es válida. */
async function manifestPackages() {
  try {
    const response = await fetch("./data/_manifest.json", { cache: "no-store" });
    if (!response.ok) return [];
    const manifest = await response.json();
    const list = Array.isArray(manifest) ? manifest : manifest.packages || manifest.files || [];
    return list
      .map((entry) => (typeof entry === "string" ? entry : entry?.name ?? entry?.file))
      .filter((name) => typeof name === "string" && /^[\w.-]+\.json$/.test(name));
  } catch {
    return [];
  }
}

/**
 * Los paquetes viajan junto a la aplicación solo en la build de pruebas. El
 * manifiesto manda; si falta, se comprueban los nombres conocidos uno a uno,
 * de modo que el botón aparece siempre que haya datos y nunca ofrece una
 * acción rota.
 */
async function probeBundledPackages() {
  const button = $("#historical-load-bundled");
  const declared = await manifestPackages();
  if (declared.length) {
    bundledPackages = declared;
  } else {
    const reachable = [];
    for (const name of BUNDLED_PACKAGES) {
      try {
        const response = await fetch(`./data/${name}`, { method: "HEAD", cache: "no-store" });
        if (response.ok) reachable.push(name);
      } catch {
        // Paquete ausente: se prueba el siguiente.
      }
    }
    bundledPackages = reachable;
  }
  if (button) button.hidden = bundledPackages.length === 0;
  return bundledPackages;
}

async function loadBundledPackages() {
  const button = $("#historical-load-bundled");
  const importApi = window.AXIOM_IMPORT;
  if (!importApi?.buildImportPreview || !importApi?.applyImport) {
    setHistoricalImportStatus("El módulo de importación no está disponible.", "error");
    return;
  }
  const packages = bundledPackages.length ? bundledPackages : await probeBundledPackages();
  if (!packages.length) {
    setHistoricalImportStatus(
      "No hay paquetes de datos en ./data/: falta _manifest.json y ningún paquete conocido responde. Importa el JSON desde el archivo local.",
      "error"
    );
    return;
  }
  const originalLabel = button?.textContent || "Cargar paquetes incluidos";
  if (button) { button.disabled = true; button.textContent = "Cargando…"; }
  try {
    await ensureHistoricalDataset();
    let merged = readHistoricalDataset();
    let loaded = 0;
    let accepted = 0;
    const skipped = [];
    for (const name of packages) {
      let content;
      try {
        const response = await fetch(`./data/${name}`, { cache: "no-store" });
        if (!response.ok) { skipped.push(`${name} (HTTP ${response.status})`); continue; }
        content = await response.text();
      } catch (error) {
        skipped.push(`${name} (${error?.message || "error de red"})`);
        continue;
      }
      const preview = await importApi.buildImportPreview({ content, fileName: name, existingRecords: merged });
      if (!preview?.ok) { skipped.push(`${name} (formato no reconocido)`); continue; }
      merged = importApi.applyImport(preview, merged).records;
      loaded += 1;
      accepted += preview.summary.accepted;
    }
    if (loaded === 0) {
      setHistoricalImportStatus(`No se pudo cargar ningún paquete. ${skipped.join(" · ")}`, "error");
      return;
    }
    if (!datasetStore) {
      throw new Error("El almacenamiento local no está disponible: los partidos no se guardarían.");
    }
    await datasetStore.replaceAll(merged);
    const status = datasetStore.status?.() || {};
    if (status.error) throw new Error(`No se pudo guardar el dataset: ${status.error}`);
    if (status.count !== merged.length) {
      throw new Error(`Se guardaron ${status.count} de ${merged.length} partidos.`);
    }
    historicalCache = datasetStore.getAll();
    await refreshHistoricalViews();
    setHistoricalImportStatus(
      `Paquetes cargados: ${loaded} archivo(s), ${accepted} partidos aceptados. Total guardado: ${status.count}. Procedencia declarada por el usuario, no verificada.${
        skipped.length ? ` Omitidos: ${skipped.join(" · ")}` : ""
      }${status.warning ? ` ${status.warning}` : ""}`,
      "ok"
    );
  } catch (error) {
    setHistoricalImportStatus(error?.message || "No se pudieron cargar los paquetes incluidos.", "error");
  } finally {
    if (button) { button.disabled = false; button.textContent = originalLabel; }
  }
}

$("#historical-load-bundled")?.addEventListener("click", loadBundledPackages);

$("#historical-matches-list")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-analyze-historical]");
  if (button) analyzeHistoricalMatch(button.dataset.analyzeHistorical);
});

for (const selector of ["#hist-filter-query", "#hist-filter-competition", "#hist-filter-season", "#hist-filter-date", "#hist-filter-state"]) {
  const el = $(selector);
  if (!el) continue;
  el.addEventListener("input", () => renderHistoricalMatches());
  el.addEventListener("change", () => renderHistoricalMatches());
}

$("#hist-filter-clear")?.addEventListener("click", clearHistoricalFilters);

function renderMatchReport(report) {
  const output = $("#match-report-output");
  if (!output) return;
  if (!report) {
    output.innerHTML = "";
    lastMatchReport = null;
    return;
  }

  const provenanceTone = report.provenance.origin === "REAL" ? "green" : "warning";
  const notes = report.notes.length
    ? `<ul class="report-notes">${report.notes.map((note) => `<li>${esc(note)}</li>`).join("")}</ul>`
    : "";
  const competition = scopeLabel(report);
  const h2h = report.headToHead;
  const reference = report.reference ?? { utcLabel: report.referenceDate, zoneLabel: null };
  const referenceLabel = reference.zoneLabel ? `${reference.zoneLabel} · ${reference.utcLabel}` : reference.utcLabel;

  const families = report.families
    .map((family) => ({ ...family, markets: family.markets.filter((market) => isMarketSelected(market.id)) }))
    .filter((family) => family.markets.length > 0)
    .map((family) => {
      const availableMarkets = family.markets.filter((market) => market.available);
      const insufficientMarkets = family.markets.filter((market) => !market.available);
      const settlement = family.settlement?.id ? ` · tarjetas: ${family.settlement.label ?? family.settlement.id}` : "";
      const body = availableMarkets.length
        ? `<div class="report-market-grid">${availableMarkets.map(renderMarketCard).join("")}</div>`
        : '<p class="subtle tiny">Ningún mercado de esta familia tiene muestra suficiente.</p>';
      const missing = insufficientMarkets.length
        ? `<details class="report-missing"><summary>${insufficientMarkets.length} ${insufficientMarkets.length === 1 ? "mercado" : "mercados"} con datos insuficientes</summary><ul>${insufficientMarkets
            .map(
              (market) =>
                `<li><b>${esc(market.label)}</b> — ${esc(market.reason || "Datos insuficientes.")}<br><span class="subtle tiny">${esc(
                  market.importHint || ""
                )}</span></li>`
            )
            .join("")}</ul></details>`
        : "";
      const firstWithData = report.families.find((candidate) => candidate.available > 0);
      const open = family === firstWithData;
      return `<details class="report-family" ${open ? "open" : ""}>
        <summary><b>${esc(family.label)}</b> · ${family.available}/${family.total} ${family.total === 1 ? "mercado" : "mercados"} con datos${esc(settlement)}</summary>
        ${body}${missing}
      </details>`;
    })
    .join("");

  lastMatchReport = { report, competition };
  output.innerHTML = `
    <div class="report-head">
      <div>
        <h4>${esc(report.teams.home.name)} vs ${esc(report.teams.away.name)}</h4>
        <p class="subtle tiny">${esc(competition)} · kickoff ${esc(referenceLabel)}</p>
      </div>
      <div class="report-head-actions">
        <span class="tag ${provenanceTone}">${esc(report.provenance.label)}</span>
        <button class="secondary-btn small" type="button" data-report-action="save">Guardar informe</button>
        <button class="secondary-btn small" type="button" data-report-action="copy">Copiar informe</button>
      </div>
    </div>
    ${renderHistoricalBanner()}
    ${blockedBanner(report)}
    ${notes}
    ${traceabilityBlock(report)}
    <div class="report-data-grid">
      ${reportTeamCard(report.teams.home, "local")}
      ${reportTeamCard(report.teams.away, "visitante")}
    </div>
    <p class="report-h2h">Enfrentamientos registrados: <b>${h2h.matches}</b> · ${h2h.homeWins} victorias del local · ${h2h.draws} empates · ${h2h.awayWins} del visitante.</p>
    ${renderMarketSelector(report)}
    <div class="report-families">${families || '<p class="subtle">Sin mercados seleccionados. Activa alguno en el selector de mercados.</p>'}</div>
    <p class="report-disclaimer">Modelo <b>NO VALIDADO</b>: las probabilidades son estimaciones del histórico disponible y ninguna selección es garantía de beneficio. Las cuotas las introduces tú; sin cuota verificable no hay valor calculable.</p>`;
}

function reportMarketById(id) {
  if (!matchReport?.evaluation) return null;
  for (const family of matchReport.evaluation.families) {
    const market = family.markets.find((entry) => entry.id === id);
    if (market) return market;
  }
  return null;
}

$("#match-report-output")?.addEventListener("click", (event) => {
  if (event.target.closest("[data-report-action='copy']")) copyMatchReport();
  if (event.target.closest("[data-report-action='save']")) saveMatchReport();

  const bulk = event.target.closest("[data-market-bulk]");
  if (bulk && lastMatchReport) {
    const mode = bulk.dataset.marketBulk;
    if (mode === "all") setMarketSelection(null);
    else if (mode === "available") setMarketSelection(marketIdsOf(lastMatchReport.report, { onlyAvailable: true }));
    else setMarketSelection([]);
    return;
  }

  const chip = event.target.closest("[data-market-family]");
  if (chip && lastMatchReport) {
    const family = lastMatchReport.report.families.find((candidate) => String(candidate.id) === chip.dataset.marketFamily);
    if (!family) return;
    const ids = new Set(marketSelection === null ? marketIdsOf(lastMatchReport.report) : marketSelection);
    const allOn = family.markets.every((market) => ids.has(String(market.id)));
    for (const market of family.markets) {
      if (allOn) ids.delete(String(market.id));
      else ids.add(String(market.id));
    }
    setMarketSelection([...ids]);
  }
});

$("#match-report-output")?.addEventListener("change", (event) => {
  const input = event.target.closest("[data-market-select]");
  if (!input || !lastMatchReport) return;
  const ids = new Set(marketSelection === null ? marketIdsOf(lastMatchReport.report) : marketSelection);
  if (input.checked) ids.add(String(input.dataset.marketSelect));
  else ids.delete(String(input.dataset.marketSelect));
  setMarketSelection([...ids]);
});

/**
 * Un informe guardado es una foto: se muestra tal como se publicó, sin
 * recalcular, para poder auditarlo aunque los históricos cambien después.
 */
function renderSavedSnapshot(entry) {
  const detail = $("#report-log-detail");
  if (!detail) return;
  if (!entry) {
    detail.innerHTML = "";
    return;
  }
  const blocks = (entry.markets ?? []).map((market) => {
    const selections = (market.selections ?? [])
      .map((selection) => {
        // Sin la devolución, dos líneas con la misma probabilidad mostraban cuotas
        // justas distintas y parecía un error de cálculo.
        const refund = Number(selection.push);
        const refundNote = Number.isFinite(refund) && refund > 0.0001
          ? ` · devolución ${(refund * 100).toFixed(1)}%`
          : "";
        return `<li>${esc(selection.label)} · ${(Number(selection.probability) * 100).toFixed(1)}%${refundNote} · justa ${Number.isFinite(Number(selection.fairOdds)) ? Number(selection.fairOdds).toFixed(2) : "—"}</li>`;
      })
      .join("");
    return `<article class="snapshot-market">
      <b>${esc(market.label ?? "—")}</b>
      <span class="tag neutral">${esc(String(market.familyId ?? "").toUpperCase())}${market.model ? ` · ${esc(market.model)}` : ""}</span>
      ${selections ? `<ul>${selections}</ul>` : '<p class="subtle tiny">Sin selecciones publicadas.</p>'}
    </article>`;
  }).join("");
  const checksum = entry.manifest?.checksum ?? "sin manifiesto";
  detail.innerHTML = `
    <article class="panel">
      <div class="panel-head"><div><div class="eyebrow">FOTO GUARDADA</div><h3>${esc(entry.teams?.home?.name ?? "—")} vs ${esc(entry.teams?.away?.name ?? "—")}</h3></div><span class="tag neutral">${(entry.markets ?? []).length} mercados</span></div>
      ${entry.retrospective ? `<div class="report-historical-banner"><b>${esc(entry.retrospective.label ?? "INFORME RETROSPECTIVO — PARTIDO FINALIZADO")}</b><p>Resultado real: ${esc(entry.retrospective.result ?? "no disponible")} · ${esc(entry.retrospective.day ?? "fecha no disponible")}</p></div>` : ""}
      <p class="subtle tiny snapshot-meta">${esc(entry.competition ?? `Liga ${entry.leagueId ?? "?"}`)} · ${entry.retrospective?.day ? `partido ${esc(entry.retrospective.day)}` : `kickoff ${esc(String(entry.kickoff ?? "—").replace("T", " ").slice(0, 16))}`} · ${esc(entry.provenance?.label ?? "sin procedencia")} · ${esc(checksum)}</p>
      <p class="subtle tiny">Esta foto no se recalcula: refleja lo que el modelo publicó cuando se guardó. Sin resultados verificados no se calcula ROI ni calibración.</p>
      ${blocks ? `<div class="snapshot-markets">${blocks}</div>` : '<p class="subtle">El informe se guardó sin mercados publicados.</p>'}
    </article>`;
  detail.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

$("#report-log-list")?.addEventListener("click", (event) => {
  const view = event.target.closest("[data-report-log-view]");
  if (view) {
    const entry = readReportLog().find((item) => item.id === view.dataset.reportLogView) ?? null;
    renderSavedSnapshot(entry);
    return;
  }
  const button = event.target.closest("[data-report-log-delete]");
  if (button) deleteReportSnapshot(button.dataset.reportLogDelete);
});

/**
 * El contexto histórico solo vale mientras el formulario siga describiendo ese
 * partido: si el usuario cambia de equipos o de fecha, deja de aplicarse.
 */
function historicalContextMatchesForm() {
  const record = historicalContext?.record;
  if (!record) return false;
  const same = (input, name) => String(input ?? "").trim().toLowerCase() === String(name ?? "").trim().toLowerCase();
  return (
    same($("#report-home")?.value, record.homeTeamName) &&
    same($("#report-away")?.value, record.awayTeamName) &&
    String($("#report-date")?.value ?? "") === String(record.date ?? "").slice(0, 10)
  );
}

$("#match-report-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingHistoricalAnalyze && !historicalContextMatchesForm()) historicalContext = null;
  await generateMatchReport();
});

/**
 * Único punto de entrada del informe: lo usan el formulario y «Analizar
 * partido». Espera a que el dataset esté cargado, limpia el informe anterior
 * antes de calcular y nunca deja la vista leyendo una caché vacía.
 */
async function generateMatchReport() {
  const dataset = await ensureHistoricalDataset();
  matchReport = null;
  renderMatchReport(null);
  renderReportDatasetHint(dataset);

  const [reportApi, intakeApi, timeApi] = await Promise.all([loadReportApi(), loadIntakeApi(), loadTimeApi()]);

  if (!intakeApi?.prepareReportRequest) {
    setMatchReportStatus("El módulo de informes no está disponible: recarga la página.", "warning");
    return null;
  }

  const dateValue = $("#report-date")?.value;
  const timeValue = $("#report-time")?.value || "12:00";
  const timeZone = $("#report-zone")?.value || timeApi?.DEFAULT_TIME_ZONE || "America/Bogota";
  const kickoff = dateValue
    ? timeApi?.zonedDateTimeToUtc?.({ date: dateValue, time: timeValue, timeZone }) ?? null
    : null;

  const intake = intakeApi.prepareReportRequest({
    dataset,
    home: $("#report-home")?.value,
    away: $("#report-away")?.value,
    kickoff
  });

  // Si el almacenamiento falló, esa es la causa real: no se disfraza de
  // «no hay históricos» ni se inventan datos.
  if (!dataset.length && historicalLoadError) {
    setMatchReportStatus(
      `No se pudo leer el almacenamiento local: ${historicalLoadError}. Recarga la página o revisa el almacenamiento del navegador; no se analiza sin datos.`,
      "warning"
    );
    return null;
  }
  if (!intake.ok) {
    setMatchReportStatus(intake.message, "warning");
    return null;
  }
  if (!reportApi?.buildMatchReport) {
    setMatchReportStatus("El módulo de informes no está disponible todavía: recarga la página.", "warning");
    return null;
  }

  try {
    matchReport = reportApi.buildMatchReport({
      dataset,
      homeTeamId: intake.homeTeamId,
      awayTeamId: intake.awayTeamId,
      kickoff,
      timeZone,
      leagueId: $("#report-competition")?.value || null,
      season: $("#report-season")?.value || null,
      leagueLabel: leagueName,
      cardSettlement: $("#report-settlement")?.value || "STANDARD",
      manifests: window.AXIOM_IMPORT_STATE?.manifests || []
    });
  } catch (error) {
    matchReport = null;
    setMatchReportStatus(`No se pudo generar el informe: ${error?.message || "error desconocido"}.`, "warning");
    return null;
  }

  const summary = matchReport.evaluation?.summary ?? { available: 0, insufficient: 0 };
  if (matchReport.blocked) {
    setMatchReportStatus(
      "Informe bloqueado: hay datos reales y de prueba mezclados; no se publican probabilidades ni EV.",
      "warning"
    );
  } else if (summary.available === 0) {
    setMatchReportStatus(
      `Ningún mercado tiene muestra suficiente para este alcance. ${matchReport.provenance.label}. Importa más partidos o cambia competición/temporada.`,
      "warning"
    );
  } else {
    setMatchReportStatus(
      `Informe listo: ${summary.available} mercados con datos y ${summary.insufficient} con datos insuficientes. ${matchReport.provenance.label}.`,
      ""
    );
  }
  renderMatchReport(matchReport);
  return matchReport;
}

$("#match-report-output")?.addEventListener("input", (event) => {
  const input = event.target.closest(".market-odds-input");
  if (!input || !matchReport) return;
  const market = reportMarketById(input.dataset.market);
  const selection = market?.probabilities?.[Number(input.dataset.index)];
  if (!selection) return;

  const odds = Number(input.value);
  selection.userOdds = Number.isFinite(odds) && odds > 1 ? odds : null;

  const ev = marketEv(selection.probability, selection.userOdds, selection.push);
  const cell = input.closest("tr")?.querySelector(".market-ev");
  if (cell) {
    cell.textContent = ev === null ? "—" : `${(ev * 100).toFixed(1)}%`;
    cell.classList.toggle("ev-positive", ev !== null && ev > 0);
    cell.classList.toggle("ev-negative", ev !== null && ev <= 0);
  }
});

function resolveTeamId(value, dataset) {
  const resolution = resolveTeamCandidates(value, dataset);
  return resolution.reason === "ambiguous" ? null : resolution.id;
}

/**
 * Resuelve un equipo por ID o nombre con `engine/team-resolver.js`: tolera
 * tildes, mayúsculas, abreviaturas y nombres incompletos. Un nombre que
 * coincide con dos IDs distintos es ambiguo y devuelve los candidatos en vez
 * de elegir uno al azar.
 */
let teamResolverRecovery = null;

/**
 * Si el arranque del motor falló, el resolutor se carga por su cuenta: es un
 * módulo sin dependencias, y sin él el formulario no reconocería ni un nombre
 * exacto. Se intenta una sola vez.
 */
function recoverTeamResolver() {
  if (window.AXIOM_TEAMS?.resolveTeam) return Promise.resolve(window.AXIOM_TEAMS);
  if (!teamResolverRecovery) {
    teamResolverRecovery = import("./engine/team-resolver.js").catch(() => null);
  }
  return teamResolverRecovery.then((module) => {
    // Se republica en cada intento: si el bootstrap sobrescribió el espacio de
    // nombres, el módulo ya cargado basta para volver a resolver equipos.
    if (!window.AXIOM_TEAMS && module && typeof module.resolveTeam === "function") window.AXIOM_TEAMS = { ...module };
    return window.AXIOM_TEAMS ?? null;
  });
}

function resolveTeamCandidates(value, dataset) {
  const resolver = window.AXIOM_TEAMS;
  if (resolver && typeof resolver.resolveTeam === "function") return resolver.resolveTeam(value, dataset);
  recoverTeamResolver();
  return { id: null, candidates: [], suggestions: [], reason: "engine-missing" };
}

/** Mensaje para un equipo que no se puede resolver sin ambigüedad. */
function teamResolutionMessage(label, resolution) {
  if (resolution.reason === "ambiguous") {
    const options = resolution.candidates.map((candidate) => `${candidate.name} (ID ${candidate.id})`).join(", ");
    return `El ${label} coincide con varios equipos: ${options}. Escribe el ID numérico para desambiguar.`;
  }
  if (resolution.reason === "engine-missing") {
    return `El motor de análisis no está cargado: recarga la página para buscar equipos por nombre.`;
  }
  if (resolution.reason === "unknown-id") {
    return `El ID indicado para el ${label} no existe en los históricos importados.`;
  }
  const suggestions = (resolution.suggestions || []).map((candidate) => candidate.name);
  if (suggestions.length) {
    return `No se encontró el ${label} en los históricos. ¿Quisiste decir: ${suggestions.join(", ")}?`;
  }
  return `No se encontró el ${label} en los históricos (usa un nombre de la lista o su ID).`;
}

function marketEv(probability, odds, push = 0) {
  const engine = window.AXIOM_MARKETS;
  if (!engine || typeof engine.expectedValue !== "function") return null;
  return engine.expectedValue(probability, odds, push);
}

function confidenceBadge(confidence) {
  const level = String(confidence?.level || "INSUFICIENTE").toLowerCase();
  return `<span class="confidence-badge level-${esc(level)}">${esc(level.toUpperCase())}</span>`;
}

function renderMarketCard(market) {
  if (!market.available) {
    return `<article class="market-result-card is-insufficient">
      <div class="market-result-head"><b>${esc(market.label)}</b><span class="tag warning">DATOS INSUFICIENTES</span></div>
      <p>${esc(market.reason || "Datos insuficientes.")}</p>
      <p class="market-no-recommendation">No evaluable: no es una recomendación ni se le puede asignar valor esperado.</p>
    </article>`;
  }

  const rows = market.probabilities.map((selection, index) => {
    const odds = Number(selection.userOdds);
    const refund = Number.isFinite(selection.push) ? selection.push : 0;
    const ev = marketEv(selection.probability, odds, refund);
    const refundNote = refund > 0.0001
      ? `<small class="market-push">devolución ${(refund * 100).toFixed(1)}%</small>`
      : "";
    return `<tr>
      <td>${esc(selection.label)}</td>
      <td>${(selection.probability * 100).toFixed(1)}%${refundNote}</td>
      <td>${Number.isFinite(selection.fairOdds) ? selection.fairOdds.toFixed(2) : "—"}</td>
      <td><input type="number" min="1.01" step="0.01" class="market-odds-input" data-market="${esc(market.id)}" data-index="${index}" value="${Number.isFinite(odds) && odds > 1 ? odds : ""}" placeholder="cuota"></td>
      <td class="market-ev ${ev === null ? "" : ev > 0 ? "ev-positive" : "ev-negative"}">${ev === null ? "—" : `${(ev * 100).toFixed(1)}%`}</td>
    </tr>`;
  }).join("");

  const sample = market.sample || {};
  const coverage = Math.round((Number(sample.coverage) || 0) * 100);
  const sampleMatches = Number.isFinite(Number(sample.matches))
    ? Number(sample.matches)
    : Number.isFinite(Number(sample.home)) || Number.isFinite(Number(sample.away))
      ? `${Number(sample.home) || 0}+${Number(sample.away) || 0}`
      : 0;
  return `<article class="market-result-card">
    <div class="market-result-head"><b>${esc(market.label)}</b>${confidenceBadge(market.confidence)}</div>
    <table class="market-table">
      <thead><tr><th>Selección</th><th>Prob.</th><th>Cuota justa</th><th>Tu cuota</th><th>EV</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="market-meta">Modelo: ${esc(market.model)} · Muestra: ${esc(String(sampleMatches))} partidos · Cobertura: ${coverage}% · ${esc(market.validation?.status || "NO_VALIDADO")}</p>
  </article>`;
}

function renderMarketTabs() {
  const container = $("#stat-markets-tabs");
  if (!container) return;
  container.innerHTML = MARKET_FAMILY_TABS.map(
    (tab) => `<button type="button" role="tab" class="market-tab${tab.id === statMarketsFamily ? " is-active" : ""}" data-family="${tab.id}" aria-selected="${tab.id === statMarketsFamily}">${tab.label}</button>`
  ).join("");
}

function renderMarketResults() {
  const container = $("#stat-markets-results");
  if (!container) return;

  if (!statMarketsEvaluation) {
    container.innerHTML = '<p class="historical-empty">Sin evaluación. Introduce dos equipos con históricos que incluyan estadísticas.</p>';
    return;
  }

  const family = statMarketsEvaluation.families.find((entry) => entry.id === statMarketsFamily);
  if (!family) {
    container.innerHTML = '<p class="historical-empty">Familia no disponible.</p>';
    return;
  }

  const header = `<div class="market-family-head">
    <span>${esc(family.label)}</span>
    <span class="market-family-summary">${family.summary.available} disponibles · ${family.summary.insufficient} con datos insuficientes</span>
  </div>`;

  container.innerHTML = `${header}
    ${family.markets.map(renderMarketCard).join("")}
    <div class="form-actions"><button type="button" class="secondary-btn" id="stat-markets-validate">Validar familia (walk-forward)</button></div>`;
}

$("#stat-markets-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const markets = window.AXIOM_MARKETS;
  if (!markets?.evaluateMarkets) return;

  const dataset = readHistoricalDataset();
  if (dataset.length === 0) {
    $("#stat-markets-status").textContent = "No hay históricos guardados en este dispositivo.";
    return;
  }

  const homeTeamId = resolveTeamId($("#stat-markets-home")?.value, dataset);
  const awayTeamId = resolveTeamId($("#stat-markets-away")?.value, dataset);
  if (homeTeamId === null || awayTeamId === null) {
    $("#stat-markets-status").textContent = "No se encontró alguno de los equipos en los históricos (usa el ID o el nombre exacto).";
    return;
  }

  const referenceInput = $("#stat-markets-reference")?.value;
  const referenceDate = referenceInput
    ? new Date(`${referenceInput}T23:59:59.999Z`).toISOString()
    : new Date().toISOString();
  const leagueValue = Number($("#stat-markets-league")?.value);
  const settlement = $("#stat-markets-settlement")?.value || "STANDARD";

  try {
    statMarketsEvaluation = markets.evaluateMarkets({
      homeTeamId,
      awayTeamId,
      leagueId: Number.isFinite(leagueValue) && leagueValue > 0 ? leagueValue : null,
      referenceDate,
      dataset,
      cardSettlement: settlement
    });
  } catch (error) {
    statMarketsEvaluation = null;
    $("#stat-markets-status").textContent = `No se pudo evaluar: ${error?.message || "error desconocido"}.`;
    return;
  }

  const summary = statMarketsEvaluation.summary;
  const settlementNote = statMarketsEvaluation.cardSettlement?.applied
    ? ` Tarjetas: ${statMarketsEvaluation.cardSettlement.label}.`
    : "";
  $("#stat-markets-status").textContent = `Evaluación lista: ${summary.available} mercados con datos, ${summary.insufficient} con datos insuficientes.${settlementNote} Referencia: ${referenceDate.slice(0, 10)}.`;
  renderMarketTabs();
  renderMarketResults();
});

$("#stat-markets-tabs")?.addEventListener("click", (event) => {
  const button = event.target.closest(".market-tab");
  if (!button) return;
  statMarketsFamily = button.dataset.family;
  renderMarketTabs();
  renderMarketResults();
});

$("#stat-markets-results")?.addEventListener("input", (event) => {
  const input = event.target.closest(".market-odds-input");
  if (!input || !statMarketsEvaluation) return;
  const family = statMarketsEvaluation.families.find((entry) => entry.id === statMarketsFamily);
  const market = family?.markets.find((entry) => entry.id === input.dataset.market);
  const selection = market?.probabilities[Number(input.dataset.index)];
  if (!selection) return;

  const odds = Number(input.value);
  selection.userOdds = Number.isFinite(odds) && odds > 1 ? odds : null;
  const ev = marketEv(selection.probability, selection.userOdds, selection.push);
  const cell = input.closest("tr")?.querySelector(".market-ev");
  if (cell) {
    cell.textContent = ev === null ? "—" : `${(ev * 100).toFixed(1)}%`;
    cell.classList.toggle("ev-positive", ev !== null && ev > 0);
    cell.classList.toggle("ev-negative", ev !== null && ev <= 0);
  }
});

$("#stat-markets-results")?.addEventListener("click", (event) => {
  if (!event.target.closest("#stat-markets-validate")) return;
  const markets = window.AXIOM_MARKETS;
  const output = $("#stat-markets-validation");
  if (!output || !markets?.validateFamily) return;

  const result = markets.validateFamily({
    dataset: readHistoricalDataset(),
    family: statMarketsFamily,
    cardSettlement: $("#stat-markets-settlement")?.value || "STANDARD"
  });
  const metrics = [
    `${result.evaluated ?? 0} predicciones fuera de muestra`,
    Number.isFinite(result.brier) ? `Brier ${result.brier.toFixed(4)}` : "Brier N/D",
    Number.isFinite(result.logLoss) ? `Log-Loss ${result.logLoss.toFixed(4)}` : "Log-Loss N/D",
    Number.isFinite(result.ece) ? `ECE ${result.ece.toFixed(4)}` : "ECE N/D"
  ];
  output.innerHTML = `<p class="market-validation-status">${esc(result.status)}</p><ul class="historical-seasons">${metrics.map((item) => `<li>${esc(item)}</li>`).join("")}${result.reasons.map((reason) => `<li>${esc(reason)}</li>`).join("")}</ul>`;
});

$("#historical-stats-preview-btn")?.addEventListener("click", async () => {
  const file = $("#historical-stats-file")?.files?.[0];
  const status = (message, tone = "") => setHistoricalImportStatus(message, tone);
  if (!file) return status("Selecciona un archivo de estadísticas.", "error");
  const sizeError = importSizeError(file);
  if (sizeError) return status(sizeError, "error");
  const importApi = window.AXIOM_IMPORT;
  if (!importApi?.buildStatsPreview) return status("El módulo de estadísticas no está disponible.", "error");

  try {
    const content = await file.text();
    pendingStatsPreview = await importApi.buildStatsPreview({
      content,
      fileName: file.name,
      existingRecords: readHistoricalDataset()
    });
    const container = $("#historical-stats-preview");
    if (container) {
      container.hidden = false;
      container.innerHTML = `<div class="historical-metrics">
          <span><b>${pendingStatsPreview.applicable.length}</b> aplicables</span>
          <span><b>${pendingStatsPreview.unmatched.length}</b> sin partido</span>
          <span><b>${pendingStatsPreview.conflicts.length}</b> conflictos</span>
          <span><b>${pendingStatsPreview.duplicates.length}</b> duplicados</span>
        </div>
        <p>${esc(pendingStatsPreview.blockers.join(" ") || "Listo para confirmar.")}</p>
        ${pendingStatsPreview.unmatched.length ? `<p class="subtle tiny">Sin partido importado: ${idList(pendingStatsPreview.unmatched)}. Importa antes los históricos de esos fixtureId.</p>` : ""}
        ${pendingStatsPreview.conflicts.length ? `<p class="subtle tiny">Ya tienen estadísticas distintas (no se sobrescriben): ${idList(pendingStatsPreview.conflicts)}.</p>` : ""}
        ${pendingStatsPreview.duplicates.length ? `<p class="subtle tiny">Ya tienen las mismas estadísticas: ${idList(pendingStatsPreview.duplicates)}.</p>` : ""}`;
    }
    const confirm = $("#historical-stats-confirm-btn");
    if (confirm) confirm.disabled = !pendingStatsPreview.ok;
    status(
      pendingStatsPreview.ok
        ? `Estadísticas listas: ${pendingStatsPreview.applicable.length} partidos se enriquecerán.`
        : `Estadísticas bloqueadas: ${pendingStatsPreview.blockers.join(" ")}`,
      pendingStatsPreview.ok ? "ok" : "error"
    );
  } catch (error) {
    pendingStatsPreview = null;
    status(error?.message || "No se pudo leer el archivo de estadísticas.", "error");
  }
});

$("#historical-stats-confirm-btn")?.addEventListener("click", async () => {
  const importApi = window.AXIOM_IMPORT;
  if (!pendingStatsPreview?.ok || !importApi?.applyStatsImport) return;
  try {
    const updated = importApi.applyStatsImport(pendingStatsPreview, readHistoricalDataset());
    await initHistoricalStore();
    if (datasetStore) await datasetStore.replaceAll(updated);
    historicalCache = updated;
    const applied = pendingStatsPreview.applicable.length;
    pendingStatsPreview = null;
    const container = $("#historical-stats-preview");
    if (container) { container.hidden = true; container.innerHTML = ""; }
    const confirm = $("#historical-stats-confirm-btn");
    if (confirm) confirm.disabled = true;
    await refreshHistoricalViews();
    setHistoricalImportStatus(`Estadísticas importadas en ${applied} partidos. Ya puedes evaluar corners, tarjetas y tiros.`, "ok");
  } catch (error) {
    setHistoricalImportStatus(error?.message || "No se pudieron guardar las estadísticas.", "error");
  }
});

window.addEventListener("axiom:history-ready", () => { refreshHistoricalViews(); });

probeBundledPackages();
recoverTeamResolver();

["axiom:engine-ready", "axiom:engine-failed", "axiom:engine-loading"].forEach((type) => {
  window.addEventListener(type, () => {
    const state = engineState();
    renderEngineNotice(state);
    if (type === "axiom:engine-ready") {
      refreshDerivedPanels();
      refreshHistoricalViews();
      filterFixtures();
    }
  });
});

renderEngineNotice();

// Si el arranque no llega ni a ejecutarse no habrá ningún evento: se avisa igual.
setTimeout(() => {
  const state = window.AXIOM_ENGINE_STATE;
  if (!state) {
    renderEngineNotice({
      status: "failed",
      attempts: 1,
      slow: false,
      version: 0,
      finishedAt: new Date().toISOString(),
      failures: [{ module: "./engine/bootstrap.js", label: "arranque", reason: "El arranque no llegó a ejecutarse" }]
    });
  } else if (state.status === "loading" && !state.slow) {
    renderEngineNotice({ ...state, slow: true });
  }
}, 12000);
refreshDerivedPanels();
// Los históricos se cargan al arrancar, no solo cuando el motor termina: el
// formulario y el listado de equipos deben estar listos aunque el motor falle.
refreshHistoricalViews();
