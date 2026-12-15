// Estimate the light falling on the sheet independently of the ink. Keep all
// fine detail at capture resolution, including on the worker rendering path.
globalThis.Clarity = (() => {
  const SPILL = 2, SOLID_INK = 3;
  function surface(width, height) {
    return typeof document === 'undefined'
      ? (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : new PixelSurface(width, height))
      : Object.assign(document.createElement('canvas'), {width, height});
  }

  // Morphological closing fills the small dark holes that letters and ruling
  // make in a paper brightness map. A sliding queue keeps each pass linear.
  function closePaper(input, w, h, radius) {
    const row = new Uint8Array(w*h), output = new Uint8Array(w*h);
    const queue = new Uint32Array(Math.max(w,h));
    function pass(src, dest, step, length, lines, largest) {
      for (let line = 0; line < lines; line++) {
        const start = step === 1 ? line*length : line;
        let first = 0, last = 0, end = 0;
        for (let x = 0; x < length; x++) {
          for (; end < length && end <= x+radius; end++) {
            const value = src[start+end*step];
            while (first < last) {
              const prev = src[start+queue[last-1]*step];
              if (largest ? prev > value : prev < value) break;
              last--;
            }
            queue[last++] = end;
          }
          if (queue[first] < x-radius) first++;
          dest[start+x*step] = src[start+queue[first]*step];
        }
      }
    }
    for (const largest of [true, false]) {
      pass(largest ? input : output, row, 1, w, h, largest);
      pass(row, output, w, h, w, largest);
    }
    return output;
  }

  // Look for a shallow, tapered trough that persists for most of the sheet.
  // A narrow crease can otherwise be made darker by the thermal ink curve.
  // Skip sharp rulings, short strokes, deep valleys and repeated grid lines.
  function reduceCreases(levels,paper,w,h,vertical) {
    const span=vertical ? w : h, length=vertical ? h : w;
    if (Math.min(w,h)<80) return;
    const at=(u,v)=>vertical ? v*w+u : u*w+v;
    const depth=new Float32Array(span), samples=new Int16Array(100);
    const margin=Math.ceil(span*.08);
    for (let u=margin;u<span-margin;u++) {
      for (let t=0;t<100;t++) {
        const pos=at(u,Math.floor((t+.5)*length/100));
        samples[t]=paper[pos]-levels[pos];
      }
      samples.sort();
      // Ignore sparse ink over the crease, including lines across a form.
      if (samples[34]>=2) depth[u]=samples[45];
    }
    // If several parallel ridges run across the page, they are likely
    // notebook or table rules. Retain every one, including the palest.
    let groups=0, previous=-span;
    for (let u=margin;u<span-margin;u++) {
      if (depth[u]<13) continue;
      if (u-previous>Math.max(2,span*.015)) groups++;
      previous=u;
    }
    if (groups>=3) return;
    const tracks=[];
    for (let u=margin;u<span-margin;u++) {
      if (depth[u]<3) continue;
      const left=u;
      let peak=u;
      while (depth[u]>=3) {
        if (depth[u]>depth[peak]) peak=u;
        u++;
      }
      const minWidth=Math.max(3,Math.round(Math.min(w,h)*(vertical ? .011 : .02)));
      if (u-left<minWidth || u-left>span*.08 || depth[peak]<9 || depth[peak]>62) continue;
      const tapered = Math.min(depth[left],depth[u-1])<depth[peak]*.63;
      if (!tapered || ((peak===left || peak===u-1) && depth[peak]>36)) continue;
      tracks.push([left,u,peak]);
    }
    if (tracks.length>2) return;
    for (const [left,right,peak] of tracks) {
      for (let u=left-1;u<=right;u++) {
        const shoulder=.52*Math.max(depth[u-1],depth[u+1]);
        const drop=Math.min(depth[peak]+2,Math.max(shoulder,depth[u])*1.22+2);
        for (let v=0;v<length;v++) {
          const i=at(u,v);
          paper[i]-=Math.min(drop,paper[i]*.23);
        }
      }
    }
  }

  function lighting(data, light, width, height) {
    const step = Math.max(1, Math.ceil(Math.max(width,height)/900));
    const w = Math.ceil(width/step), h = Math.ceil(height/step);
    const levels = new Uint8Array(w*h), edge = new Uint8Array(w*h);
    const band = Math.max(1, Math.round(Math.min(w,h)*.06));
    for (let y = 0, at = 0; y < height; y += step) {
      const bottom = Math.min(y+step,height);
      for (let x = 0; x < width; x += step, at++) {
        let sum = 0, peak = 0;
        const right = Math.min(x+step,width);
        for (let j = y; j < bottom; j++) {
          for (let i = j*width+x; i < j*width+right; i++) {
            const v = light[i];
            sum += v;
            peak = Math.max(peak,v);
          }
        }
        const mean = sum/((right-x)*(bottom-y));
        levels[at] = mean + .25*(peak-mean) + .5;
        const distance = Math.min(x,y,width-right,height-bottom);
        if (distance >= step*band) continue;
        const i = 4*((bottom === height ? bottom-1 : y)*width+(right === width ? right-1 : x));
        const r = data[i], g = data[i+1], b = data[i+2];
        const tint = Math.max(r,g,b)-Math.min(r,g,b);
        // Don't let a thin black rule touching the border carry the mask
        // into writing. Only follow solid dark blocks near the very rim.
        const darkRim = distance < step*band*.3 && peak < 85;
        if (tint > 45 || darkRim || (!distance && (mean < 100 || tint > 32))) edge[at] = 1;
      }
    }
    // Remove only spill connected to the outer edge. A dark mark in the body
    // of the page, even a solid QR finder square, stays on the page.
    const queue = new Int32Array(w*h);
    let head = 0, tail = 0;
    function visit(i) {
      if (edge[i] !== 1) return;
      edge[i] = SPILL;
      queue[tail++] = i;
    }
    for (let x = 0; x < w; x++) { visit(x); visit((h-1)*w+x); }
    for (let y = 0; y < h; y++) { visit(y*w); visit(y*w+w-1); }
    while (head < tail) {
      const i = queue[head++];
      if (i%w) visit(i-1);
      if (i%w < w-1) visit(i+1);
      if (i >= w) visit(i-w);
      if (i+w < w*h) visit(i+w);
    }
    // Include the antialiased boundary of the detected spill, but never grow
    // the mask repeatedly into neighbouring content.
    for (let q = 0; q < tail; q++) {
      const i = queue[q];
      const x = i%w;
      for (let j = i >= w ? i-w : i; j <= i+w && j < w*h; j += w) {
        edge[j] = SPILL;
        if (x) edge[j-1] = SPILL;
        if (x < w-1) edge[j+1] = SPILL;
      }
    }
    const radius = Math.max(2,Math.round(Math.min(w,h)*.011));
    const paper = closePaper(levels,w,h,radius);
    const fine = closePaper(levels,w,h,Math.max(1,Math.round(radius*.25)));
    // Large blocks of printing (table headers and logos) can completely
    // cover the local paper. Retain dark islands with a distinct boundary,
    // while normalizing gradual, low-light regions like a phone shadow.
    function inspect(i, at) {
      if (paper[i] >= 126) {
        boundaries++;
        if (paper[i]-paper[at] > 24) abrupt++;
      } else if (!edge[i]) {
        edge[i] = 1;
        queue[tail++] = i;
      }
    }
    for (let i = 0; i < edge.length; i++) if (edge[i] === 1) edge[i] = 0;
    let boundaries, abrupt;
    for (let start = 0; start < paper.length; start++) {
      if (paper[start] >= 126 || edge[start]) continue;
      head = tail = boundaries = abrupt = 0;
      inspect(start,start);
      while (head < tail) {
        const i = queue[head++];
        if (i%w) inspect(i-1,i);
        if (i%w < w-1) inspect(i+1,i);
        if (i >= w) inspect(i-w,i);
        if (i+w < w*h) inspect(i+w,i);
      }
      if (abrupt > boundaries*.4) {
        for (let i = 0; i < tail; i++) edge[queue[i]] = SOLID_INK;
      }
    }
    reduceCreases(levels,paper,w,h,true);
    reduceCreases(levels,paper,w,h,false);
    return {w,h,step,paper,fine,edge};
  }

  function enhance(source, filter, strength = 'normal') {
    const {width,height} = source;
    const output = surface(width,height);
    const context = output.getContext('2d',{willReadFrequently:true});
    context.fillStyle = '#fff';
    context.fillRect(0,0,width,height);
    context.drawImage(source,0,0);
    const frame = context.getImageData(0,0,width,height), data = frame.data;
    const light = new Uint8Array(width*height);
    for (let i = 0, p = 0; i < light.length; i++, p += 4) {
      light[i] = (77*data[p] + 150*data[p+1] + 29*data[p+2] + 128) >> 8;
    }
    const color = filter === 'clean', receipt = filter === 'receipt', bw = filter === 'bw';
    const gain = strength === 'strong' ? 1.24 : strength === 'soft' ? .77 : 1;
    const threshold = (receipt ? .018 : bw ? .038 : .026)/gain;
    const {w,h,step,paper,fine,edge} = lighting(data,light,width,height);
    const offsets = new Uint32Array(width), weights = new Float32Array(width);
    for (let x = 0; x < width; x++) {
      const u = Math.max(0,Math.min(w-1,(x+.5)/step-.5));
      offsets[x] = Math.floor(u);
      weights[x] = u-offsets[x];
    }
    const reach = Math.max(2,Math.round(Math.min(width,height)*.0025));
    for (let y = 0, i = 0; y < height; y++) {
      const v = Math.max(0,Math.min(h-1,(y+.5)/step-.5));
      const top = Math.floor(v)*w, bottom = Math.min(top+w,(h-1)*w);
      const dy = v-Math.floor(v), nearest = dy < .5 ? top : bottom;
      const up = y >= reach ? width*reach : 0;
      const down = y+reach < height ? width*reach : 0;
      for (let x = 0; x < width; x++, i++) {
        const p = 4*i, l = light[i];
        const left = offsets[x], dx = weights[x], right = Math.min(w-1,left+1);
        const region = edge[nearest+(dx < .5 ? left : right)];
        if (region === SPILL) {
          data[p] = data[p+1] = data[p+2] = 255;
          continue;
        }
        const local = (1-dy)*((1-dx)*paper[top+left]+dx*paper[top+right])
          + dy*((1-dx)*paper[bottom+left]+dx*paper[bottom+right]);
        const spread = color
          ? Math.max(data[p],data[p+1],data[p+2])-Math.min(data[p],data[p+1],data[p+2]) : 0;
        // Most of a page is blank. Skip the fine contrast pass there.
        if (region !== SOLID_INK && l >= 36 && spread <= 34 && local-l <= Math.max(4.5,threshold*local)) {
          data[p] = data[p+1] = data[p+2] = 255;
          continue;
        }
        // A thin stroke has lighter paper on opposite sides. A shadow edge
        // usually has just one bright side. Give the former a lower threshold.
        const across = x >= reach && x+reach < width ? Math.min(light[i-reach],light[i+reach]) : l;
        const ridge = Math.max(0, Math.max(across,Math.min(light[i-up],light[i+down]))-l);
        const detail = x && y && x+1 < width && y+1 < height
          ? .25*(light[i-1]+light[i+1]+light[i-width]+light[i+width])-l : 0;
        const tight = (1-dy)*((1-dx)*fine[top+left]+dx*fine[top+right])
          + dy*((1-dx)*fine[bottom+left]+dx*fine[bottom+right]);
        const base = Math.max(36,local);
        // Denoise the paper before boosting faint text. Sharpen clear strokes
        // only, so camera grain does not turn into dark freckles in a shadow.
        const sharpen = detail < 0 ? .18 : Math.max(-.58,Math.min(.32, (base-l)/base*6-.94));
        const contrast = (base-l+Math.max(-16,Math.min(16,detail*sharpen)))/base;
        const support = Math.min(1, Math.max(0, (contrast-.205)*8,
          (Math.max(ridge,tight-l)/Math.max(4,local-l)-.36)*2.2));
        const ink = Math.max(0, contrast-Math.max(threshold,4.5/base))*support;
        // Continuous coverage avoids a brittle one-bit cutoff on thin letters.
        // Thermal print gets more lift in the faintest part of the curve.
        let density = ink*gain;
        if (receipt) density = density*7.5/(1+6.5*density);
        else if (bw) density = density*2;
        else if (color) density = density*2.65/(1+1.3*density);
        else density = density*1.32;
        if (region === SOLID_INK) density = Math.max(density,1-Math.max(0,l-53)/167);
        else if (l < 35) density = Math.max(density,(35-l)/20);
        if (spread > 34) density = Math.max(density, Math.min(1,(spread-34)/50)*(1-l/245));
        const tone = 255*(1-Math.min(1,density));
        if (color) {
          const chroma = Math.min(1,density*4)*1.35;
          data[p] = tone + (data[p]-l)*chroma;
          data[p+1] = tone + (data[p+1]-l)*chroma;
          data[p+2] = tone + (data[p+2]-l)*chroma;
        } else data[p] = data[p+1] = data[p+2] = tone;
      }
    }
    context.putImageData(frame,0,0);
    return output;
  }

  return {enhance};
})();
