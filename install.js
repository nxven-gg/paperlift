(() => {
  const button = document.getElementById('install-app');
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(navigator.userAgent);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const workers = navigator.serviceWorker;
    let registration, lastCheck = 0, notice;
    function showUpdate() {
      if (notice || location.hash.startsWith('#phone=')) return;
      notice = document.createElement('aside');
      notice.className = 'app-update';
      notice.setAttribute('aria-label','App update');
      const text = document.createElement('span');
      text.setAttribute('role','status');
      text.textContent = 'An update is ready. Save your work, then close and reopen Paperlift.';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Dismiss';
      close.onclick = () => notice.remove();
      notice.append(text,close);
      document.body.append(notice);
    }
    workers.addEventListener('message',event => {
      if (event.data?.type === 'paperlift:update-ready' && event.source === workers.controller) showUpdate();
    });
    function currentRelease() {
      workers.controller?.postMessage({type:'paperlift:check-release'});
    }
    workers.addEventListener('controllerchange',currentRelease);
    function check() {
      currentRelease();
      if (!registration || document.hidden || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      registration.update().catch(() => {});
    }
    workers.register('./sw.js',{updateViaCache:'none'}).then(value => {
      registration = value;
      check();
    }).catch(() => {});
    window.addEventListener('pageshow',check);
    window.addEventListener('online',check);
    document.addEventListener('visibilitychange',() => { if (!document.hidden) check(); });
  }
  if (installed || location.hash.startsWith('#phone=')) return;
  button.hidden = false;
  let prompt;
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault();
    prompt = event;
  });
  button.onclick = async () => {
    if (prompt) {
      const request = prompt;
      prompt = null;
      try { await request.prompt(); return; } catch {}
    }
    const message = ios
      ? 'Open Paperlift in Safari. Tap Share, then Add to Home Screen. If offered, turn on Open as Web App and tap Add.'
      : android ? 'Open Paperlift in Chrome. Open the menu and choose Add to Home screen, then Install or Create shortcut.'
      : 'In Chrome or Edge, look for the install icon in the address bar, or choose the install option in the browser menu. On a Mac, you can also use File → Add to Dock in Safari.';
    document.getElementById('install-instructions').textContent = message;
    document.getElementById('install-guide').showModal();
  };
  window.addEventListener('appinstalled',()=>{ prompt = null; button.hidden = true; });
})();
