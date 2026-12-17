// Push-Nachrichten für den Liveticker KFV Barnim. Läuft als GitHub-Action, Zeitplan alle 5 Minuten.
// Ist heute ein Wettbewerb, bleibt ein Lauf aktiv und prüft jede Minute, bis der nächste Lauf wartet (höchstens 14 Minuten).
// 1. Liest die Wettbewerbe von gestern und heute (deutsche Zeit).
// 2. Liest die Spieler: beim ersten Mal alle, danach nur geänderte (Feld upd, seit V3.8 der Webseite).
//    Spieler ohne upd (ältere Webseite): alle 5 Minuten komplett neu lesen.
// 3. Vergleicht mit dem zuletzt gemeldeten Stand (Firestore: pushState/{Wettbewerb}) und schickt
//    Spielbeginn und Endstand sofort, Zwischenstände höchstens alle 3 Minuten je Wettbewerb.
//    Glocke aus (mute) = nur Endstand. Abos der Testseite (test) bekommen nur TEST-Wettbewerbe, Live-Abos nie.
// Die Abos werden verschlüsselt im Actions-Cache gemerkt, damit nur neue oder geänderte gelesen werden (Spark-Limit).
// Wichtig: Die Protokolle des Repos sind öffentlich. Deshalb keine Adressen oder Schlüssel ausgeben, nur Zahlen.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import webpush from 'web-push';
import { analyse, nachricht } from './wertung.mjs';

const PUB = 'BBMizO4APcpAOIstM7dvw3sv-GL7qLx_hRd6zbV0LwA0QWEhVBrbE6ggG85HgKfUHOTGxBFWSJ-vCoyuXL6sYQk';
const PRIV = (process.env.VAPID_PRIVATE || '').trim();
const E = (k, d) => +process.env[k] >= 0 && process.env[k] !== undefined && process.env[k] !== '' ? +process.env[k] : d; // nur zum lokalen Testen
const TAKT = E('TAKT_MS', 60e3);            // Prüfabstand während eines Spieltags
const PAUSE = E('PAUSE_MS', 3 * 60e3);       // höchstens eine Zwischenstand-Nachricht je Wettbewerb in diesem Abstand
const MIN_LAUF = E('MIN_LAUF_MS', 4 * 60e3);    // vorher nicht an den nächsten Lauf übergeben
const MAX_LAUF = E('MAX_LAUF_MS', 14 * 60e3);   // spätestens dann aufhören
const VOLL = 5;               // ohne upd: alle 5 Prüfungen komplett lesen
if (!process.env.FIREBASE_SA || !PRIV) { console.error('Secrets FIREBASE_SA und VAPID_PRIVATE fehlen.'); process.exit(1); }
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SA)) });
const db = getFirestore();
webpush.setVapidDetails('https://liveticker2-barnim.web.app', PUB, PRIV);

const start = Date.now();
const zeit = () => new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' });
const tag = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const isTest = c => /^\s*TEST\b/i.test(c.name || '');
const ms = t => t?.toMillis?.() || 0;
const schlaf = n => new Promise(r => setTimeout(r, n));

// ---- Abos (verschlüsselter Cache + nur neue/geänderte aus Firestore) ----
const KEY = crypto.createHash('sha256').update('abos:' + PRIV).digest();
const DATEI = 'cache/abos.bin';
let ABO = null, aboGeaendert = false;
function aboLies() {
  try {
    const b = fs.readFileSync(DATEI), z = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12)); z.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([z.update(b.subarray(28)), z.final()]).toString());
  } catch { return { t: 0, subs: {} }; }
}
function aboSchreib() {
  if (!aboGeaendert) return;
  fs.mkdirSync('cache', { recursive: true });
  const iv = crypto.randomBytes(12), z = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([z.update(JSON.stringify(ABO)), z.final()]);
  fs.writeFileSync(DATEI, Buffer.concat([iv, z.getAuthTag(), enc]));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n');
}
async function abos() {
  ABO = ABO || aboLies();
  let q = db.collection('push');
  if (ABO.t) q = q.where('ts', '>', Timestamp.fromMillis(ABO.t));
  const s = await q.get();
  s.forEach(d => {
    const x = d.data();
    ABO.subs[d.id] = { ep: x.ep, p: x.p256dh, a: x.auth, m: x.mute || [], test: !!x.test };
    ABO.t = Math.max(ABO.t, ms(x.ts));
  });
  if (s.size) aboGeaendert = true;
  return ABO.subs;
}
async function senden(c, typ, msg) {
  const subs = await abos(), weg = [];
  const ziel = Object.entries(subs).filter(([, x]) => x.test == isTest(c) && (typ == 'final' || !x.m.includes(c.id)));
  let ok = 0, fehler = 0;
  const json = JSON.stringify(msg);
  for (let i = 0; i < ziel.length; i += 25) {
    await Promise.all(ziel.slice(i, i + 25).map(async ([id, x]) => {
      try {
        await webpush.sendNotification({ endpoint: x.ep, keys: { p256dh: x.p, auth: x.a } }, json,
          { TTL: typ == 'final' ? 86400 : 1800, urgency: 'normal', topic: c.id.slice(0, 32) });
        ok++;
      } catch (err) { if (err.statusCode == 404 || err.statusCode == 410) weg.push(id); else fehler++; }
    }));
  }
  for (const id of weg) { delete subs[id]; aboGeaendert = true; await db.collection('push').doc(id).delete().catch(() => {}); }
  console.log(`${zeit()} ${typ}: „${c.name}“ → ${ok} gesendet${fehler ? `, ${fehler} Fehler` : ''}${weg.length ? `, ${weg.length} abgelaufen` : ''}`);
}

// ---- Wartet schon der nächste Lauf? Dann übergeben. ----
async function naechsterWartet() {
  const { GITHUB_TOKEN: tok, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: id } = process.env;
  if (!tok || !repo) return false;
  try {
    const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/push.yml/runs?per_page=10`, { headers: { authorization: 'Bearer ' + tok, accept: 'application/vnd.github+json' } });
    const j = await r.json();
    return (j.workflow_runs || []).some(w => w.id > +id && ['queued', 'pending', 'waiting', 'requested'].includes(w.status));
  } catch { return false; }
}

// ---- Hauptschleife ----
const W = {};   // je Wettbewerb: { st, P: Map, max, runde }
let runde = 0, meldungen = 0;
for (;;) {
  const heute = tag(new Date()), gestern = tag(new Date(Date.now() - 864e5));
  const comps = await db.collection('competitions').where('datetime', '>=', gestern).where('datetime', '<', heute + '~').get();
  let aktiv = 0;
  for (const d of comps.docs) {
    const c = { id: d.id, ...d.data() }, tagC = (c.datetime || '').slice(0, 10);
    const w = W[c.id] = W[c.id] || { runde: 0 };
    if (w.st === undefined) w.st = (await db.collection('pushState').doc(c.id).get()).data() || null;
    if (w.st?.final) continue;
    if (tagC < heute && !w.st?.started) continue; // gestern ohne Meldung: nichts nachholen
    if (tagC == heute) aktiv++;
    // Spieler lesen: erst alle, dann nur geänderte
    const col = d.ref.collection('players');
    const voll = !w.P || (!w.mitUpd && w.runde % VOLL == 0);
    if (voll) {
      const s = await col.get();
      w.P = new Map(s.docs.map(x => [x.id, { id: x.id, ...x.data() }]));
    } else if (w.mitUpd) {
      const s = await col.where('upd', '>', Timestamp.fromMillis(w.max - 5000)).get();
      s.docs.forEach(x => w.P.set(x.id, { id: x.id, ...x.data() }));
    }
    w.runde++;
    const P = [...w.P.values()];
    w.mitUpd = P.some(p => p.upd);
    w.max = Math.max(w.max || 0, ...P.map(p => ms(p.upd)));
    const a = analyse(c, P);
    if (!a.any) continue;
    const alt = w.st?.sig || {};
    const neu = Object.keys(a.sig).filter(k => a.sig[k] && a.sig[k] !== alt[k]);
    // Endstand: alles eingetragen, oder der Wettkampftag ist vorbei (dann gilt der letzte Stand)
    let typ = a.fertig || tagC < heute ? 'final' : !w.st?.started ? 'start' : neu.length ? 'update' : null;
    if (typ == 'update' && Date.now() - (w.st?.lu || 0) < PAUSE) typ = null; // Zwischenstand sammeln
    if (!typ) continue;
    await senden(c, typ, nachricht(c, a, typ, neu, P));
    meldungen++;
    w.st = { ...(w.st || {}), sig: a.sig, started: true, final: typ == 'final', lu: Date.now() };
    await db.collection('pushState').doc(c.id).set({ sig: a.sig, started: true, final: typ == 'final', lu: w.st.lu, at: FieldValue.serverTimestamp(), n: FieldValue.increment(1) }, { merge: true });
  }
  runde++;
  if (runde == 1) console.log(`${heute} ${zeit()}: ${comps.size} Wettbewerb(e) gestern/heute, davon ${aktiv} heute offen`);
  const dauer = Date.now() - start;
  if (!aktiv || dauer > MAX_LAUF || (dauer > MIN_LAUF && await naechsterWartet())) break;
  await schlaf(TAKT);
}
aboSchreib();
console.log(`Fertig nach ${runde} Prüfung(en), ${meldungen} Meldung(en)`);
process.exit(0);
