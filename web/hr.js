// Parser de la característica Heart Rate Measurement (0x2A37), según la spec de Bluetooth SIG.
//
// Byte 0 = flags:
//   bit 0   -> formato del pulso: 0 = uint8, 1 = uint16 LE
//   bit 1-2 -> estado del contacto con la piel (bit 2 = soportado, bit 1 = detectado)
//   bit 3   -> viene "Energy Expended" (uint16 LE, kJ)
//   bit 4   -> vienen intervalos RR (uint16 LE c/u, en 1/1024 s)

/** @param {DataView} view */
export function parseHeartRate(view) {
  const flags = view.getUint8(0);
  let offset = 1;

  const is16 = (flags & 0x01) !== 0;
  const bpm = is16 ? view.getUint16(offset, true) : view.getUint8(offset);
  offset += is16 ? 2 : 1;

  const contactSupported = (flags & 0x04) !== 0;
  const contact = contactSupported ? (flags & 0x02) !== 0 : null;

  let energy = null;
  if (flags & 0x08) {
    energy = view.getUint16(offset, true);
    offset += 2;
  }

  const rr = []; // en milisegundos
  if (flags & 0x10) {
    while (offset + 1 < view.byteLength) {
      rr.push((view.getUint16(offset, true) * 1000) / 1024);
      offset += 2;
    }
  }

  return { flags, bpm, contact, energy, rr };
}

/** RMSSD (ms) a partir de una lista de intervalos RR en ms. */
export function rmssd(rrList) {
  if (rrList.length < 2) return null;
  let sum = 0;
  for (let i = 1; i < rrList.length; i++) {
    const d = rrList[i] - rrList[i - 1];
    sum += d * d;
  }
  return Math.sqrt(sum / (rrList.length - 1));
}
