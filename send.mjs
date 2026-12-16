// Push-Nachrichten für den Liveticker KFV Barnim. Läuft alle 5 Minuten als GitHub-Action.
// 1. Liest die Wettbewerbe von gestern und heute (deutsche Zeit).
// 2. Vergleicht die Ergebnisse mit dem zuletzt gemeldeten Stand (Firestore: pushState/{Wettbewerb}).
// 3. Schickt Spielbeginn, Zwischenstand oder Endstand an alle Abos (Firestore: push/{ID}).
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
if (!process.env.FIREBASE_SA || !PRIV) { console.error('Secrets FIREBASE_SA und VAPID_PRIVATE fehlen.'); process.exit(1); }
initializeApp({ credential: cert(JSON.parse(process.env.FIREBASE_SA)) });
const db = getFirestore();
webpush.setVapidDetails('https://liveticker2-barnim.web.app', PUB, PRIV);

const tag = d => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const heute = tag(new Date()), gestern = tag(new Date(Date.now() - 864e5));
const isTest = c => /^\s*TEST\b/i.test(c.name || '');

// ---- 1./2. Wettbewerbe prüfen ----
const comps = await db.collection('competitions').where('datetime', '>=', gestern).where('datetime', '<', heute + '~').get();
const ereignisse = [];
for (const d of comps.docs) {
  const c = { id: d.id, ...d.data() };
  const tagC = (c.datetime || '').slice(0, 10);
  const stRef = db.collection('pushState').doc(c.id);
  const st = (await stRef.get()).data() || null;
  if (st?.final) continue;
  if (tagC < heute && !st?.started) continue; // gestern ohne Meldung: nichts nachholen
  const P = (await d.ref.collection('players').get()).docs.map(x => ({ id: x.id, ...x.data() }));
  const a = analyse(c, P);
  if (!a.any) continue;
  const alt = st?.sig || {};
  const neu = Object.keys(a.sig).filter(k => a.sig[k] && a.sig[k] !== alt[k]);
  // Endstand: alles eingetragen, oder der Wettkampftag ist vorbei (dann gilt der letzte Stand)
  const typ = a.fertig || tagC < heute ? 'final' : !st?.started ? 'start' : neu.length ? 'update' : null;
  if (!typ) continue;
  ereignisse.push({ c, typ, stRef, sig: a.sig, msg: nachricht(c, a, typ, neu, P) });
}
console.log(`${heute}: ${comps.size} Wettbewerb(e) gestern/heute, ${ereignisse.length} Meldung(en)`);

// ---- Abos laden (verschlüsselter Cache + nur neue/geänderte aus Firestore) ----
const KEY = crypto.createHash('sha256').update('abos:' + PRIV).digest();
const DATEI = 'cache/abos.bin';
const lies = () => {
  try {
    const b = fs.readFileSync(DATEI), iv = b.subarray(0, 12), tg = b.subarray(12, 28);
    const z = crypto.createDecipheriv('aes-256-gcm', KEY, iv); z.setAuthTag(tg);
    return JSON.parse(Buffer.concat([z.update(b.subarray(28)), z.final()]).toString());
  } catch { return { t: 0, subs: {} }; }
};
const schreib = C => {
  fs.mkdirSync('cache', { recursive: true });
  const iv = crypto.randomBytes(12), z = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([z.update(JSON.stringify(C)), z.final()]);
  fs.writeFileSync(DATEI, Buffer.concat([iv, z.getAuthTag(), enc]));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'changed=true\n');
};

if (ereignisse.length) {
  const C = lies();
  let q = db.collection('push');
  if (C.t) q = q.where('ts', '>', Timestamp.fromMillis(C.t));
  const s = await q.get();
  s.forEach(d => {
    const x = d.data();
    C.subs[d.id] = { ep: x.ep, p: x.p256dh, a: x.auth, m: x.mute || [], test: !!x.test };
    const t = x.ts?.toMillis?.() || 0; if (t > C.t) C.t = t;
  });
  console.log(`Abos: ${Object.keys(C.subs).length} (${s.size} neu oder geändert)`);

  // ---- 3. Senden ----
  const weg = new Set();
  for (const e of ereignisse) {
    const ziel = Object.entries(C.subs).filter(([, x]) => x.test == isTest(e.c) && (e.typ == 'final' || !x.m.includes(e.c.id)));
    let ok = 0, fehler = 0;
    const json = JSON.stringify(e.msg);
    for (let i = 0; i < ziel.length; i += 25) {
      await Promise.all(ziel.slice(i, i + 25).map(async ([id, x]) => {
        try {
          await webpush.sendNotification({ endpoint: x.ep, keys: { p256dh: x.p, auth: x.a } }, json,
            { TTL: e.typ == 'final' ? 86400 : 1800, urgency: 'normal', topic: e.c.id.slice(0, 32) });
          ok++;
        } catch (err) {
          if (err.statusCode == 404 || err.statusCode == 410) weg.add(id); else fehler++;
        }
      }));
    }
    console.log(`${e.typ}: „${e.c.name}“ → ${ok} gesendet, ${fehler} Fehler`);
    await e.stRef.set({ sig: e.sig, started: true, final: e.typ == 'final', at: FieldValue.serverTimestamp(), n: FieldValue.increment(1) }, { merge: true });
  }
  // Abgelaufene Abos löschen
  for (const id of weg) { delete C.subs[id]; await db.collection('push').doc(id).delete().catch(() => {}); }
  if (weg.size) console.log(`${weg.size} abgelaufene(s) Abo(s) gelöscht`);
  schreib(C);
}
