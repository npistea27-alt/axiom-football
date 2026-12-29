import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOST = "127.0.0.1";
const PORT = Number(process.env.PORT) || 8080;

const UPSTREAM_ORIGIN = "https://axiom-football-api-staging.niogarcia230.workers.dev";
const ALLOWED_API_PATHS = new Set(["/api/health", "/api/fixtures"]);
const ALLOWED_UPSTREAM_ORIGIN_HEADER = "https://npistea27-alt.github.io";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function handleApiProxy(req, res, pathname) {
  if (!ALLOWED_API_PATHS.has(pathname)) {
    return sendJson(res, 403, { error: "Ruta API no permitida en el proxy de desarrollo." });
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    return sendJson(res, 405, { error: "Solo se permiten solicitudes GET en el proxy." });
  }

  const targetUrl = `${UPSTREAM_ORIGIN}${pathname}`;
  try {
    const upstreamRes = await fetch(targetUrl, {
      method: "GET",
      headers: {
        Origin: ALLOWED_UPSTREAM_ORIGIN_HEADER,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(15000),
    });

    const contentType = upstreamRes.headers.get("content-type") || "application/json; charset=utf-8";
    const body = await upstreamRes.arrayBuffer();

    const headers = {
      "Content-Type": contentType,
      "Cache-Control": "no-store",
    };
    const retryAfter = upstreamRes.headers.get("retry-after");
    if (retryAfter) {
      headers["Retry-After"] = retryAfter;
    }

    res.writeHead(upstreamRes.status, headers);
    if (req.method === "HEAD") {
      res.end();
    } else {
      res.end(Buffer.from(body));
    }
  } catch (err) {
    const isTimeout = err && err.name === "TimeoutError";
    sendJson(res, isTimeout ? 504 : 502, {
      error: isTimeout
        ? "Tiempo de espera agotado al consultar el Worker de staging."
        : "Error de conexión con el Worker de staging.",
    });
  }
}

function handleStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.resolve(__dirname, `.${safePath}`);

  if (!resolved.startsWith(__dirname + path.sep) && resolved !== __dirname) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  // Bloquear acceso a archivos ocultos (.git, etc.)
  const relativeParts = path.relative(__dirname, resolved).split(path.sep);
  if (relativeParts.some((part) => part.startsWith("."))) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });

    if (req.method === "HEAD") {
      res.end();
      return;
    }

    fs.createReadStream(resolved).pipe(res);
  });
}

function sendText(res, status, message) {
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(message);
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    if (url.pathname.startsWith("/api/")) {
      handleApiProxy(req, res, url.pathname).catch(() => {
        if (!res.headersSent) sendJson(res, 502, { error: "Error interno del proxy de desarrollo." });
      });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, "Bad Request");
      return;
    }
    handleStatic(req, res, pathname);
  } catch (error) {
    console.error("Error no controlado en dev-proxy:", error);
    if (res.headersSent) res.destroy();
    else sendText(res, 500, "Internal Server Error");
  }
});

server.on("clientError", (_error, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
});

server.listen(PORT, HOST, () => {
  console.log(`AXIOM dev proxy activo en http://${HOST}:${PORT}`);
  console.log(`Rutas API permitidas: ${[...ALLOWED_API_PATHS].join(", ")}`);
  console.log(`Destino fijo de staging: ${UPSTREAM_ORIGIN}`);
});
