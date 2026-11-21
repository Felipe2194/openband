# OpenBand

Cliente BLE propio para la pulsera Soul "H1". Etapa 1: pulso en vivo y batería.

## Prototipo web (Web Bluetooth) — recomendado para empezar

```
npm start          # abre http://localhost:5173 en Chrome o Edge
```

1. Cerrá la app oficial del celular (la pulsera acepta una sola conexión).
2. Tocá **Conectar** y elegí `H1`.
3. Muestra pulso, batería, HRV (RMSSD, si la pulsera manda intervalos RR), gráfico de 2 min y exportación a CSV.
   Reconecta sola si se corta.

En el log de la página aparecen las características de los servicios propietarios `A6ED0801…` y `FDDA`, como punto de partida para la etapa 4.

> Chrome bloquea la lectura del número de serie (`2A25`) en Web Bluetooth; el script de Python sí lo lee.

### Desde el iPhone

Safari no soporta Web Bluetooth: abrí la versión publicada en Vercel (HTTPS) con el navegador **Bluefy**.

## Protocolo propio (lo descubierto hasta ahora)

- Fabricante `MOYOUNG-V2`. Servicio `FDDA` = variante no documentada del protocolo Moyoung (Gadgetbridge usa `FEEA`).
- Tramas: `FD DA 10 <largo total> <cmd> <datos…>`, sin checksum. Llegan por `FDD3` (vistos: cmd 2, cmd 3).
- `FDD1` (read/notify): pasos, distancia (m), calorías — tres uint24 little-endian. Confirmado.
- `FDD4`: en Windows leerla corta la conexión; desde el iPhone (Bluefy) se lee sin problema y devuelve 6 bytes (`fe 16 0e 32 cb f6`), probablemente la dirección MAC.
- Cada ~60 s la pulsera manda por `FDD3` la trama `fd da 10 08 03 09 03 00` (cmd 3), con o sin comandos nuestros.
- El formato de trama coincide con Gadgetbridge (`fe ea 10 <largo> <cmd>` con MTU 20). Probado desde iPhone, sin ningún efecto ni respuesta, con cabecera FD DA y FE EA, por FDD2 y FDD5: cmd 97 (buscar), 49 (hora), 65 (mensaje SMS) y 18 consultas "get" de Gadgetbridge. `a6ed0803` rechaza toda escritura.
- Los comandos enviados por `FDD2`/`FDD5` se ignoran y la pulsera corta la conexión cada 6–60 s: falta el
  saludo/vinculación que hace la app oficial. Windows no puede emparejarla a nivel sistema.
- Próximo paso: capturar el tráfico de la app oficial al vincular (HCI snoop log en Android o PacketLogger en Mac).

## Prototipo Python (bleak)

```
pip install bleak
python python/hr_monitor.py --csv pulso.csv
```

## Tests

```
npm test           # parser de 2A37 (uint8/uint16, contacto, energy, RR) y RMSSD
```

## Estructura

- `web/hr.js`: parser de Heart Rate Measurement + RMSSD (sin dependencias, reutilizable)
- `web/app.js`: conexión, notificaciones, reconexión, gráfico y CSV
- `server.mjs`: servidor estático mínimo (Web Bluetooth necesita `localhost` o HTTPS)
- `python/hr_monitor.py`: mismo flujo en Python, con reconexión y log a CSV
