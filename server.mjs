// Thin backend: serves the built web app and exposes POST /api/analyze, which
// runs the Z3 verdict engine on Node (where Z3's worker threads work reliably).
// All decoding, identity checks and plain-English rules still run in the browser.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeOpening } from './src/core/opening.js';
import { runVerdicts } from './src/core/verdicts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(__dirname, 'dist');
const PORT = Number(process.env.PORT || 5175);

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.wasm': 'application/wasm', '.json': 'application/json',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const coep = {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
  };
  if (req.method === 'POST' && req.url === '/api/analyze') {
    try {
      const body = JSON.parse(await readBody(req));
      const opening = decodeOpening(body.opening_hex);
      const balance = BigInt(body.balance || '0');
      const verdicts = await runVerdicts(opening, body.role, balance, { openingHex: body.opening_hex });
      res.writeHead(200, { 'Content-Type': 'application/json', ...coep });
      res.end(JSON.stringify(verdicts, (k, v) => typeof v === 'bigint' ? v.toString() : v));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json', ...coep });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // static files from dist
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(DIST, urlPath);
  if (!filePath.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(filePath);
    const type = MIME[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, ...coep });
    res.end(data);
  } catch {
    // SPA fallback
    try {
      const index = await readFile(path.join(DIST, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html', ...coep });
      res.end(index);
    } catch {
      res.writeHead(404); res.end('not found');
    }
  }
});

server.listen(PORT, () => console.log(`fineprint web: http://localhost:${PORT}`));
