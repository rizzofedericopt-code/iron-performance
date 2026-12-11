// Service worker Iron Performance — l'app si apre dalla copia sul telefono
//
// Prima la pagina si scaricava dalla rete a OGNI apertura (circa 340 KB
// compressi): in palestra, con poco segnale, erano secondi davanti a una
// pagina bianca. Ora:
//   · la pagina si apre SUBITO dalla copia salvata sul telefono;
//   · intanto, in background, si scarica la versione pubblicata;
//   · se è cambiata, la copia si aggiorna e l'app mostra «C'è una versione
//     nuova · Aggiorna». Nessuno resta su una versione vecchia senza saperlo.
// Le API non passano MAI da qui: i dati vanno e vengono sempre dal server.
// I link con ?settimana= o ?anamnesi= aprono la stessa pagina: la copia è
// una sola, e il token non finisce fra i nomi della cache del telefono.
const CACHE = 'iron-performance-v2';
const ASSETS = [
  './', './index.html', './manifest.json',
  './icons/icon-192.png', './icons/icon-512.png',
  './icons/icon-512-maskable.png', './icons/apple-touch-icon.png'
];
const PAGINA = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

/* La pagina che si sta aprendo può non essere ancora pronta ad ascoltare
   quando l'aggiornamento finisce (su una rete veloce succede quasi sempre):
   il service worker si ricorda chi va avvisato, e la pagina, appena pronta,
   chiede «c'è qualcosa per me?». */
const daAvvisare = new Set();
self.addEventListener('message', e => {
  if (e.data && e.data.tipo === 'controlla' && e.source && daAvvisare.has(e.source.id)) {
    daAvvisare.delete(e.source.id);
    e.source.postMessage({ tipo: 'nuova-versione' });
  }
});
function avvisaVersioneNuova() {
  return self.clients.matchAll({ type: 'window' }).then(cs => cs.forEach(c => c.postMessage({ tipo: 'nuova-versione' })));
}

// Scarica la pagina pubblicata e, se è diversa da quella salvata, la sostituisce.
async function aggiornaPagina(cache, salvata, perChi) {
  const r = await fetch(PAGINA, { cache: 'no-cache' });
  if (!r || !r.ok || r.type !== 'basic') return r;
  const testo = await r.clone().text();
  const prima = salvata ? await salvata.text() : null;
  if (prima !== testo) {
    await cache.put(PAGINA, r.clone());
    if (prima !== null) { if (perChi) daAvvisare.add(perChi); await avvisaVersioneNuova(); }
  }
  return r;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;                         // POST /api/store passa diretto
  const url = new URL(req.url);
  if (url.pathname.indexOf('/api/') !== -1) return;         // mai cache per le API
  if (req.mode === 'navigate') {                            // pagina: subito dalla copia, poi controlla
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const salvata = await cache.match(PAGINA);
      if (salvata) { e.waitUntil(aggiornaPagina(cache, salvata.clone(), e.resultingClientId).catch(() => {})); return salvata; }
      // prima apertura su questo telefono: dalla rete, e la copia si salva per la prossima
      try {
        const r = await fetch(PAGINA, { cache: 'no-cache' });
        if (r && r.ok && r.type === 'basic') e.waitUntil(cache.put(PAGINA, r.clone()));
        return r;
      }
      catch (err) { return new Response('Sei offline e la pagina non è ancora salvata su questo telefono.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }); }
    })());
    return;
  }
  e.respondWith(                                            // asset: cache-first
    caches.match(req).then(c => c || fetch(req).then(r => { const cp = r.clone(); caches.open(CACHE).then(cc => cc.put(req, cp)); return r; }))
  );
});
