(() => {
  const button = document.getElementById('install-app');
  let prompt;

  window.addEventListener('beforeinstallprompt', event => {
    if (location.hash.startsWith('#phone=')) return;
    event.preventDefault();
    prompt = event;
    button.hidden = false;
  });

  button.addEventListener('click', async () => {
    if (!prompt) return;
    const request = prompt;
    prompt = null;
    button.hidden = true;
    try {
      await request.prompt();
    } catch {
      document.getElementById('status').textContent = 'Open the Chrome menu to install Paperlift.';
    }
  });

  window.addEventListener('appinstalled', () => {
    prompt = null;
    button.hidden = true;
  });
})();
