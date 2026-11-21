import { parseHeartRate, rmssd } from './hr.js';
import { Explorer, VENDOR_A6ED, VENDOR_FDDA, uuid16 } from './explorer.js';

// UUIDs completos en vez de alias ('heart_rate'…): Bluefy (iOS) no siempre acepta los alias.
const HR_SERVICE = uuid16(0x180d), HR_MEASUREMENT = uuid16(0x2a37);
const BATTERY_SERVICE = uuid16(0x180f), BATTERY_LEVEL = uuid16(0x2a19);
const DEVICE_INFO = uuid16(0x180a);

/** Texto legible de cualquier error (Bluefy a veces rechaza con objetos sin .message o con strings). */
function errText(e) {
  if (e == null) return 'error desconocido';
  if (typeof e === 'string') return e;
  if (e.message) return e.name ? `${e.name}: ${e.message}` : e.message;
  try { return JSON.stringify(e) !== '{}' ? JSON.stringify(e) : String(e); } catch { return String(e); }
}
let stage = ''; // en qué paso de la conexión estamos, para diagnosticar

const $ = (id) => document.getElementById(id);
const ui = {
  connect: $('connect'), disconnect: $('disconnect'), csv: $('csv'),
  status: $('status'), bpm: $('bpm'), battery: $('battery'), hrv: $('hrv'),
  info: $('info'), log: $('log'), chart: $('chart'),
};

let device = null;
let userDisconnected = false;
let connectedAt = 0;
let reconnecting = false; // evita dos bucles de reconexión en paralelo
const samples = [];   // { t, bpm, rr: [] }
const rrWindow = [];  // últimos RR (ms) para HRV
const CHART_SECONDS = 120;

function log(msg) {
  const line = document.createElement('div');
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg}`;
  ui.log.prepend(line);
  console.log('[OpenBand]', msg);
}
const setStatus = (s) => { ui.status.textContent = s; };
const setState = (st) => { document.body.dataset.state = st; }; // idle | connected | reconnecting

if (!navigator.bluetooth) {
  setStatus('Este navegador no soporta Web Bluetooth. Usá Chrome o Edge (PC/Android) o Bluefy (iPhone).');
  ui.connect.disabled = true;
} else {
  navigator.bluetooth.getAvailability?.().then((ok) => {
    if (!ok) setStatus('El navegador no detecta Bluetooth en esta PC. Verificá que esté encendido.');
  });
}

// En iOS la app oficial mantiene la conexión BLE en segundo plano aunque se cierre, y la pulsera
// conectada deja de anunciarse: por eso no aparece en la lista de Bluefy.
if (navigator.bluetooth && /iPhone|iPad|iPod/.test(navigator.userAgent)) {
  setStatus('iPhone: si la H1 no aparece, quitale el permiso de Bluetooth a la app oficial '
    + '(Ajustes > Privacidad y seguridad > Bluetooth), apagá y prendé el Bluetooth y volvé a buscar.');
}

const OPTIONAL_SERVICES = [HR_SERVICE, BATTERY_SERVICE, DEVICE_INFO, VENDOR_A6ED, VENDOR_FDDA];

async function pickAndConnect(acceptAll) {
  try {
    stage = 'elegir dispositivo';
    device = await navigator.bluetooth.requestDevice(
      acceptAll
        ? { acceptAllDevices: true, optionalServices: OPTIONAL_SERVICES }
        : { filters: [{ namePrefix: 'H1' }, { services: [VENDOR_FDDA] }, { services: [HR_SERVICE] }], optionalServices: OPTIONAL_SERVICES },
    );
    log(`Elegido: ${device.name ?? '(sin nombre)'}`);
    userDisconnected = false;
    device.addEventListener('gattserverdisconnected', onDisconnected);
    await connect();
  } catch (e) {
    // Bluefy rechaza con un número (p. ej. 2) cuando se cierra la lista sin elegir nada.
    if (stage === 'elegir dispositivo' && (typeof e === 'number' || e?.name === 'NotFoundError')) {
      log('Búsqueda cancelada o sin dispositivos elegidos');
      setStatus('No se eligió ningún dispositivo. Tocá "Conectar" para buscar de nuevo.');
      return;
    }
    log(`Falló en "${stage}": ${errText(e)}`);
    setStatus(`No se pudo conectar (${stage}): ${errText(e)}`);
  }
}

ui.connect.addEventListener('click', () => pickAndConnect(false));
$('connectAll').addEventListener('click', () => pickAndConnect(true));

ui.disconnect.addEventListener('click', () => {
  userDisconnected = true;
  device?.gatt?.disconnect();
});

ui.csv.addEventListener('click', exportCsv);

// Copiar / limpiar las terminales (registro y tráfico). Las líneas están en orden inverso: se copian cronológicas.
document.addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-copy], [data-clear]');
  if (!btn) return;
  const box = $(btn.dataset.copy ?? btn.dataset.clear);
  if (btn.dataset.clear) { box.replaceChildren(); return; }
  const text = [...box.children].map((d) => d.textContent).reverse().join('\n');
  const old = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = '¡Copiado!';
  } catch {
    // Respaldo para navegadores sin Clipboard API: seleccionar el texto para copiarlo a mano.
    getSelection().selectAllChildren(box);
    btn.textContent = 'Seleccionado';
  }
  setTimeout(() => { btn.textContent = old; }, 1500);
});

async function connect() {
  setStatus(`Conectando a ${device.name ?? 'dispositivo'}…`);
  stage = 'conectar GATT';
  const server = await device.gatt.connect();
  log(`Conectado a ${device.name ?? device.id}`);

  // Pulso en vivo
  stage = 'servicio de pulso';
  const hrService = await server.getPrimaryService(HR_SERVICE);
  const hrChar = await hrService.getCharacteristic(HR_MEASUREMENT);
  stage = 'activar notificaciones de pulso';
  hrChar.addEventListener('characteristicvaluechanged', onHeartRate);
  await hrChar.startNotifications();

  // Batería (read + notify si lo soporta)
  try {
    const batt = await (await server.getPrimaryService(BATTERY_SERVICE)).getCharacteristic(BATTERY_LEVEL);
    showBattery((await batt.readValue()).getUint8(0));
    if (batt.properties.notify) {
      batt.addEventListener('characteristicvaluechanged', (e) => showBattery(e.target.value.getUint8(0)));
      await batt.startNotifications();
    }
  } catch (e) { log(`Batería no disponible: ${errText(e)}`); }

  // Info del equipo. Nota: Chrome bloquea la lectura del número de serie (2A25) por privacidad.
  // Una sola vez por sesión y en serie: operaciones GATT simultáneas fallan con "already in progress".
  if (!ui.info.textContent) await readDeviceInfo(server).catch((e) => log(`Device Info no disponible: ${errText(e)}`));

  // Servicios propietarios: suscripción y lectura para la etapa de ingeniería inversa
  await explorer.attach(server).catch((e) => log(`Explorador: ${errText(e)}`));

  setStatus(`Conectado a ${device.name ?? 'dispositivo'}. Esperando mediciones…`);
  ui.connect.disabled = true;
  ui.disconnect.disabled = false;
  setState('connected');
  connectedAt = Date.now();
}

const explorer = new Explorer($('explorer'), log, showActivity);
// Subir este número en cada cambio: si el log muestra uno viejo, la página no se recargó.
const VERSION = 4;
log(`OpenBand versión ${VERSION} — si no coincide con la última publicada, recargá la página`);

function showActivity({ steps, meters, kcal }) {
  $('steps').textContent = steps.toLocaleString('es-AR');
  $('distance').textContent = (meters / 1000).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  $('kcal').textContent = kcal.toLocaleString('es-AR');
}

function onHeartRate(event) {
  const m = parseHeartRate(event.target.value);
  const t = Date.now();
  samples.push({ t, bpm: m.bpm, rr: m.rr });
  ui.bpm.textContent = m.bpm;
  // reinicia la animación del corazón en cada latido medido
  delete document.body.dataset.beat; void document.body.offsetWidth; document.body.dataset.beat = '';
  ui.csv.disabled = false;
  setStatus(`Conectado a ${device.name ?? 'dispositivo'} · última medición ${new Date(t).toLocaleTimeString()}`);

  if (m.rr.length) {
    rrWindow.push(...m.rr);
    while (rrWindow.length > 60) rrWindow.shift();
    const h = rmssd(rrWindow);
    ui.hrv.textContent = h == null ? '--' : h.toFixed(0);
  }
  if (m.contact === false) setStatus('Sin contacto con la piel: ajustá la pulsera.');
  drawChart();
}

function showBattery(pct) {
  ui.battery.textContent = `${pct}%`;
  document.querySelector('.battery')?.style.setProperty('--batt', `${pct}%`);
}

async function readDeviceInfo(server) {
  const svc = await server.getPrimaryService(DEVICE_INFO);
  const dec = new TextDecoder();
  const fields = {
    [uuid16(0x2a29)]: 'Fabricante',
    [uuid16(0x2a24)]: 'Modelo',
    [uuid16(0x2a26)]: 'Firmware',
    [uuid16(0x2a27)]: 'Hardware',
    [uuid16(0x2a28)]: 'Software',
  };
  const out = [];
  for (const [uuid, label] of Object.entries(fields)) {
    try {
      const v = await (await svc.getCharacteristic(uuid)).readValue();
      out.push(`${label}: ${dec.decode(v).replace(/\0/g, '').trim()}`);
    } catch { /* característica ausente o bloqueada */ }
  }
  ui.info.textContent = out.join(' · ');
}

async function onDisconnected() {
  explorer.detach();
  ui.connect.disabled = false;
  ui.disconnect.disabled = true;
  if (userDisconnected) { setState('idle'); setStatus('Desconectado.'); log('Desconectado por el usuario'); return; }
  // Si se corta durante un reintento, el bucle que ya está corriendo se encarga: no arrancar otro.
  if (reconnecting) return;

  const secs = connectedAt ? Math.round((Date.now() - connectedAt) / 1000) : '?';
  connectedAt = 0;
  log(`Conexión perdida tras ${secs} s, reintentando…`);
  setState('reconnecting');
  reconnecting = true;
  try {
    for (let attempt = 1, wait = 1000; attempt <= 8; attempt++, wait = Math.min(wait * 2, 15000)) {
      setStatus(`Conexión perdida. Reintento ${attempt}/8…`);
      await new Promise((r) => setTimeout(r, wait));
      if (userDisconnected) { setState('idle'); return; }
      try { await connect(); log('Reconectado'); return; }
      catch (e) { log(`Reintento ${attempt} falló (${stage}): ${errText(e)}`); }
    }
    setState('idle');
    setStatus('No se pudo reconectar. Tocá "Conectar" de nuevo.');
  } finally {
    reconnecting = false;
  }
}

function drawChart() {
  const c = ui.chart;
  const dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const now = Date.now();
  const pts = samples.filter((s) => now - s.t <= CHART_SECONDS * 1000);
  if (pts.length < 2) return;

  const vals = pts.map((p) => p.bpm);
  const lo = Math.min(...vals) - 5, hi = Math.max(...vals) + 5;
  const x = (t) => w - ((now - t) / (CHART_SECONDS * 1000)) * w;
  const y = (v) => h - ((v - lo) / (hi - lo)) * h;

  const css = getComputedStyle(document.documentElement);
  const ink = css.getPropertyValue('--ink').trim() || '#111';
  const coral = css.getPropertyValue('--coral').trim() || '#ff5a3c';

  ctx.strokeStyle = ink;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  ctx.fillStyle = ink;
  ctx.font = '700 12px "Space Mono", monospace';
  for (const v of [Math.ceil(lo), Math.round((lo + hi) / 2), Math.floor(hi)]) {
    ctx.beginPath(); ctx.moveTo(0, y(v)); ctx.lineTo(w, y(v)); ctx.stroke();
    ctx.fillText(String(v), 8, y(v) - 5);
  }
  ctx.setLineDash([]);

  const path = () => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(x(p.t), y(p.bpm)) : ctx.moveTo(x(p.t), y(p.bpm))));
  };
  // relleno bajo la curva
  path();
  ctx.lineTo(x(pts[pts.length - 1].t), h); ctx.lineTo(x(pts[0].t), h); ctx.closePath();
  ctx.fillStyle = coral; ctx.fill();
  // línea gruesa negra
  path();
  ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = ink; ctx.stroke();
  // punto de la última medición
  const last = pts[pts.length - 1];
  ctx.beginPath(); ctx.arc(x(last.t) - 8, y(last.bpm), 7, 0, Math.PI * 2);
  ctx.fillStyle = coral; ctx.fill(); ctx.lineWidth = 3; ctx.stroke();
}

function exportCsv() {
  const rows = ['timestamp_iso,bpm,rr_ms'];
  for (const s of samples) {
    rows.push(`${new Date(s.t).toISOString()},${s.bpm},${s.rr.map((r) => r.toFixed(1)).join(' ')}`);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' }));
  a.download = `pulso-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

window.addEventListener('resize', drawChart);
