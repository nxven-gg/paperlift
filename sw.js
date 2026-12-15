// Cache only the app's public, versioned files. No project, relay or blob URLs.
const version = 'paperlift-20261216-1';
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
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache = await caches.open(version);
    await cache.addAll(assets.map(path=>new Request(new URL(path,base),{cache:'reload'})));
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for (const key of await caches.keys()) if (key.startsWith('paperlift-') && key !== version) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  url.hash = '';
  url.search = '';
  const key = url.href === base ? new URL('index.html',base).href : url.href;
  if (!known.has(key)) return;
  event.respondWith((async()=>{
    const cache = await caches.open(version);
    const saved = await cache.match(key);
    if (saved) return saved;
    const response = await fetch(request);
    if (response.ok && response.status === 200) {
      try { await cache.put(key,response.clone()); } catch {}
    }
    return response;
  })());
});
