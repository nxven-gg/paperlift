const FocusGuide = (() => {
  const messages = {
    checking: 'Checking image detail…',
    dark: 'Low light. Add light to the page.',
    blank: 'Aim at some text to check focus.',
    soft: 'Edges look soft. Hold steady or move back slightly.',
    clear: 'Edges look clear.'
  };

  // Inspect source-resolution patches so resizing the whole video does not hide blur.
  const locations = [[.34,.36],[.5,.36],[.66,.36],[.34,.64],[.5,.64],[.66,.64]];
  const size = 96;

  function measure(video, ctx) {
    const w = video.videoWidth, h = video.videoHeight;
    const side = Math.min(size,w,h);
    for (let i = 0; i < locations.length; i++) {
      const [x,y] = locations[i];
      ctx.drawImage(video,Math.round((w-side)*x),Math.round((h-side)*y),side,side,i*size,0,size,size);
    }
    const width = size*locations.length;
    const rgba = ctx.getImageData(0,0,width,size).data;
    const gray = new Uint8Array(width*size), smooth = new Uint8Array(gray.length);
    const histogram = new Uint32Array(256);
    for (let i = 0; i < gray.length; i++) {
      const value = (77*rgba[i*4]+150*rgba[i*4+1]+29*rgba[i*4+2])>>8;
      histogram[value]++;
      gray[i] = value;
    }
    let dark = 0;
    for (let i = 0; i < 63; i++) dark += histogram[i];
    if (dark > gray.length*.87) return 'dark';

    let clearPatches = 0, detailedPatches = 0;
    for (let patch = 0; patch < locations.length; patch++) {
      const left = patch*size;
      for (let y = 1; y < size-1; y++) for (let x = 1; x < size-1; x++) {
        const i = y*width+left+x;
        smooth[i] = (4*gray[i]+gray[i-1]+gray[i+1]+gray[i-width]+gray[i+width])>>3;
      }
      let narrowEnergy = 0, wideEnergy = 0, edgeSamples = 0;
      for (let y = 5; y < size-5; y += 2) for (let x = 5; x < size-5; x += 2) {
        const i = y*width+left+x;
        for (const step of [1,width]) {
          const wide = smooth[i+4*step]-smooth[i-4*step];
          if (Math.abs(wide) < 17) continue;
          const narrow = smooth[i+step]-smooth[i-step];
          narrowEnergy += narrow*narrow;
          wideEnergy += wide*wide;
          edgeSamples++;
        }
      }
      if (edgeSamples < 35) continue;
      detailedPatches++;
      if (narrowEnergy/wideEnergy > .145) clearPatches++;
    }
    if (!detailedPatches) return 'blank';
    if (clearPatches >= Math.min(2,detailedPatches)) return 'clear';
    return 'soft';
  }

  function start(video, element) {
    const sample = document.createElement('canvas');
    sample.width = size*locations.length;
    sample.height = size;
    const ctx = sample.getContext('2d',{willReadFrequently:true});
    let timer, last, consecutive = 0, visible = 'checking';
    const display = key => {
      element.textContent = messages[key];
      element.dataset.focus = key;
      visible = key;
    };
    display('checking');
    function tick() {
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        let reading;
        try { reading = measure(video,ctx); }
        catch { element.textContent = ''; delete element.dataset.focus; return; }
        consecutive = reading === last ? consecutive+1 : 1;
        last = reading;
        if (visible !== reading && (visible === 'checking' || consecutive >= 2)) display(reading);
      }
      timer = setTimeout(tick,800);
    }
    tick();
    return () => {
      clearTimeout(timer);
      sample.width = sample.height = 1;
      element.textContent = '';
      delete element.dataset.focus;
    };
  }

  return {start};
})();
