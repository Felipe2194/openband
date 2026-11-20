import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeartRate, rmssd } from '../web/hr.js';

const dv = (...bytes) => new DataView(new Uint8Array(bytes).buffer);

test('uint8: 00 48 -> 72 lpm', () => {
  const m = parseHeartRate(dv(0x00, 0x48));
  assert.equal(m.bpm, 72);
  assert.deepEqual(m.rr, []);
  assert.equal(m.contact, null);
});

test('uint16 little-endian', () => {
  assert.equal(parseHeartRate(dv(0x01, 0x2c, 0x01)).bpm, 300);
});

test('contacto con la piel', () => {
  assert.equal(parseHeartRate(dv(0x06, 60)).contact, true);
  assert.equal(parseHeartRate(dv(0x04, 60)).contact, false);
});

test('RR después de Energy Expended', () => {
  // flags: energy (0x08) + RR (0x10); bpm 70; energy 0x0010; RR 1024 (=1000 ms), 512 (=500 ms)
  const m = parseHeartRate(dv(0x18, 70, 0x10, 0x00, 0x00, 0x04, 0x00, 0x02));
  assert.equal(m.bpm, 70);
  assert.equal(m.energy, 16);
  assert.deepEqual(m.rr, [1000, 500]);
});

test('rmssd', () => {
  assert.equal(rmssd([800]), null);
  assert.equal(rmssd([800, 810, 800]), 10);
});
