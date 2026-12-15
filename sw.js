// Cache only the app's public, versioned files. No project, relay or blob URLs.
const version = 'paperlift-20261216-2';
const assets = [
  'index.html','style.css','editor.css','workspace.css','tools.css','share.css','manifest.webmanifest',
  'app-192.png','app-512.png','favicon.png','assets/mark.svg','assets/invoice.svg','assets/pen-test.pdf',
  'assets/icons.js','assets/inter.woff2','assets/inter600.woff2','assets/inter700.woff2','assets/manrope.woff2',
  'app.js','scan.js','flatten.js','clarity.js','phone.js','share.js','sample.js','studio.js','tools.js','processing.js',
  'focus.js','install.js','editor.js','qrcode.js','pixel-surface.js','scan-worker.js','pdf-reader/pdf.mjs',
  'pdf-reader/pdf.worker.mjs','pdf-tools/pdf-lib.min.js'
];
const ocr = ['ocr/tesseract.min.js','ocr/eng.traineddata.gz','ocr/msa.traineddata.gz','ocr/worker.min.js','ocr/tesseract-core-lstm.wasm.js'];
const base = self.registration.scope;
const known = new Set([...assets,...ocr].map(path=>new URL(path,base).href));
const releases = /^paperlift-\d{8}-\d+$/;
const routing = 'paperlift-routing-' + new URL(base).pathname;
// A worker may restart between requests. Store the releases of existing clients
// outside the app caches, so an old document can keep loading its own modules.
let bindings;
function clientReleases() {
  return bindings ??= (async () => {
    const cache = await caches.open(routing);
    const entries = await Promise.all((await cache.keys()).map(async key => [
      new URL(key.url).pathname.split('/').pop(), await (await cache.match(key)).text()
    ]));
    return new Map(entries);
  })();
}
function bindingKey(id) { return new URL('client/' + encodeURIComponent(id),base).href; }
async function pin(id,release) {
  if (!id || release === version) return;
  const map = await clientReleases();
  if (map.get(id) === release) return;
  map.set(id,release);
  await (await caches.open(routing)).put(bindingKey(id),new Response(release));
}
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache = await caches.open(version);
    await cache.addAll(assets.map(path=>new Request(new URL(path,base),{cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const map = await clientReleases();
    const records = await caches.open(routing);
    const old = (await caches.keys()).filter(key => releases.test(key) && key !== version);
    let previous;
    for (const name of old.slice().reverse()) {
      if (await (await caches.open(name)).match(new URL('index.html',base).href)) {
        previous = name;
        break;
      }
    }
    const live = (await self.clients.matchAll({type:'all',includeUncontrolled:true})).filter(client => client.url.startsWith(base));
    const ids = new Set(live.map(client => client.id));
    for (const id of map.keys()) if (!ids.has(id)) {
      map.delete(id);
      await records.delete(bindingKey(id));
    }
    if (previous) for (const client of live) await pin(client.id,map.get(client.id) || previous);
    for (const release of old) if (![...map.values()].includes(release)) await caches.delete(release);
    await self.clients.claim();
    for (const client of live) if (client.type === 'window' && map.has(client.id)) {
      client.postMessage({type:'paperlift:update-ready'});
    }
  })());
});
self.addEventListener('message',event=>{
  if (event.data?.type !== 'paperlift:check-release' || !event.source?.id) return;
  event.waitUntil((async()=>{
    if ((await clientReleases()).has(event.source.id)) event.source.postMessage({type:'paperlift:update-ready'});
  })());
});
self.addEventListener('fetch',event=>{
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (!url.href.startsWith(base)) return;
  url.hash = '';
  url.search = '';
  const key = url.href === base ? new URL('index.html',base).href : url.href;
  event.respondWith((async()=>{
    const navigation = request.mode === 'navigate';
    const release = !navigation && (await clientReleases()).get(event.clientId) || version;
    if (!navigation && event.resultingClientId) await pin(event.resultingClientId,release);
    const cache = await caches.open(release);
    if (!known.has(key) && release === version) return fetch(request);
    const saved = await cache.match(key);
    if (saved) return saved;
    const response = await fetch(request);
    if (known.has(key) && response.ok && response.status === 200) {
      try { await cache.put(key,response.clone()); } catch {}
    }
    return response;
  })());
});
