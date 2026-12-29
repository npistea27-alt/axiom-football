// Configuración pública del frontend AXIOM FOOTBALL.
// IMPORTANTE: nunca coloques claves API ni secretos en este archivo.
// Para conectar la PWA con tu Cloudflare Worker desplegado, escribe aquí la URL
// pública del Worker SIN barra final (ej.: "https://axiom-api.tu-subdominio.workers.dev").
const IS_LOCAL_DEV =
  typeof window !== "undefined" &&
  (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost");

window.AXIOM_CONFIG = {
  apiBaseUrl: IS_LOCAL_DEV
    ? window.location.origin
    : "https://axiom-football-api-staging.niogarcia230.workers.dev",
  refreshCooldownSeconds: 30
};
