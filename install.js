(() => {
  const button = document.getElementById('install-app');
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(navigator.userAgent);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(()=>{}));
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
