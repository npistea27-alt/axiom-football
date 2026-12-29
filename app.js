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
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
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

function renderFixturesList(fixtures) {
  const container = $("#fixtures-list");
  if (!container) return;

  if (!API_BASE) {
    container.className = "empty-state large";
    container.innerHTML = `<div class="empty-icon">◷</div><h3>Esperando conexión al Worker</h3><p>Configura <code>apiBaseUrl</code> en <code>config.js</code> con la URL de tu Cloudflare Worker para cargar los partidos verificados de las próximas 24 horas en horario de Colombia.</p><button class="secondary-btn" type="button" data-go-inline="sistema">Ver estado de conexión</button>`;
    const btn = container.querySelector("[data-go-inline]");
    if (btn) btn.addEventListener("click", () => showView("sistema"));
    return;
  }

  if (!fixtures.length) {
    container.className = "empty-state large";
    container.innerHTML = `<div class="empty-icon">◷</div><h3>Sin partidos para este filtro</h3><p>No hay encuentros en las próximas 24 horas que coincidan con tu búsqueda o competición seleccionada.</p>`;
    return;
  }

  const groups = new Map();
  fixtures.forEach((f) => {
    const league = f.league || "Otra competición";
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

function filterFixtures() {
  if (!API_BASE) return;
  const query = normalizeText($("#fixture-search")?.value || "");
  const selectedComp = normalizeText($("#competition-filter")?.value || "");

  const filtered = allFixtures.filter((f) => {
    const matchesComp = !selectedComp || normalizeText(f.league) === selectedComp;
    if (!matchesComp) return false;
    if (!query) return true;
    const haystack = normalizeText(`${f.home?.name || ""} ${f.away?.name || ""} ${f.league || ""} ${f.country || ""}`);
    return haystack.includes(query);
  });

  renderFixturesList(filtered);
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

async function loadData(isManual = false) {
  if (!API_BASE) {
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
      setInicioNotice("No se pudieron actualizar los partidos", errMsg);
      updateSystemCard(health, body.cache || null, errMsg);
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

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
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

const MANUAL_ENGINE_ERROR =
  "El motor de cálculo aún no está disponible. Recarga la página e inténtalo de nuevo.";

function runManualEngine(input) {
  const engine = window.AXIOM_ANALYTICS;
  if (!engine || typeof engine.runManualAnalysis !== "function") {
    throw new Error(MANUAL_ENGINE_ERROR);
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

function renderSelectedMatchAnalysis(fixture) {
  const container = $("#match-analysis-container");
  if (!container || !fixture) return;
  const analytics = window.AXIOM_ANALYTICS;
  if (!analytics || typeof analytics.analyzeMatch !== "function") {
    container.innerHTML = `<div class="axiom-card axiom-state-loading">Cargando motor de análisis...</div>`;
    return;
  }
  const analysis = analytics.analyzeMatch({
    fixtureId: fixture.id,
    leagueId: fixture.leagueId ?? null,
    league: fixture.league || "",
    homeTeamId: fixture.home?.id ?? null,
    awayTeamId: fixture.away?.id ?? null,
    homeTeam: fixture.home?.name || "Local",
    awayTeam: fixture.away?.name || "Visitante",
    ...buildStrengthAwareInputs(fixture),
    referenceDate: fixture.date || new Date().toISOString(),
    isModelValidated: false
  });
  container.innerHTML = `${analytics.renderMatchAnalysisCard(analysis, "AVAILABLE")}
    <div class="axiom-analysis-actions" style="margin-top:10px;display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
      <button class="secondary-btn" type="button" id="log-analysis-btn">Registrar análisis en seguimiento</button>
      <span class="axiom-badge axiom-badge-warn">MODELO NO VALIDADO</span>
    </div>`;
  const logBtn = $("#log-analysis-btn");
  if (logBtn) {
    logBtn.addEventListener("click", () => {
      const entry = {
        id: `analysis-${fixture.id}-${Date.now()}`,
        fixtureId: fixture.id,
        match: `${fixture.home?.name || "Local"} vs ${fixture.away?.name || "Visitante"}`,
        competition: fixture.league || "—",
        market: "Análisis completo (1X2 / O-U / BTTS)",
        selection: analysis.status === "OK" ? "Con probabilidades" : "SIN APUESTA",
        odds: null,
        stake: 0,
        status: "pending",
        result: null,
        analyzedAt: new Date().toISOString(),
        modelVersion: "axiom-dc-v2",
        dataOrigin: analysis.prediction?.sampleSize?.home >= 8 && analysis.prediction?.sampleSize?.away >= 8 ? "REAL" : "UNAVAILABLE",
        validationStatus: "MODELO NO VALIDADO",
        probabilities: analysis.prediction?.probabilities || null,
        expectedGoals: analysis.prediction?.expectedGoals || null,
        notes: analysis.conclusion || ""
      };
      const existing = readBets();
      const record = {
        ...entry,
        status: "elegida",
        statusLabel: "Análisis guardado · no es una apuesta",
        mode: "Análisis",
        odds: "",
        stake: "",
        created: entry.analyzedAt
      };
      existing.unshift(record);
      if (saveBets(existing)) {
        renderBets();
        renderHistory();
        logBtn.disabled = true;
        logBtn.textContent = "Registrado en Seguimiento";
        showBetFeedback("Análisis guardado localmente. No se ha registrado como apuesta confirmada.", "ok");
      }
    });
  }
  if (typeof container.scrollIntoView === "function") {
    container.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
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
    incompleteCount: checked?.summary?.incompleteCount || 0,
    brier1X2: "N/D", logLoss1X2: "N/D", evaluated: 0
  });
  const status = $("#historical-import-status");
  if (status) status.textContent = realMatches
    ? `${realMatches} partidos importados · ${leaguesCovered} ligas. La procedencia depende del archivo aportado; no está verificada criptográficamente.`
    : "No hay históricos reales cargados. Importa un JSON exportado desde API-Football.";
}


const HISTORICAL_KEY = "axiom-football-historical-dataset-v1";
function readHistoricalDataset() {
  try { const value = JSON.parse(localStorage.getItem(HISTORICAL_KEY) || "[]"); return Array.isArray(value) ? value : []; }
  catch { return []; }
}
function saveHistoricalDataset(records) {
  try { localStorage.setItem(HISTORICAL_KEY, JSON.stringify(records)); return true; }
  catch { setHistoricalImportStatus("No se pudo guardar: almacenamiento local lleno o bloqueado.", "error"); return false; }
}
function setHistoricalImportStatus(message, tone = "") {
  const el = $("#historical-import-status");
  if (el) { el.textContent = message; el.dataset.tone = tone; }
}
$("#historical-import-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = $("#historical-json-file")?.files?.[0];
  if (!file) return setHistoricalImportStatus("Selecciona un archivo JSON.", "error");
  if (!$("#historical-source-confirm")?.checked) return setHistoricalImportStatus("Confirma que el archivo procede de una exportación real de API-Football.", "error");
  try {
    const payload = JSON.parse(await file.text());
    const importedAt = new Date().toISOString();
    const apiShape = Array.isArray(payload?.response);
    const raw = Array.isArray(payload) ? payload : Array.isArray(payload?.records) ? payload.records : apiShape ? payload.response : null;
    if (!raw) throw new Error("Formato no reconocido: se espera un array, { records: [...] } o respuesta API-Football { response: [...] }.");
    const records = raw.map(item => {
      if (apiShape || item?.fixture) return window.AXIOM_HISTORY.normalizeApiFixture(item, { fetchedAt: importedAt, dataSource: "REAL" });
      return { ...item, fixtureId: item.fixtureId ?? item.matchId, dataSource: item.dataSource ?? item.source, fetchedAt: item.fetchedAt ?? item.ingestionTimestamp ?? importedAt };
    }).filter(Boolean);
    const result = window.AXIOM_HISTORY.validateHistoricalDataset(records);
    if (!result.summary.realCount || result.summary.incompleteCount || result.summary.duplicateCount) {
      throw new Error(`Validación rechazada: válidos ${result.summary.realCount}, incompletos ${result.summary.incompleteCount}, duplicados ${result.summary.duplicateCount}. Revisa IDs, liga, temporada, fecha, marcador y estado FT/AET/PEN.`);
    }
    const merged = new Map(readHistoricalDataset().map(r => [String(r.fixtureId ?? r.matchId), r]));
    for (const record of result.real) merged.set(String(record.fixtureId), record);
    const next = [...merged.values()];
    if (!saveHistoricalDataset(next)) return;
    $("#historical-import-form").reset();
    renderSystemQualityPanel();
    updateDashboardMetrics();
    setHistoricalImportStatus(`Importados ${result.summary.realCount} registros válidos. Total almacenado en este navegador: ${next.length}. Verifica la procedencia del archivo.`, "ok");
  } catch (error) { setHistoricalImportStatus(error?.message || "No se pudo leer el archivo.", "error"); }
});
$("#historical-clear-btn")?.addEventListener("click", () => {
  if (!confirm("¿Eliminar todos los históricos guardados en este dispositivo?")) return;
  localStorage.removeItem(HISTORICAL_KEY);
  renderSystemQualityPanel();
  updateDashboardMetrics();
  setHistoricalImportStatus("Históricos locales eliminados.");
});

const fixturesListEl = $("#fixtures-list");
if (fixturesListEl) {
  fixturesListEl.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-analyze-id]");
    if (!btn) return;
    const id = btn.getAttribute("data-analyze-id");
    const fixture = allFixtures.find((f) => String(f.id) === String(id));
    if (fixture) renderSelectedMatchAnalysis(fixture);
  });
}

function refreshDerivedPanels() {
  renderSystemQualityPanel();
  updateDashboardMetrics();
}

window.addEventListener("axiom:analytics-ready", refreshDerivedPanels);
window.addEventListener("axiom:history-ready", refreshDerivedPanels);
refreshDerivedPanels();
