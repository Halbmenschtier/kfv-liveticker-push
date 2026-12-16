// Wertung wie im Liveticker (index.html: mergeSlots, ranked, Mannschaftswertung) und Texte der Push-Nachrichten.
const num = v => Math.max(0, parseInt(v, 10) || 0);
const has = v => v != null && v !== '';
const SUF = /\s*\((Damen|Herren)\)\s*$/i;
export const dn = s => String(s || '').replace(SUF, '');
export const fmt = n => n.toLocaleString('de-DE');

// Spieler, die sich eine Position teilen (Wechsel), zählen zusammen als ein Ergebnis
function mergeSlots(P) {
  const G = {};
  P.forEach(p => { const k = p.slot || p.id; (G[k] = G[k] || []).push(p); });
  return Object.values(G).map(g => {
    if (g.length == 1) return g[0];
    g.sort((a, b) => (a.slot ? 1 : 0) - (b.slot ? 1 : 0) || (a.wo || 0) - (b.wo || 0));
    const m = { ...g[0], name: g.map(x => x.name).join(' → '), scores: {}, total: g.reduce((a, x) => a + num(x.total), 0), stechen: g.reduce((a, x) => a + num(x.stechen), 0) };
    g.forEach(x => { for (const i in (x.scores || {})) if (has(x.scores[i])) m.scores[i] = num(m.scores[i]) + num(x.scores[i]); });
    return m;
  });
}

// Wertet einen Wettbewerb aus: Fingerabdruck je Spieler, ob schon etwas eingetragen ist, ob alles fertig ist, Rangliste
export function analyse(c, P) {
  const L = c.lanes || 4, team = c.type == 'team';
  const lanes = p => Array.from({ length: L }, (_, i) => p.scores?.[i]);
  const done = p => { const n = lanes(p).filter(has).length; return n || (num(p.total) > 0 ? L : 0); };
  const sum = p => lanes(p).reduce((a, v) => a + num(v), 0) || num(p.total);
  const sig = {};
  for (const p of P) {
    const v = lanes(p).map(x => has(x) ? num(x) : '').join(',') + '|' + (num(p.total) || '') + '|' + (num(p.stechen) || '');
    sig[p.id] = /\d/.test(v) ? v : '';
  }
  const any = Object.values(sig).some(Boolean);
  let fertig, top;
  if (team) {
    const M = mergeSlots(P).filter(p => p.plays !== false).map(p => ({ ...p, sum: sum(p) }));
    const T = {};
    M.forEach(p => { const k = p.club || 'Ohne Verein'; (T[k] = T[k] || { n: k, l: [] }).l.push(p); });
    const A = Object.values(T).map(t => {
      const pad = Math.max(0, (c.teamSize || 0) - t.l.length);
      const out = new Set(t.l.slice().sort((a, b) => a.sum - b.sum).slice(0, Math.max(0, (c.drop || 0) - pad)).map(p => p.id));
      return { n: t.n, s: t.l.reduce((a, p) => a + (out.has(p.id) ? 0 : p.sum), 0) };
    }).sort((a, b) => b.s - a.s);
    let k = 0; A.forEach((t, i) => { if (!i || t.s !== A[i - 1].s) k = i + 1; t.rank = k; });
    fertig = M.length > 0 && M.every(p => done(p) >= L);
    top = A.map(t => ({ rank: t.rank, n: dn(t.n), s: t.s }));
  } else {
    const R = P.filter(p => !p.status).map(p => ({ ...p, sum: sum(p), st: num(p.stechen) }))
      .sort((a, b) => b.sum - a.sum || b.st - a.st || (a.nr || 0) - (b.nr || 0));
    let k = 0; R.forEach((p, i) => { if (!i || p.sum !== R[i - 1].sum || p.st !== R[i - 1].st) k = i + 1; p.rank = k; });
    fertig = R.length > 0 && R.every(p => done(p) >= L);
    top = R.map(p => ({ rank: p.rank, n: p.name, s: p.sum }));
  }
  // Text für einen Spieler mit neuem Ergebnis: „Müller 270 (2/4) – Eberswalde“
  const neuText = p => p.name + ' ' + fmt(sum(p)) + (done(p) < L ? ` (${done(p)}/${L})` : '') + (p.club ? ' – ' + dn(p.club) : '');
  return { sig, any, fertig, top, neuText, team };
}

// Baut die Nachricht. typ: start | update | final
export function nachricht(c, a, typ, neuIds, P) {
  const byId = Object.fromEntries(P.map(p => [p.id, p]));
  const liste = (n) => a.top.slice(0, n).map(t => `${t.rank}. ${t.n} ${fmt(t.s)}`).join(' · ');
  const neu = neuIds.map(id => byId[id]).filter(Boolean);
  const neuZ = neu.length ? 'Neu: ' + neu.slice(0, 3).map(a.neuText).join(', ') + (neu.length > 3 ? ` (+${neu.length - 3} weitere)` : '') : '';
  let title, body;
  if (typ == 'final') {
    title = `🏆 Endstand: ${c.name}`;
    body = liste(3) + (a.top.length > 3 ? ` (${a.top.length} ${a.team ? 'Mannschaften' : 'Teilnehmer'})` : '');
  } else if (typ == 'start') {
    title = `🎳 Es geht los: ${c.name}`;
    body = [neuZ || 'Die ersten Ergebnisse sind da.', c.location ? 'in ' + c.location : ''].filter(Boolean).join('\n');
  } else {
    title = `${c.name} – Zwischenstand`;
    body = [neuZ, liste(3)].filter(Boolean).join('\n');
  }
  return { title, body, tag: c.id, url: './#/t/' + c.id };
}
