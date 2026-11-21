// Panel de exploración de los servicios propietarios (FDDA y A6ED0801).
// - Se suscribe a todo lo que notifica/indica y loguea los bytes en hex.
// - Lee las características legibles.
// - Permite escribir hex arbitrario o comandos predefinidos.
//
// Hipótesis (a confirmar): FDDA es el protocolo Moyoung de Gadgetbridge con otros UUIDs:
//   FDD1 ~ FEE1 (pasos en vivo), FDD2 ~ FEE2 (comandos), FDD3 ~ FEE3 (respuestas).
//   Trama: FE EA <0x20 + len>>8> <len & 0xFF> <cmd> <payload...>, len incluye los 5 bytes de cabecera.

export const VENDOR_A6ED = 'a6ed0801-d344-460a-8075-b9e8ec90d71b';
/** UUID de 16 bits a la forma completa de 128 bits (más compatible entre navegadores). */
export const uuid16 = (n) => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
export const VENDOR_FDDA = uuid16(0xfdda);

export const toHex = (buf) =>
  [...new Uint8Array(buf.buffer ?? buf, buf.byteOffset ?? 0, buf.byteLength)]
    .map((b) => b.toString(16).padStart(2, '0')).join(' ');

export function fromHex(str) {
  const clean = str.replace(/0x/gi, '').replace(/[^0-9a-f]/gi, '');
  if (clean.length % 2) throw new Error('Cantidad impar de dígitos hex');
  return new Uint8Array(clean.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);
}

// La H1 usa el formato Moyoung pero con cabecera FD DA (como su servicio 0xFDDA) en vez de FE EA,
// y 0x10 en el byte 2 (variante de MTU 20). Confirmado por lo que la pulsera manda en FDD3.
export const HEADER_FDDA = [0xfd, 0xda];
export const HEADER_FEEA = [0xfe, 0xea];

/** Arma una trama: <cabecera 2B> <lenHighBase + len>>8> <len & 0xFF> <cmd> <payload...> */
export function moyoungPacket(cmd, payload = [], lenHighBase = 0x10, header = HEADER_FDDA) {
  const len = payload.length + 5;
  return new Uint8Array([...header, lenHighBase + (len >> 8), len & 0xff, cmd, ...payload]);
}

/** Decodifica una trama entrante, o devuelve null si no tiene el formato. */
export function parsePacket(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 5 || !((b[0] === 0xfd && b[1] === 0xda) || (b[0] === 0xfe && b[1] === 0xea))) return null;
  const len = ((b[2] === 0x10 ? 0 : b[2] - 0x20) << 8) | b[3];
  return { cmd: b[4], payload: b.slice(5), lenOk: len === b.length };
}

/** FDD1: tres uint24 little-endian = pasos, distancia (m), calorías (kcal). Orden según DaFitDesktop / Moyoung FEE1. */
export function parseFdd1(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length < 9) return null;
  const u24 = (o) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
  return [u24(0), u24(3), u24(6)];
}

// En minúsculas: Bluefy (iOS) entrega los UUID en mayúsculas ('0000FDD2-…') y Chrome en minúsculas.
export const short = (uuid) => {
  const u = uuid.toLowerCase();
  return u.startsWith('0000') ? u.slice(4, 8) : u.slice(0, 8);
};

// Comandos predefinidos para probar. Todos inofensivos.
const PRESETS = [
  { label: 'Buscar pulsera (cmd 97)', target: 'fdd2', bytes: () => moyoungPacket(97) },
  { label: 'Buscar pulsera por FDD5', target: 'fdd5', bytes: () => moyoungPacket(97) },
  { label: 'Consultar alarmas (cmd 33)', target: 'fdd2', bytes: () => moyoungPacket(33) },
  { label: 'Medir pulso (cmd 109)', target: 'fdd2', bytes: () => moyoungPacket(109, [0]) },
  // Gadgetbridge manda la hora apenas conecta; quizás la pulsera no acepta comandos hasta recibirla.
  { label: 'Sincronizar hora (cmd 49, FD DA)', target: 'fdd2', bytes: () => syncTimePacket() },
  { label: 'Sincronizar hora (cmd 49, FE EA)', target: 'fdd2', bytes: () => syncTimePacket(new Date(), HEADER_FEEA) },
  // En Windows leer FDD4 corta la conexión, pero en iOS puede disparar el pedido de vinculación del sistema.
  { label: 'Leer FDD4 (puede pedir vincular)', read: 'fdd4' },
  // Lo mismo que la hace vibrar a diario: un mensaje. Entra en una sola escritura de 20 bytes.
  { label: 'Mensaje de prueba (cmd 65, FD DA, FDD2)', target: 'fdd2', bytes: () => messagePacket() },
  { label: 'Mensaje de prueba (cmd 65, FE EA, FDD2)', target: 'fdd2', bytes: () => messagePacket(HEADER_FEEA) },
  { label: 'Mensaje de prueba (cmd 65, FD DA, FDD5)', target: 'fdd5', bytes: () => messagePacket() },
];

/** cmd 65 (mensaje), según Gadgetbridge: {tipo, texto UTF-8 "remitente:texto"}. Tipo 1 = SMS. */
export function messagePacket(header = HEADER_FDDA, text = 'OpenBand:Hola', type = 1) {
  return moyoungPacket(65, [type, ...new TextEncoder().encode(text)], 0x10, header);
}

/**
 * cmd 49 (sincronizar hora), según Gadgetbridge: la hora local "como si" fuera GMT+8, en segundos,
 * uint32 big-endian, seguida de un 8.
 */
export function syncTimePacket(date = new Date(), header = HEADER_FDDA) {
  const t = Math.floor(date.getTime() / 1000) - date.getTimezoneOffset() * 60 - 8 * 3600;
  return moyoungPacket(49, [(t >>> 24) & 0xff, (t >>> 16) & 0xff, (t >>> 8) & 0xff, t & 0xff, 8], 0x10, header);
}

/**
 * Variantes de "buscar pulsera" (cmd 97) para descubrir el formato que acepta la H1:
 * cabecera FD DA / FE EA × byte 2 0x10 / 0x20 × característica FDD2 / FDD5 / a6ed0803.
 */
export function findVariants() {
  const out = [];
  for (const [hName, header] of [['FD DA', HEADER_FDDA], ['FE EA', HEADER_FEEA]])
    for (const base of [0x10, 0x20])
      // FDD2/FDD5 solo admiten escritura sin respuesta; a6ed0803 solo con respuesta (y contesta por indicate).
      for (const [target, mode] of [['fdd2', 'noresp'], ['fdd5', 'noresp'], ['a6ed0803', 'resp']])
        out.push({ target, mode, bytes: moyoungPacket(97, [], base, header),
          desc: `${hName} · 0x${base.toString(16)} · ${target}` });
  return out;
}

// Consultas "get" sin datos de Gadgetbridge (MoyoungConstants.java): versión, idioma, sistema horario, etc.
// Todas son de solo lectura. Se excluyen 81 (apagar) y 99 (DFU).
export const QUERY_CMDS = [46, 43, 39, 42, 38, 36, 37, 40, 41, 44, 45, 33, 57, 0x81, 0x82, 0x83, 0x88, 0xa4];

/** Cada consulta con cabecera FD DA y FE EA, por FDD2 y FDD5. */
export function queryVariants() {
  const out = [];
  for (const [hName, header] of [['FD DA', HEADER_FDDA], ['FE EA', HEADER_FEEA]])
    for (const target of ['fdd2', 'fdd5'])
      for (const cmd of QUERY_CMDS)
        out.push({ target, bytes: moyoungPacket(cmd, [], 0x10, header), desc: `cmd ${cmd} · ${hName} · ${target}` });
  return out;
}

export class Explorer {
  constructor(root, log, onActivity = () => {}) {
    this.log = log;
    this.onActivity = onActivity;
    this.chars = new Map(); // short uuid -> characteristic
    root.innerHTML = `
      <h2>Explorador del protocolo propio</h2>
      <div class="row-inline">
        <select id="ex-target"></select>
        <input id="ex-hex" placeholder="hex, ej: fd da 10 05 61" autocapitalize="off" autocorrect="off" spellcheck="false" />
        <button id="ex-send">Enviar</button>
      </div>
      <div class="row-inline" id="ex-presets"></div>
      <div class="row-inline">
        <button id="ex-sweep" class="sweep">Probar todas las variantes de "Buscar pulsera"</button>
      </div>
      <div class="row-inline">
        <button id="ex-query" class="sweep">Probar consultas: ¿contesta algo la pulsera?</button>
      </div>
      <p id="ex-sweep-status" class="sweep-status" hidden></p>
      <div class="row-inline">
        <label for="ex-auto"><b>Auto-responder a cmd 2 y 3:</b></label>
        <select id="ex-auto">
          <option value="off">Apagado</option>
          <option value="echo">Eco: devolver la misma trama por FDD2</option>
          <option value="ack">Ack: trama vacía con el mismo cmd por FDD2</option>
          <option value="echo5">Eco por FDD5</option>
          <option value="ack5">Ack por FDD5</option>
        </select>
      </div>
      <div class="term-tools">
        <button data-copy="ex-traffic">Copiar tráfico</button>
        <button data-clear="ex-traffic">Limpiar</button>
      </div>
      <div id="ex-traffic"></div>`;
    this.target = root.querySelector('#ex-target');
    this.hex = root.querySelector('#ex-hex');
    this.traffic = root.querySelector('#ex-traffic');
    this.auto = root.querySelector('#ex-auto');
    this.auto.value = localStorage.getItem('openband.autoReply') ?? 'off';
    this.auto.addEventListener('change', () => {
      localStorage.setItem('openband.autoReply', this.auto.value);
      this.log(`Auto-respuesta: ${this.auto.selectedOptions[0].text}`);
    });
    root.querySelector('#ex-send').addEventListener('click', () => this.sendHex());
    this.hex.addEventListener('keydown', (e) => e.key === 'Enter' && this.sendHex());

    this.sweepBtn = root.querySelector('#ex-sweep');
    this.sweepStatus = root.querySelector('#ex-sweep-status');
    this.sweepBtn.addEventListener('click', () => (this.sweeping ? (this.sweeping = false) : this.sweep()));
    this.queryBtn = root.querySelector('#ex-query');
    this.queryBtn.addEventListener('click', () => (this.querying ? (this.querying = false) : this.querySweep()));

    const presets = root.querySelector('#ex-presets');
    for (const p of PRESETS) {
      const b = document.createElement('button');
      b.textContent = p.label;
      b.addEventListener('click', () => (p.read ? this.read(p.read) : this.write(p.target, p.bytes())));
      presets.append(b);
    }
  }

  traffic_(dir, uuid, bytes) {
    const line = document.createElement('div');
    line.className = dir === '→' ? 'tx' : 'rx';
    let note = '';
    const p = parsePacket(bytes);
    if (p) note = `   [cmd ${p.cmd} (0x${p.cmd.toString(16)}) datos: ${toHex(p.payload) || '-'}${p.lenOk ? '' : ' · largo no coincide'}]`;
    else if (uuid === 'fdd1' && parseFdd1(bytes)) note = `   [${parseFdd1(bytes).join(' / ')}]`;
    line.textContent = `${new Date().toLocaleTimeString()}  ${dir} ${uuid}  ${toHex(bytes)}${note}`;
    this.traffic.prepend(line);
    // Durante el barrido de consultas guardamos todo lo que llega, salvo la trama periódica cmd 3 "09 03 00".
    if (this.querying && dir === '←' && uuid !== 'fdd1' && !(p && p.cmd === 3 && toHex(p.payload) === '09 03 00'))
      this.queryReplies.push(`${this.queryCurrent}: ${uuid} ${toHex(bytes)}`);
    if (uuid === 'fdd1' && dir !== '→') {
      const a = parseFdd1(bytes);
      if (a) this.onActivity({ steps: a[0], meters: a[1], kcal: a[2] });
    }
    console.log('[OpenBand]', line.textContent);
  }

  /** Llamar al desconectar: las características viejas quedan inválidas tras reconectar. */
  detach() {
    this.chars = new Map();
  }

  async attach(server) {
    const chars = new Map();
    for (const svcUuid of [VENDOR_FDDA, VENDOR_A6ED]) {
      let svc;
      try { svc = await server.getPrimaryService(svcUuid); } catch { continue; }
      for (const c of await svc.getCharacteristics()) {
        const id = short(c.uuid);
        chars.set(id, c);
        const props = Object.entries({ read: 'read', write: 'write', writeWithoutResponse: 'writeNoResp',
          notify: 'notify', indicate: 'indicate' }).filter(([k]) => c.properties[k]).map(([, v]) => v);
        this.log(`${id}: ${props.join(', ') || '(sin propiedades)'}`);
        if (c.properties.notify || c.properties.indicate) {
          c.addEventListener('characteristicvaluechanged', (e) => {
            this.traffic_('←', id, e.target.value);
            this.autoReply(e.target.value);
          });
          try { await c.startNotifications(); } catch (e) { this.log(`No se pudo suscribir a ${id}: ${e?.message ?? e}`); }
        }
        // FDD4 exige autenticación (bonding): leerla falla y puede entorpecer la conexión.
        if (c.properties.read && id !== 'fdd4') {
          try { this.traffic_('read', id, await c.readValue()); } catch (e) { this.log(`No se pudo leer ${id}: ${e?.message ?? e}`); }
        }
      }
    }
    this.chars = chars; // recién ahora quedan habilitadas para escribir
    const writable = [...this.chars].filter(([, c]) => c.properties.write || c.properties.writeWithoutResponse);
    const prev = this.target.value;
    this.target.innerHTML = writable.map(([id]) => `<option value="${id}">${id}</option>`).join('');
    if (prev && this.chars.has(prev)) this.target.value = prev;
  }

  /** Experimento: responder a las tramas cmd 2 / cmd 3 que la pulsera manda antes de cortar. */
  autoReply(value) {
    const mode = this.auto.value;
    if (mode === 'off') return;
    const p = parsePacket(value);
    if (!p || (p.cmd !== 2 && p.cmd !== 3)) return;
    const target = mode.endsWith('5') ? 'fdd5' : 'fdd2';
    const bytes = mode.startsWith('echo')
      ? new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength))
      : moyoungPacket(p.cmd);
    this.write(target, bytes);
  }

  sendHex() {
    try { this.write(this.target.value, fromHex(this.hex.value)); }
    catch (e) { this.log(`Hex inválido: ${e?.message ?? e}`); }
  }

  async read(id) {
    const c = this.chars.get(id);
    if (!c) return this.log(`${id} no disponible todavía: esperá a que diga "Reconectado"`);
    try {
      this.traffic_('read', id, await c.readValue());
      this.log(`Lectura de ${id} OK: la conexión está autenticada`);
    } catch (e) {
      this.log(`No se pudo leer ${id}: ${e?.message ?? e}`);
    }
  }

  /** mode: 'auto' (sin respuesta si se puede), 'resp' (con respuesta) o 'noresp' (sin respuesta). Devuelve true si salió. */
  async write(id, bytes, mode = 'auto') {
    const c = this.chars.get(id);
    if (!c) { this.log(`${id} no disponible todavía: esperá a que diga "Reconectado"`); return false; }
    const noResp = mode === 'noresp' || (mode === 'auto' && c.properties.writeWithoutResponse);
    if (mode === 'noresp' && !c.properties.writeWithoutResponse) { this.log(`${id} no admite escritura sin respuesta`); return false; }
    if (mode === 'resp' && !c.properties.write) { this.log(`${id} no admite escritura con respuesta`); return false; }
    try {
      // Bluefy/Safari viejos solo tienen writeValue() (que elige el tipo según las propiedades)
      if (noResp && c.writeValueWithoutResponse) await c.writeValueWithoutResponse(bytes);
      else if (!noResp && c.writeValueWithResponse) {
        // Bluefy rechaza writeValueWithResponse con un código pelado ("2"); probamos también writeValue().
        try { await c.writeValueWithResponse(bytes); }
        catch (e) {
          if (!c.writeValue) throw e;
          this.log(`writeValueWithResponse en ${id} falló (${e?.message ?? e}); reintento con writeValue`);
          await c.writeValue(bytes);
        }
      } else await c.writeValue(bytes);
      this.traffic_('→', id, bytes);
      return true;
    } catch (e) {
      this.log(`Error escribiendo en ${id}: ${e?.message ?? e}`);
      return false;
    }
  }

  /**
   * Manda consultas "get" sin datos (según Gadgetbridge contestan siempre por la característica de entrada).
   * Una pulsera sin pantalla puede no vibrar con cmd 97; una respuesta en fdd3 es mejor señal.
   */
  async querySweep() {
    const list = queryVariants();
    this.querying = true;
    this.queryReplies = [];
    this.queryBtn.textContent = 'Detener consultas';
    this.sweepStatus.hidden = false;
    this.log(`Consultas: ${list.length} envíos, uno cada 1,5 s`);
    try {
      for (let i = 0; i < list.length && this.querying; i++) {
        const v = list[i];
        this.queryCurrent = v.desc;
        this.sweepStatus.textContent = `▶ Consulta ${i + 1}/${list.length}: ${v.desc}`;
        if (await this.write(v.target, v.bytes, 'noresp')) await new Promise((r) => setTimeout(r, 1500));
      }
      await new Promise((r) => setTimeout(r, 2000)); // por si la última respuesta tarda
      const n = this.queryReplies.length;
      this.log(n ? `Respuestas a las consultas (${n}):` : 'Ninguna consulta tuvo respuesta');
      for (const r of this.queryReplies) this.log(`  ${r}`);
      this.sweepStatus.textContent = n ? `¡La pulsera contestó ${n} vez/veces! Mirá el log.` : 'Sin respuestas.';
    } finally {
      this.querying = false;
      this.queryBtn.textContent = 'Probar consultas: ¿contesta algo la pulsera?';
    }
  }

  /** Manda cada variante de findVariants() cada 4 s; el usuario anota en cuál vibró la pulsera. */
  async sweep() {
    const list = findVariants();
    this.sweeping = true;
    this.sweepBtn.textContent = 'Detener prueba';
    this.sweepStatus.hidden = false;
    this.log(`Prueba de variantes: ${list.length} intentos, uno cada 4 s. Anotá el número si vibra.`);
    try {
      for (let i = 0; i < list.length && this.sweeping; i++) {
        const v = list[i];
        const msg = `Variante ${i + 1}/${list.length}: ${v.desc}`;
        this.sweepStatus.textContent = `▶ ${msg}`;
        const ok = await this.write(v.target, v.bytes, v.mode);
        this.log(`${msg}${ok ? '' : ' (omitida)'}`);
        if (ok) await new Promise((r) => setTimeout(r, 4000));
      }
      this.sweepStatus.textContent = this.sweeping ? 'Prueba terminada. ¿Vibró en alguna?' : 'Prueba detenida.';
    } finally {
      this.sweeping = false;
      this.sweepBtn.textContent = 'Probar todas las variantes de "Buscar pulsera"';
    }
  }
}
