"""Prototipo en Python con bleak: pulso en vivo + batería + info del equipo.

Uso:
    pip install bleak
    python hr_monitor.py              # busca "H1" o el servicio 180D
    python hr_monitor.py --csv pulso.csv
"""
import argparse
import asyncio
import csv
import struct
from datetime import datetime

from bleak import BleakClient, BleakScanner

HR_SERVICE = "0000180d-0000-1000-8000-00805f9b34fb"
HR_MEASUREMENT = "00002a37-0000-1000-8000-00805f9b34fb"
BATTERY_LEVEL = "00002a19-0000-1000-8000-00805f9b34fb"
DEVICE_INFO = {
    "Fabricante": "00002a29-0000-1000-8000-00805f9b34fb",
    "Modelo": "00002a24-0000-1000-8000-00805f9b34fb",
    "Serie": "00002a25-0000-1000-8000-00805f9b34fb",
    "Firmware": "00002a26-0000-1000-8000-00805f9b34fb",
    "Software": "00002a28-0000-1000-8000-00805f9b34fb",
}


def parse_hr(data: bytearray) -> dict:
    flags = data[0]
    off = 1
    if flags & 0x01:
        bpm = struct.unpack_from("<H", data, off)[0]
        off += 2
    else:
        bpm = data[off]
        off += 1
    contact = bool(flags & 0x02) if flags & 0x04 else None
    energy = None
    if flags & 0x08:
        energy = struct.unpack_from("<H", data, off)[0]
        off += 2
    rr = []
    if flags & 0x10:
        while off + 1 < len(data):
            rr.append(struct.unpack_from("<H", data, off)[0] * 1000 / 1024)
            off += 2
    return {"bpm": bpm, "contact": contact, "energy": energy, "rr": rr}


async def find_device():
    print("Buscando la pulsera (cerrá la app oficial)...")
    return await BleakScanner.find_device_by_filter(
        lambda d, adv: (d.name or "").startswith("H1")
        or HR_SERVICE in [s.lower() for s in adv.service_uuids],
        timeout=15,
    )


async def run(csv_path: str | None):
    writer = None
    if csv_path:
        f = open(csv_path, "a", newline="")
        writer = csv.writer(f)
        if f.tell() == 0:
            writer.writerow(["timestamp_iso", "bpm", "rr_ms"])

    def on_hr(_, data: bytearray):
        m = parse_hr(data)
        rr = " ".join(f"{x:.0f}" for x in m["rr"])
        print(f"{datetime.now():%H:%M:%S}  {m['bpm']:3d} lpm" + (f"  RR: {rr} ms" if rr else ""))
        if writer:
            writer.writerow([datetime.now().isoformat(), m["bpm"], rr])
            f.flush()

    while True:  # bucle de reconexión
        device = await find_device()
        if not device:
            print("No encontrada, reintento en 5 s...")
            await asyncio.sleep(5)
            continue

        disconnected = asyncio.Event()
        try:
            async with BleakClient(device, disconnected_callback=lambda _: disconnected.set()) as client:
                print(f"Conectado a {device.name} ({device.address})")
                for label, uuid in DEVICE_INFO.items():
                    try:
                        val = await client.read_gatt_char(uuid)
                        print(f"  {label}: {val.decode(errors='replace').strip(chr(0)).strip()}")
                    except Exception:
                        pass
                try:
                    print(f"  Batería: {(await client.read_gatt_char(BATTERY_LEVEL))[0]}%")
                except Exception:
                    print("  Batería: no disponible")

                await client.start_notify(HR_MEASUREMENT, on_hr)
                await disconnected.wait()
                print("Conexión perdida, reconectando...")
        except Exception as e:
            print(f"Error: {e}. Reintento en 3 s...")
            await asyncio.sleep(3)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", help="archivo CSV donde loguear las mediciones")
    try:
        asyncio.run(run(ap.parse_args().csv))
    except KeyboardInterrupt:
        pass
