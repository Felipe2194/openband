import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moyoungPacket, parsePacket, parseFdd1, fromHex, toHex, short, HEADER_FEEA } from '../web/explorer.js';

test('trama "buscar reloj" con cabecera FD DA', () => {
  assert.equal(toHex(moyoungPacket(97)), 'fd da 10 05 61');
  assert.equal(toHex(moyoungPacket(97, [], 0x20, HEADER_FEEA)), 'fe ea 20 05 61');
});

test('trama con payload', () => {
  assert.equal(toHex(moyoungPacket(109, [0])), 'fd da 10 06 6d 00');
});

test('parsePacket con lo que mandó la pulsera', () => {
  const p = parsePacket(fromHex('fd da 10 08 03 09 03 00'));
  assert.equal(p.cmd, 3);
  assert.equal(toHex(p.payload), '09 03 00');
  assert.ok(p.lenOk);
  assert.equal(parsePacket(fromHex('fd da 10 07 02 1c 03')).cmd, 2);
  assert.equal(parsePacket(fromHex('69 0c 00 2e 09 00')), null);
});

test('FDD1 como tres uint24 LE', () => {
  assert.deepEqual(parseFdd1(fromHex('69 0c 00 2e 09 00 a4 01 00')), [3177, 2350, 420]);
});

test('fromHex tolera espacios y 0x', () => {
  assert.deepEqual([...fromHex('0xFE ea:20 05')], [0xfe, 0xea, 0x20, 0x05]);
  assert.throws(() => fromHex('abc'));
});

test('short() normaliza mayúsculas de Bluefy', () => {
  assert.equal(short('0000FDD2-0000-1000-8000-00805F9B34FB'), 'fdd2');
  assert.equal(short('0000fdd2-0000-1000-8000-00805f9b34fb'), 'fdd2');
  assert.equal(short('A6ED0802-D344-460A-8075-B9E8EC90D71B'), 'a6ed0802');
});

test('variantes de buscar pulsera', async () => {
  const { findVariants } = await import('../web/explorer.js');
  const v = findVariants();
  assert.equal(v.length, 12);
  assert.equal(v.at(-1).target, 'a6ed0803');
  assert.equal(toHex(v[0].bytes), 'fd da 10 05 61');
  assert.equal(toHex(v.at(-1).bytes), 'fe ea 20 05 61');
});

test('sincronizar hora (cmd 49): hora local como GMT+8, big-endian, y un 8', async () => {
  const { syncTimePacket } = await import('../web/explorer.js');
  const d = new Date(Date.UTC(2026, 0, 1, 8, 0, 0) + new Date(Date.UTC(2026, 0, 1)).getTimezoneOffset() * 60000);
  // 2026-01-01 08:00 local -> interpretado en GMT+8 = 2026-01-01 00:00 UTC
  const t = Date.UTC(2026, 0, 1) / 1000;
  const b = syncTimePacket(d);
  assert.equal(toHex(b.slice(0, 5)), 'fd da 10 0a 31');
  assert.equal(((b[5] << 24) | (b[6] << 16) | (b[7] << 8) | b[8]) >>> 0, t);
  assert.equal(b[9], 8);
});

test('consultas: sin apagar ni DFU, dos cabeceras y dos características', async () => {
  const { queryVariants, QUERY_CMDS } = await import('../web/explorer.js');
  assert.ok(!QUERY_CMDS.includes(81) && !QUERY_CMDS.includes(99));
  const v = queryVariants();
  assert.equal(v.length, QUERY_CMDS.length * 4);
  assert.equal(toHex(v[0].bytes), 'fd da 10 05 2e');
});

test('mensaje de prueba (cmd 65) entra en 20 bytes', async () => {
  const { messagePacket } = await import('../web/explorer.js');
  const b = messagePacket();
  assert.ok(b.length <= 20);
  assert.equal(toHex(b.slice(0, 6)), `fd da 10 ${b.length.toString(16).padStart(2, '0')} 41 01`);
});
