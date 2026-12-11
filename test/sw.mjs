// Il service worker: l'app si apre dalla copia sul telefono e si aggiorna da sola.
//
//   node test/sw.mjs
//
// Gira il vero sw.js con cache, rete e finestre finte. Cosa deve essere vero:
//   1. con una copia salvata, la pagina esce SUBITO dalla copia, senza aspettare la rete
//   2. intanto scarica la versione pubblicata; se è diversa, aggiorna la copia e avvisa
//   3. se è uguale, non avvisa nessuno
//   4. senza rete si apre lo stesso; la prima volta senza rete, un messaggio chiaro
//   5. le API non passano mai dal service worker
//   6. i link con ?settimana= non lasciano il token fra i nomi della cache

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "..", "sw.js"), "utf8");
const BASE = "https://ip.example/";

function ambiente() {
  const caches = new Map(); const handlers = {}; const posta = []; const richieste = [];
  let pubblicata = "<html>v1</html>", rete = true, lenta = null;
  const risposta = (testo) => { const r = new Response(testo, { status: 200, headers: { "content-type": "text/html" } }); Object.defineProperty(r, "type", { value: "basic" }); return r; };
  const cacheDi = (nome) => {
    if (!caches.has(nome)) {
      const m = new Map();
      caches.set(nome, {
        m,
        match: async (k) => { const r = m.get(typeof k === "string" ? new URL(k, BASE).href : k.url); return r ? r.clone() : undefined; },
        put: async (k, r) => { m.set(typeof k === "string" ? new URL(k, BASE).href : k.url, r); },
        addAll: async (l) => { for (const u of l) m.set(new URL(u, BASE).href, risposta(pubblicata)); },
        keys: async () => [...m.keys()].map((url) => ({ url })),
      });
    }
    return caches.get(nome);
  };
  const finestra = (id) => ({ id, postMessage: (d) => posta.push({ id, d }) });
  const aperte = [finestra("w1")];
  const self = {
    registration: { scope: BASE },
    addEventListener: (t, f) => { handlers[t] = f; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => aperte.slice(), get: async (id) => aperte.find((c) => c.id === id) },
  };
  const ctx = {
    self, URL, Response, Promise, Set, Map, console,
    caches: { open: async (n) => cacheDi(n), keys: async () => [...caches.keys()], delete: async (n) => caches.delete(n), match: async (req) => { for (const c of caches.values()) { const r = await c.match(req); if (r) return r; } } },
    fetch: async (u, o) => {
      richieste.push(String(u.url || u));
      if (!rete) throw new TypeError("offline");
      if (lenta) await lenta;
      return risposta(pubblicata);
    },
  };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  const evento = (request, extra) => {
    let risp = null; const attese = [];
    return { e: Object.assign({ request, respondWith: (p) => { risp = Promise.resolve(p); attese.push(risp); }, waitUntil: (p) => attese.push(Promise.resolve(p)) }, extra || {}),
      risposta: () => risp, tutto: () => Promise.allSettled(attese) };
  };
  return {
    handlers, posta, richieste, aperte, finestra, cacheDi, ctx,
    pubblica: (t) => { pubblicata = t; }, rete: (v) => { rete = v; }, rallenta: (p) => { lenta = p; },
    async installa() { const x = evento(null); handlers.install(x.e); await x.tutto(); const y = evento(null); handlers.activate(y.e); await y.tutto(); },
    naviga(url, clientId) { const x = evento({ method: "GET", url: new URL(url, BASE).href, mode: "navigate" }, { resultingClientId: clientId || "w2" }); handlers.fetch(x.e); return x; },
    chiede(url) { const x = evento({ method: "GET", url: new URL(url, BASE).href, mode: "cors" }); handlers.fetch(x.e); return x; },
  };
}

let failed = 0;
const prove = [];
const prova = (nome, fn) => prove.push([nome, fn]);
const testo = async (x) => (await x.risposta()).text();

prova("con la copia salvata la pagina esce subito, anche se la rete è lentissima", async () => {
  const A = ambiente(); await A.installa();
  let sblocca; A.rallenta(new Promise((r) => (sblocca = r)));
  const x = A.naviga("/");
  const t = await Promise.race([testo(x), new Promise((r) => setTimeout(() => r("ASPETTA LA RETE"), 200))]);
  assert.equal(t, "<html>v1</html>");
  sblocca(); await x.tutto();
});
prova("versione nuova pubblicata: la copia si aggiorna e la pagina viene avvisata", async () => {
  const A = ambiente(); await A.installa();
  A.pubblica("<html>v2</html>");
  const x = A.naviga("/", "w2"); assert.equal(await testo(x), "<html>v1</html>", "questa apertura usa ancora la copia");
  await x.tutto();
  assert.equal(await (await A.cacheDi("iron-performance-v2").match(BASE + "index.html")).text(), "<html>v2</html>");
  assert.ok(A.posta.some((p) => p.d.tipo === "nuova-versione"), "le finestre aperte vengono avvisate");
  // la pagina appena aperta non era ancora in ascolto: quando chiede, la risposta c'è
  A.posta.length = 0;
  const w2 = A.finestra("w2");
  A.handlers.message({ data: { tipo: "controlla" }, source: w2 });
  assert.deepEqual(JSON.parse(JSON.stringify(A.posta)), [{ id: "w2", d: { tipo: "nuova-versione" } }]);
  A.posta.length = 0;
  A.handlers.message({ data: { tipo: "controlla" }, source: w2 });
  assert.deepEqual(A.posta, [], "una volta sola");
  assert.equal(await testo(A.naviga("/")), "<html>v2</html>", "l'apertura dopo è la versione nuova");
});
prova("versione uguale: nessun avviso", async () => {
  const A = ambiente(); await A.installa();
  const x = A.naviga("/"); await testo(x); await x.tutto();
  assert.deepEqual(A.posta, []);
  A.handlers.message({ data: { tipo: "controlla" }, source: A.finestra("w2") });
  assert.deepEqual(A.posta, []);
});
prova("senza rete si apre dalla copia; la prima volta senza copia, un messaggio chiaro", async () => {
  const A = ambiente(); await A.installa(); A.rete(false);
  const x = A.naviga("/"); assert.equal(await testo(x), "<html>v1</html>"); await x.tutto();
  const B = ambiente(); B.rete(false);
  const y = B.naviga("/"); const r = await y.risposta();
  assert.equal(r.status, 503); assert.match(await r.text(), /offline/);
});
prova("le API non passano mai di qui; gli altri file sì, dalla cache", async () => {
  const A = ambiente(); await A.installa();
  const api = A.chiede("/api/store"); assert.equal(api.risposta(), null);
  const post = { e: null }; let usata = false;
  A.handlers.fetch({ request: { method: "POST", url: BASE + "x", mode: "cors" }, respondWith: () => { usata = true; } });
  assert.equal(usata, false);
  const ic = A.chiede("/icons/icon-192.png"); assert.ok(await ic.risposta());
});
prova("il link della settimana apre la stessa pagina e il token non resta nella cache", async () => {
  const A = ambiente(); await A.installa();
  A.pubblica("<html>v2</html>");
  const x = A.naviga("/?settimana=SEGRETO123"); assert.equal(await testo(x), "<html>v1</html>"); await x.tutto();
  const chiavi = [...A.cacheDi("iron-performance-v2").m.keys()];
  assert.ok(!chiavi.some((k) => /SEGRETO/.test(k)), chiavi.join(" "));
  assert.ok(A.richieste.every((u) => !/SEGRETO/.test(u)), "neanche la richiesta di aggiornamento porta il token");
});
prova("la cache vecchia (v1) si cancella all'attivazione", async () => {
  const A = ambiente(); A.cacheDi("iron-performance-v1"); await A.installa();
  assert.deepEqual(JSON.parse(JSON.stringify(await A.ctx.caches.keys())), ["iron-performance-v2"]);
});
prova("la pagina ascolta l'avviso e, pronta, chiede se c'è una versione nuova", () => {
  const html = readFileSync(join(here, "..", "index.html"), "utf8");
  assert.ok(/navigator\.serviceWorker\.addEventListener\('message'/.test(html));
  assert.ok(/controller\.postMessage\(\{tipo:'controlla'\}\)/.test(html));
  assert.ok(/id='nuovaVers'|d\.id='nuovaVers'/.test(html) && /location\.reload\(\)/.test(html));
});

for (const [nome, fn] of prove) {
  try { await fn(); console.log("  ok   " + nome); }
  catch (e) { failed++; console.log("  FAIL " + nome + " — " + e.message); }
}
console.log(failed ? "\n" + failed + " falliti" : "\nTutti i test passati");
process.exit(failed ? 1 : 0);
