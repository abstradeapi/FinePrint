import { decodeOpening, OPENING_BYTES } from '../core/opening.js';
import { computeRoot, addressToBech32 } from '../core/commitment.js';
import { explainOpening, matchTemplate, activeProgram, describeInstruction } from '../core/explain.js';

const $ = (id) => document.getElementById(id);

function loadFromInput() {
  const raw = $('input').value.trim();
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length === OPENING_BYTES * 2) return { hex: raw, meta: null };
  const obj = JSON.parse(raw);
  const hex = obj.opening_hex || obj.openingHex;
  if (!hex) throw new Error('JSON has no opening_hex field');
  return { hex, meta: obj };
}

function esc(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
}

async function analyze() {
  const out = $('output');
  out.innerHTML = '';
  $('status').textContent = 'decoding…';
  try {
    const { hex, meta } = loadFromInput();
    const opening = decodeOpening(hex);
    const rootBytes = await computeRoot(hex);
    const address = addressToBech32(rootBytes);
    const template = matchTemplate(opening);

    let html = '<div class="panel">';
    html += `<div><span class="muted">address (recomputed from opening):</span><br><span class="addr">${esc(address)}</span></div>`;
    if (meta && meta.address) {
      html += meta.address === address
        ? `<div class="ok" style="margin-top:6px">✓ matches the address in this file</div>`
        : `<div class="warn" style="margin-top:6px">✗ MISMATCH — the file claims ${esc(meta.address)}. Do not fund this file.</div>`;
    }
    html += `<div style="margin-top:8px"><span class="muted">template:</span> ${esc(template.name)}${template.confidence === 'match' ? '' : ' <span class="muted">(custom — no exact template match)</span>'}</div>`;
    html += '</div>';

    html += '<div class="panel"><label>Plain-English rules</label><ul class="rules">';
    for (const line of explainOpening(opening)) html += `<li>${esc(line.text)}</li>`;
    html += '</ul></div>';

    const active = activeProgram(opening);
    if (active.length) {
      html += '<div class="panel"><label>Program</label><ol>';
      for (const ins of active) html += `<li>${esc(describeInstruction(ins))}</li>`;
      html += '</ol></div>';
    }

    const role = $('role').value;
    if (role === 'funder') {
      html += '<div class="panel muted">You are only funding. Pick a role (payee or payer) to get role-scoped verdicts.</div>';
      out.innerHTML = html;
      $('status').textContent = 'done';
      return;
    }

    const balance = BigInt($('balance').value || '0');
    $('status').textContent = 'running the solver…';
    const resp = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ opening_hex: hex, role, balance: balance.toString() }),
    });
    if (!resp.ok) throw new Error('solver backend error: ' + (await resp.text()));
    const verdicts = await resp.json();

    html += '<div class="panel"><label>Verdicts — you are the ' + esc(role) + ' side; each question is about the OTHER side</label>';
    for (const v of verdicts) {
      html += `<div class="verdict ${v.verdict}">`;
      html += `<span class="tag ${v.verdict}">${v.verdict.toUpperCase()}</span><span class="q">${esc(v.question)}</span>`;
      if (v.note) html += `<div class="trace">${esc(v.note)}</div>`;
      if (v.replay && v.replay.confirmed) {
        html += `<div class="trace">✓ counterexample replayed against the official interpreter — extracted ${esc(v.replay.extracted)} micronoid</div>`;
      }
      if (v.trace) html += `<div class="trace">counterexample: ${esc(JSON.stringify(v.trace, (k, x) => typeof x === 'bigint' ? x.toString() : x))}</div>`;
      html += '</div>';
    }
    html += '</div>';

    html += '<div class="panel"><label>Assumptions</label><ul class="rules">';
    for (const a of verdicts[0]?.assumptions || []) html += `<li>${esc(a)}</li>`;
    html += '</ul></div>';

    out.innerHTML = html;
    $('status').textContent = 'done';
  } catch (e) {
    $('status').textContent = '';
    out.innerHTML = `<div class="panel warn">${esc(e.message)}</div>`;
  }
}

$('run').addEventListener('click', analyze);
$('file').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  $('input').value = await f.text();
});
