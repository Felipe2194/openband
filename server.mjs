// Servidor estático mínimo (sin dependencias). Web Bluetooth exige contexto seguro:
// http://localhost cuenta como seguro, así que alcanza con esto para probar desde la PC.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'web');
const port = Number(process.env.PORT) || 5173;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([\\/]|\.\.)+/, '') || 'index.html';
  try {
    const body = await readFile(join(root, path));
    res.writeHead(200, {
      'Content-Type': (types[extname(path)] ?? 'application/octet-stream') + '; charset=utf-8',
      'Cache-Control': 'no-store', // así cada recarga toma los cambios sin Ctrl+F5
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`OpenBand en http://localhost:${port}`));
