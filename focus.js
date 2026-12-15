const FocusGuide = (() => {
  const messages = {
    checking: 'Checking focus…',
    dark: 'Add more light to the page.',
    blank: 'Aim at some print to check focus.',
    moving: 'Camera moving. You can still take a photo.',
    soft: 'Text looks soft. Try moving slightly farther away.',
    clear: 'Focus looks good.'
  };

  // Read native pixels across the page. Downscaling the whole view can
  // conceal motion blur, especially around small, low-contrast text.
  const rows = [.26,.405,.55,.705], cols = [.3,.5,.7];
  const size = 72, patches = rows.length*cols.length, width = size*patches;
  function sampler() {
    const surface = document.createElement('canvas');
    surface.width = width;
    surface.height = size;
    return {
      ctx:surface.getContext('2d',{willReadFrequently:true}),
      gray:new Uint8Array(width*size), smooth:new Uint8Array(width*size),
      noise:new Uint16Array(64)
    };
  }

  function measure(source, sample = sampler()) {
    const w = source.videoWidth ?? source.width, h = source.videoHeight ?? source.height;
    if (Math.min(w,h) < size) return 'checking';
    const {ctx,gray,smooth,noise} = sample;
    let slot = 0;
    for (const y of rows) for (const x of cols) {
      ctx.drawImage(source,Math.round((w-size)*x),Math.round((h-size)*y),size,size,slot++*size,0,size,size);
    }
    const rgba = ctx.getImageData(0,0,width,size).data;
    let dark = 0;
    for (let i = 0; i < gray.length; i++) {
      gray[i] = (77*rgba[i*4]+150*rgba[i*4+1]+29*rgba[i*4+2])>>8;
      if (gray[i]<63) dark++;
    }
    let clear = 0, detailed = 0;
    for (let patch=0; patch<patches; patch++) {
      const left = patch*size;
      noise.fill(0);
      for (let y=1; y<size-1; y++) for (let x=1; x<size-1; x++) {
        const i = y*width+left+x;
        const value = (4*gray[i]+gray[i-1]+gray[i+1]+gray[i-width]+gray[i+width])>>3;
        smooth[i] = value;
        const residual = gray[i]+gray[i+width+1]-gray[i+1]-gray[i+width];
        noise[Math.min(63,Math.abs(residual))]++;
      }
      // Diagonal differences cancel smooth shading. Use their lower
      // quantile to reject sensor noise without including most strokes.
      let level=0, count=(size-2)**2*.30;
      while (level<63 && (count-=noise[level])>0) level++;
      const cutoff = Math.max(17,level*3.8);

      // Smear along one axis leaves perpendicular edges sharp. Require
      // evidence of short, crisp transitions in both directions.
      let axes=0, weaker=Infinity, stronger=0;
      for (const step of [1,width]) {
        let narrow=0, wide=0, edges=0;
        for (let y=5; y<size-5; y+=2) for (let x=5; x<size-5; x+=2) {
          const i = y*width+left+x;
          const broad = smooth[i+4*step]-smooth[i-4*step];
          if (Math.abs(broad)<cutoff) continue;
          const fine = smooth[i+step]-smooth[i-step];
          narrow+=fine*fine;
          wide+=broad*broad;
          edges++;
        }
        if (edges<15) continue;
        axes++;
        stronger=Math.max(stronger,narrow/wide);
        weaker=Math.min(weaker,narrow/wide);
      }
      if (axes<2) continue;
      detailed++;
      if (weaker>.18 && stronger>.245) clear++;
    }
    if (dark>gray.length*.87) return 'dark';
    if (!detailed) return 'blank';
    return clear>=Math.max(2,detailed*.55) ? 'clear' : 'soft';
  }

  // Compare a small view of the frame, including the page boundary.
  // Average groups of samples explicitly because mobile video resizers
  // can alias fine text into apparent motion.
  function motionDetector() {
    const surface = document.createElement('canvas');
    const pixels = surface.width = surface.height = 192;
    const ctx = surface.getContext('2d',{willReadFrequently:true});
    const previous = new Uint8Array(24*24);
    const changes = new Int16Array(previous.length);
    const histogram = new Uint16Array(511);
    let ready = false;
    return source => {
      ctx.drawImage(source,0,0,pixels,pixels);
      const rgba = ctx.getImageData(0,0,pixels,pixels).data;
      histogram.fill(0);
      for (let y=0, j=0; y<pixels; y+=8) for (let x=0; x<pixels; x+=8, j++) {
        let total=0;
        for (let v=y; v<y+8; v++) for (let i=4*(v*pixels+x); i<4*(v*pixels+x+8); i+=4) {
          total+=rgba[i]+2*rgba[i+1]+rgba[i+2];
        }
        const value=total>>8;
        changes[j] = value-previous[j];
        histogram[changes[j]+255]++;
        previous[j]=value;
      }
      // A change in exposure affects most of the frame at once. Center
      // on that change before counting areas that actually moved.
      let median = 0, remaining = changes.length/2;
      while ((remaining -= histogram[median]) > 0) median++;
      const exposure = median-255;
      let moving = 0;
      for (const change of changes) if (Math.abs(change-exposure)>25) moving++;
      const moved = ready && moving>=24;
      ready = true;
      return moved;
    };
  }

  function start(video, element) {
    const sample = sampler();
    const moved = motionDetector();
    let timer, last, consecutive = 0, visible;
    function display(key) {
      if (visible===key) return;
      element.textContent = messages[key];
      element.dataset.focus = key==='moving' ? 'soft' : key;
      visible = key;
    }
    display('checking');
    function tick() {
      let reading = 'checking';
      if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        try {
          reading = moved(video) ? 'moving' : measure(video,sample);
        } catch {
          element.textContent = '';
          delete element.dataset.focus;
          return;
        }
      }
      if (reading==='moving' || reading==='checking') {
        video.dispatchEvent(new Event('paperlift-motion'));
      }
      consecutive = reading===last ? consecutive+1 : 1;
      last = reading;
      // Lose the ready state immediately. Require a second sharp, stable
      // frame to restore it so autofocus hunting cannot trigger auto snap.
      if (consecutive>=2 || reading==='moving' || visible==='clear') display(reading);
      timer = setTimeout(tick,150);
    }
    tick();
    return () => {
      clearTimeout(timer);
      sample.ctx.canvas.width = sample.ctx.canvas.height = 1;
      element.textContent = '';
      delete element.dataset.focus;
    };
  }
  return {start,measure};
})();
