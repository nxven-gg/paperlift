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
    const levels = new Uint8Array(w*h), darkest = new Uint8Array(w*h), edge = new Uint8Array(w*h);
    const band = Math.max(1, Math.round(Math.min(w,h)*.06));
    for (let y = 0, at = 0; y < height; y += step) {
      const bottom = Math.min(y+step,height);
      for (let x = 0; x < width; x += step, at++) {
        let sum = 0, peak = 0, low = 255;
        const right = Math.min(x+step,width);
        for (let j = y; j < bottom; j++) {
          for (let i = j*width+x; i < j*width+right; i++) {
            const v = light[i];
            sum += v;
            peak = Math.max(peak,v);
            low = Math.min(low,v);
          }
        }
        const mean = sum/((right-x)*(bottom-y));
        levels[at] = mean + .25*(peak-mean) + .5;
        darkest[at] = low;
        const side = Math.min(x,width-right), end = Math.min(y,height-bottom);
        const distance = Math.min(side,end);
        const corner = side+end < step*band*2.75;
        if (!corner && distance >= step*band) continue;
        const i = 4*((bottom === height ? bottom-1 : y)*width+(right === width ? right-1 : x));
        const r = data[i], g = data[i+1], b = data[i+2];
        const tint = Math.max(r,g,b)-Math.min(r,g,b);
        // Don't let a thin black rule touching the border carry the mask
        // into writing. Only follow solid dark blocks near the very rim.
        const darkRim = distance < step*band*.3 && peak < 85;
        const darkSurface = mean < 138 && tint > 19;
        if (tint > 45 || darkRim || darkSurface || (!distance && (mean < 118 || tint > 32))) edge[at] = 1;
      }
    }
    // A very thin sliver may occupy only one pixel of each sample. Follow
    // long runs parallel to the rim, ignoring short printed strokes.
    function slivers(start,increment,length,inside) {
      let run = 0;
      for (let j = 0; j <= length; j++) {
        const i = start+j*increment;
        if (j < length && levels[i+inside]-darkest[i] > 34) run++;
        else {
          if (run >= Math.max(5,length*.02)) {
            for (let k = 1; k <= run; k++) edge[i-k*increment] = 1;
          }
          run = 0;
        }
      }
    }
    if (Math.min(w,h)>12) {
      slivers(0,w,h,3);
      slivers(w-1,w,h,-3);
      slivers(0,1,w,3*w);
      slivers((h-1)*w,1,w,-3*w);
    }
    // Deskew can add a pure-white wedge. Extend the measured paper level
    // through it in the lighting model only. Otherwise interpolation from
    // 255 down to the photographed sheet produces a false ink line.
    function margin(start,increment) {
      let i = start, run = 0;
      while (run < band*2 && darkest[i] >= 254) { i += increment; run++; }
      if (run >= band*2) return;
      // The last cell in a deskew wedge often mixes white with shaded
      // paper. Estimate the paper from inside, even when the illumination
      // is low. The median ignores a single ink stroke or bright outlier.
      const a=levels[i+increment], b=levels[i+2*increment], c=levels[i+3*increment];
      const inside = a+b+c-Math.max(a,b,c)-Math.min(a,b,c);
      if (inside < 36 || inside >= 254) return;
      if (!run && !(levels[i]>inside+18 && darkest[i]<inside+12)) return;
      for (let j = 0; j <= run; j++) levels[i-j*increment] = inside;
    }
    if (Math.min(w,h)>12) {
      for (let x = 0; x < w; x++) { margin(x,w); margin((h-1)*w+x,-w); }
      for (let y = 0; y < h; y++) { margin(y*w,1); margin((y+1)*w-1,-1); }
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
      const x = i%w, y = Math.floor(i/w);
      const corner = Math.min(x,w-1-x)+Math.min(y,h-1-y) < band*2.75;
      const pad = corner ? Math.max(2,Math.round(band*.13)) : 1;
      const left = Math.max(0,x-pad), right = Math.min(w,x+pad+1);
      for (let row = Math.max(0,y-pad); row <= y+pad && row < h; row++) {
        for (let col = left; col < right; col++) edge[row*w+col] = SPILL;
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
    return {w,h,step,paper,fine,edge,darkest,levels};
  }

  // In a reduced photo a bright JPEG fringe around a glyph can be
  // lighter than the actual paper. A local upper quantile keeps this
  // fringe from becoming a gray box around the text after normalization.
  function paperTone({w,h,paper,levels,edge}) {
    const bins = new Int32Array(256);
    const radius = Math.max(4,Math.round(Math.min(w,h)*.014));
    for (let y=0,k=0;y<h;y++) {
      const a=Math.max(0,y-radius)*w, b=Math.min(h,y+radius+1)*w;
      bins.fill(0);
      for (let x=0;x<radius && x<w;x++) {
        for (let i=a+x;i<b;i+=w) bins[levels[i]]++;
      }
      let tone=0, below=0;
      for (let x=0;x<w;x++,k++) {
        if (x>radius) for (let i=a+x-radius-1;i<b;i+=w) {
          bins[levels[i]]--;
          below-=levels[i]<tone;
        }
        if (x+radius<w) for (let i=a+x+radius;i<b;i+=w) {
          bins[levels[i]]++;
          below+=levels[i]<tone;
        }
        const target=(b-a)/w*(Math.min(w,x+radius+1)-Math.max(0,x-radius))*.69;
        while (tone>0 && below>=target) below-=bins[--tone];
        while (tone<255 && below+bins[tone]<target) below+=bins[tone++];
        if (!edge[k]) paper[k]=Math.max(paper[k]*.80,Math.min(paper[k],tone));
      }
    }
  }

  // The brightest pixels in a dark phone shadow can be several noise
  // levels above the paper. Measure this spread against the darkest sample
  // in each cell. A low percentile keeps printed strokes out of the estimate.
  function grainFloor({w,h,step,paper,darkest,edge,levels}) {
    const side = Math.max(16,Math.round(Math.min(w,h)*.045));
    const cols = Math.ceil(w/side), rows = Math.ceil(h/side);
    const values = new Float32Array(cols*rows), bins = new Int32Array(64);
    // Larger cells include more samples, so the minimum falls further
    // below the average. Reduce the multiplier accordingly.
    const factor = step === 1 ? 3.4 : step === 2 ? 2.4 : step === 3 ? 2.1 : 1.95;
    const within = step === 2 ? 1.75 : 1.38;
    // Single-pixel samples lack the averaging of larger cells. Require
    // stronger evidence before treating a cluster of them as a glyph.
    const inkThreshold = step === 1 ? .93 : .61;
    for (let row = 0, k = 0; row < rows; row++) {
      const bottom = Math.min(h,(row+1)*side);
      for (let col = 0; col < cols; col++,k++) {
        const right = Math.min(w,(col+1)*side);
        // A last strip only one or two samples deep may contain entirely
        // white deskew padding or masked spill. Overlap the preceding
        // tile so the noise estimate still comes from photographed paper.
        const x0 = Math.max(0,right-side), y0 = Math.max(0,bottom-side);
        bins.fill(0);
        let n = 0;
        for (let y = y0; y < bottom; y++) {
          for (let x = x0, i = y*w+x; x < right; x++,i++) {
            if (edge[i] === SPILL || paper[i] < 48 || darkest[i] > levels[i]) continue;
            const range = Math.round((levels[i]-darkest[i])*within);
            bins[Math.min(63,Math.max(paper[i]-darkest[i],range))]++;
            n++;
          }
        }
        let p = 0, count = n*.35;
        while (p < 63 && (count -= bins[p]) > 0) p++;
        values[k] = Math.min(52,Math.max(0,(p-.4)*factor));
      }
    }
    const floor = new Uint8Array(w*h), signal = new Uint8Array(w*h);
    for (let y = 0, i = 0; y < h; y++) {
      const v = Math.max(0,Math.min(rows-1,(y+.5)/side-.5));
      const a = Math.floor(v)*cols, b = Math.min(a+cols,(rows-1)*cols), dy = v-Math.floor(v);
      for (let x = 0; x < w; x++,i++) {
        const u = Math.max(0,Math.min(cols-1,(x+.5)/side-.5));
        const l = Math.floor(u), r = Math.min(l+1,cols-1), dx = u-l;
        const p = floor[i] = Math.round((1-dy)*((1-dx)*values[a+l]+dx*values[a+r])
          +dy*((1-dx)*values[b+l]+dx*values[b+r]));
        signal[i] = Math.min(4,Math.max(0,(paper[i]-darkest[i]-inkThreshold*p)/Math.max(1,p*.11)));
      }
    }
    // Restore sensitivity near coherent clusters (letters), or along a
    // line in either axis (rules). A lone noise peak cannot pass this test.
    for (let y = 3; y < h-3; y++) {
      for (let x = 3, i = y*w+3; x < w-3; x++,i++) {
        if (floor[i] < 5) continue;
        let sum = 0, vertical = 0, horizontal = 0;
        for (let j = -2; j <= 2; j++) {
          const u = i+j*w;
          sum += signal[u-2]+signal[u-1]+signal[u]+signal[u+1]+signal[u+2];
          vertical += signal[u];
          horizontal += signal[i+j];
        }
        horizontal += signal[i-3]+signal[i+3];
        vertical += signal[i-3*w]+signal[i+3*w];
        const support = Math.max(sum/2.1,vertical,horizontal);
        floor[i] *= 1-.71*Math.min(1,Math.max(0,(support-6)/9));
      }
    }
    return floor;
  }

  // A small amount in a table may be much paler than the lines around it.
  // Measure the contrast within clusters of short strokes independently of
  // the page black point. Require detail on both axes so a shadow boundary
  // or an isolated speck cannot be treated like a printed word.
  function smallPrint({w,h,paper,levels,edge},floorMap) {
    const stride = Math.max(5,Math.round(Math.min(w,h)*.013));
    const cols = Math.ceil(w/stride), rows = Math.ceil(h/stride);
    const evidence = new Float32Array(cols*rows), contrast = new Float32Array(cols*rows);
    const histogram = new Int32Array(128);
    for (let y = 0, k = 0; y < h; y += stride) {
      const top = Math.max(1,y-stride), bottom = Math.min(h-1,y+2*stride);
      for (let x = 0; x < w; x += stride, k++) {
        const left = Math.max(1,x-stride), right = Math.min(w-1,x+2*stride);
        histogram.fill(0);
        let horizontal = 0, vertical = 0, n = 0;
        for (let v = top; v < bottom; v++) {
          for (let i = v*w+left; i < v*w+right; i++) {
            const p = paper[i], l = levels[i], gap = p-l;
            if (gap < Math.max(4,floorMap[i]*.72) || p < 50 || edge[i] === SPILL) continue;
            const t = Math.max(5,p*.032);
            if (Math.max(levels[i-1],levels[i+1])-l > t) horizontal++;
            if (Math.max(levels[i-w],levels[i+w])-l > t) vertical++;
            histogram[Math.min(127,Math.floor(128*gap/p))]++;
            n++;
          }
        }
        const signals = Math.min(horizontal,vertical);
        if (signals < 5) continue;
        let q = 127, tail = Math.max(4,Math.ceil(n*.15));
        while (q > 0 && (tail -= histogram[q]) > 0) q--;
        evidence[k] = Math.min(1,(signals-4)/12);
        contrast[k] = q/128;
      }
    }
    const confidence = new Uint8Array(w*h), level = new Uint8Array(w*h);
    for (let y = 0, i = 0; y < h; y++) {
      const v = Math.max(0,Math.min(rows-1,(y+.5)/stride-.5));
      const a = Math.floor(v)*cols, b = Math.min(a+cols,(rows-1)*cols), dy = v-Math.floor(v);
      for (let x = 0; x < w; x++,i++) {
        const u = Math.max(0,Math.min(cols-1,(x+.5)/stride-.5));
        const l = Math.floor(u), r = Math.min(l+1,cols-1), dx = u-l;
        confidence[i] = 255*((1-dy)*((1-dx)*evidence[a+l]+dx*evidence[a+r])
          +dy*((1-dx)*evidence[b+l]+dx*evidence[b+r]));
        level[i] = 255*((1-dy)*((1-dx)*contrast[a+l]+dx*contrast[a+r])
          +dy*((1-dx)*contrast[b+l]+dx*contrast[b+r]));
      }
    }
    return {confidence,level};
  }

  // Estimate a black point from the darkest strokes in each neighbourhood.
  // Sample ink at source resolution so even a hairline survives in the map.
  // Blank tiles borrow the page estimate instead of amplifying camera noise.
  function inkMap({w,h,step,paper,darkest,edge}) {
    const side = Math.max(23,Math.round(Math.min(w,h)*.082));
    const cols = Math.ceil(w/side), rows = Math.ceil(h/side);
    const tiles = new Float32Array(cols*rows), global = new Int32Array(128);
    const bins = new Int32Array(128), columns = new Uint8Array(side);
    function percentile(histogram,count) {
      let remaining = Math.max(3,Math.ceil(count*.036));
      for (let i = 127; i > 0; i--) {
        remaining -= histogram[i];
        if (remaining <= 0) return i/128;
      }
      return 0;
    }
    let count = 0;
    for (let y = 0, k = 0; y < h; y += side) {
      const bottom = Math.min(y+side,h);
      for (let x = 0; x < w; x += side, k++) {
        bins.fill(0);
        let n = 0;
        const right = Math.min(x+side,w);
        for (let j = y; j < bottom; j++) {
          for (let i = j*w+x; i < j*w+right; i++) {
            if (edge[i] === SPILL || paper[i] < 50) continue;
            const level = Math.max(0,127-Math.floor(128*darkest[i]/paper[i]));
            bins[level]++;
            global[level]++;
            n++;
          }
        }
        const peak = percentile(bins,n);
        // A single long horizontal or vertical rule should not control the
        // weight of every letter next to it. Look for detail in both axes.
        columns.fill(0);
        let activeRows = 0, activeCols = 0;
        const cutoff = Math.max(.04,peak*.5);
        for (let j = y; j < bottom; j++) {
          let active = false;
          for (let u = x; u < right; u++) {
            const i = j*w+u;
            if (edge[i] === SPILL || darkest[i] >= paper[i]*(1-cutoff)) continue;
            if (!columns[u-x]) { columns[u-x] = 1; activeCols++; }
            active = true;
          }
          if (active) activeRows++;
        }
        if (Math.min(activeCols,activeRows) >= side*.24 && peak > .032) tiles[k] = peak;
        count += n;
      }
    }
    const occupied = tiles.filter(value=>value>0).sort();
    const typical = Math.max(.19,Math.min(.65,occupied[Math.floor(occupied.length*.75)] || percentile(global,count)));
    for (let k = 0; k < tiles.length; k++) {
      if (!tiles[k]) tiles[k] = typical;
    }
    return {cols, rows, tiles, stride:side*step};
  }

  // A few grains survive local contrast correction on blank paper.
  // Measure their surroundings at a consistent scale in preview and export.
  // Keep the original pixels near print, even if a decimal, accent or dot
  // is much smaller than the camera noise elsewhere on the page.
  function clearSpecks(data,width,height,light,{w,step,paper}) {
    const shortEdge = Math.min(width,height);
    if (shortEdge < 240) return;
    const side = Math.max(2,Math.round(shortEdge/180));
    const cols = Math.ceil(width/side), rows = Math.ceil(height/side);
    // Six empty cells around the grid keep the neighborhood tests in bounds.
    const stride = cols+12, size = stride*(rows+12);
    const mass = new Uint32Array(size), keep = new Uint8Array(size);
    const area = side*side;
    // The luminance buffer is free after enhancement. Reuse it as a stroke mask.
    const strokes = light;
    for (let y=0; y<height; y++) {
      const row = (6+Math.floor(y/side))*stride+6;
      const sourceRow = Math.floor(y/step)*w;
      for (let x=0, i=y*width; x<width; x++, i++) {
        const p = 4*i, original = light[i];
        strokes[i] = 0;
        if (data[p] === 255 && data[p+1] === 255 && data[p+2] === 255) continue;
        const k = row+Math.floor(x/side);
        const min = Math.min(data[p],data[p+1],data[p+2]);
        const max = Math.max(data[p],data[p+1],data[p+2]);
        const value = (min+max)>>1;
        mass[k] += Math.max(0,232-value);
        if (value<201) strokes[i] = 1;
        // Always keep colored pen and marks that were already very
        // dark against the surrounding paper before contrast adjustment.
        if (max-min>60 || (original<64 && original*4<paper[sourceRow+Math.floor(x/step)])) keep[k] = 1;
      }
    }
    // A dashed rule may have little ink, but it is concentrated along
    // one axis. A strip of shadow grain spreads into the cells beside it.
    function aligned(i,d) {
      let center=0, sides=0, low=Infinity, high=0;
      const across = d===1 ? stride : 1;
      for (let k=-3; k<=3; k++) {
        const j=i+k*d;
        if (mass[j]<side*9) return false;
        low=Math.min(low,mass[j]); high=Math.max(high,mass[j]);
        center+=mass[j];
        sides+=mass[j-across]+mass[j+across];
      }
      return sides < center*.35 || low>.85*high;
    }
    for (let y=0; y<rows; y++) {
      for (let x=0, i=(y+6)*stride+6; x<cols; x++, i++) {
        if (!mass[i]) continue;
        let total = 0;
        for (let j=i-stride; j<=i+stride; j+=stride) total+=mass[j-1]+mass[j]+mass[j+1];
        const group = total>=area*300;
        if (!group && !aligned(i,1) && !aligned(i,stride) &&
            !aligned(i,stride+1) && !aligned(i,stride-1)) continue;
        const extent = (group ? 2 : 4)*stride;
        for (let j=i-extent; j<=i+extent; j+=stride) keep.fill(1,j-5,j+6);
      }
    }
    // Fine print can break into separate stems after sharpening. A line
    // of text spans multiple columns even when none of the individual
    // letters looks dense. Preserve the row, including punctuation and
    // faded letters between stronger ones, before testing isolated marks.
    const strip = new Uint32Array(stride);
    for (let y=0; y<rows; y++) {
      const row = (y+6)*stride;
      for (let x=6; x<cols+6; x++) {
        const i = row+x;
        strip[x] = mass[i-stride]+mass[i]+mass[i+stride];
      }
      let active=0, total=0;
      const limit = area*10;
      for (let x=2; x<cols+10; x++) {
        active += strip[x]>limit;
        total += strip[x];
        if (x>=11) {
          active -= strip[x-9]>limit;
          total -= strip[x-9];
        }
        // Allow wider spaces between the stems of separate digits.
        // Require more ink in that case than for a continuous line.
        const minimum = active<7 ? 310 : 130;
        if (x<10 || active<6 || total<area*minimum || !strip[x-4]) continue;
        for (let j=row-stride; j<=row+stride; j+=stride) keep.fill(1,j+x-8,j+x+1);
      }
    }
    // A lone page number, checkmark or dash may have too little ink to
    // qualify as a group. Follow connected strokes only in sparse cells.
    // Stop as soon as the mark spans more than a typical dust particle.
    const span = Math.max(6,Math.round(shortEdge*.0085));
    // Pending pixels fit in a square smaller than span until we accept.
    const queue = new Uint32Array(span*span);
    function isStroke(start) {
      let left=start%width, right=left, top=Math.floor(start/width), bottom=top;
      let head=0, tail=1;
      queue[0]=start;
      strokes[start]=0;
      while (head<tail) {
        const at=queue[head++], x=at%width, y=Math.floor(at/width);
        for (let v=Math.max(0,y-1); v<=Math.min(height-1,y+1); v++) {
          for (let u=Math.max(0,x-1); u<=Math.min(width-1,x+1); u++) {
            const i=v*width+u;
            if (!strokes[i]) continue;
            left=Math.min(left,u); right=Math.max(right,u);
            top=Math.min(top,v); bottom=Math.max(bottom,v);
            if (right-left+1>=span || bottom-top+1>=span) return true;
            strokes[i]=0;
            queue[tail++]=i;
          }
        }
      }
      return false;
    }
    for (let y=0; y<height; y++) {
      const row = (6+Math.floor(y/side))*stride+6;
      for (let x=0; x<cols; x++) {
        const k = row+x;
        if (keep[k] || !mass[k]) continue;
        const end = y*width+Math.min(width,(x+1)*side);
        for (let i=y*width+x*side; i<end; i++) {
          if (!strokes[i] || !isStroke(i)) continue;
          for (let j=k-2*stride; j<=k+2*stride; j+=stride) keep.fill(1,j-2,j+3);
          break;
        }
      }
    }
    // Clear entire horizontal runs without allocating another full image.
    for (let y=0; y<height; y++) {
      const row = (6+Math.floor(y/side))*stride+6;
      for (let x=0; x<cols;) {
        if (keep[row+x]) { x++; continue; }
        const start = x;
        while (x<cols && !keep[row+x]) x++;
        data.fill(255,4*(y*width+start*side),4*(y*width+Math.min(width,x*side)));
      }
    }
  }

  // The broad page estimate can fill in the centers of small letters.
  // Track the two deepest ink samples near each character. Weight the
  // second more heavily so a single bad camera pixel cannot set the tone.
  function strokeMap({w,h,darkest,paper,edge}) {
    const level = new Uint8Array(w*h), result = new Uint8Array(w*h);
    const high = new Uint8Array(w*h), runnerUp = new Uint8Array(w*h);
    for (let i=0;i<level.length;i++) {
      if (paper[i]>50 && edge[i]!==SPILL) level[i]=Math.max(0,255-255*darkest[i]/paper[i]);
    }
    const radius = Math.max(2,Math.round(Math.min(w,h)*.006));
    // Two separable passes keep the work bounded on the lighting grid.
    for (let y=0,i=0;y<h;y++) {
      for (let x=0;x<w;x++,i++) {
        let first=0, second=0;
        const end=i+Math.min(radius,w-1-x);
        for (let j=i-Math.min(x,radius);j<=end;j++) {
          const v=level[j];
          if (v>first) { second=first; first=v; }
          else if (v>second) second=v;
        }
        high[i]=first;
        runnerUp[i]=second;
      }
    }
    for (let y=0,i=0;y<h;y++) {
      const up=w*Math.min(radius,y), down=w*Math.min(radius,h-1-y);
      for (let x=0;x<w;x++,i++) {
        let first=0, second=0;
        for (let j=i-up;j<=i+down;j+=w) {
          const v=high[j];
          if (v>first) { second=Math.max(first,runnerUp[j]); first=v; }
          else if (v>second) second=v;
        }
        result[i]=(second*3+first)>>2;
      }
    }
    return result;
  }

  const profiles = {
    // Black point scale, minimum, maximum, detail gain, noise floor, curve
    pro:     [.97,.098,.70,.96,.022,.38],
    clean:   [1.04,.135,.76,.70,.023,.10],
    gray:    [1.09,.15,.78,.66,.021,.04],
    receipt: [.89,.078,.68,.84,.017,.18],
    bw:      [.87,.12,.62,1,.026,.72]
  };

  function enhance(source, filter, strength = 'normal', lowResolution = false) {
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
    const color = filter === 'clean' || filter === 'pro';
    const [scale,minimum,maximum,sharpness,floor,curve] = profiles[filter] || profiles.clean;
    const gain = strength === 'strong' ? 1.2 : strength === 'soft' ? .8 : 1;
    const threshold = floor/gain;
    const model = lighting(data,light,width,height);
    const {w,h,step,paper,fine,edge} = model;
    // At native size estimate noise before paperTone clips its bright tail.
    if (lowResolution && color && step > 1) paperTone(model);
    const floorMap = color && grainFloor(model);
    if (lowResolution && color && step === 1) paperTone(model);
    const print = color && smallPrint(model,floorMap);
    const strokes = filter === 'pro' && strokeMap(model);
    const {cols,rows,tiles,stride} = inkMap(model);
    const offsets = new Uint32Array(width), weights = new Float32Array(width);
    const tileX = new Uint16Array(width), tileWeight = new Float32Array(width);
    for (let x = 0; x < width; x++) {
      const u = Math.max(0,Math.min(w-1,(x+.5)/step-.5));
      offsets[x] = Math.floor(u);
      weights[x] = u-offsets[x];
      const pos = Math.max(0,Math.min(cols-1,(x+.5)/stride-.5));
      tileX[x] = Math.floor(pos);
      tileWeight[x] = pos-tileX[x];
    }
    const reach = Math.max(2,Math.round(Math.min(width,height)*.0018));
    for (let y = 0, i = 0; y < height; y++) {
      const v = Math.max(0,Math.min(h-1,(y+.5)/step-.5));
      const top = Math.floor(v)*w, bottom = Math.min(top+w,(h-1)*w);
      const dy = v-Math.floor(v), nearest = dy < .5 ? top : bottom;
      const up = y >= reach ? width*reach : 0;
      const down = y+reach < height ? width*reach : 0;
      const pos = Math.max(0,Math.min(rows-1,(y+.5)/stride-.5));
      const row = Math.floor(pos)*cols, after = Math.min(row+cols,(rows-1)*cols);
      const frac = pos-Math.floor(pos);
      for (let x = 0; x < width; x++, i++) {
        const p = 4*i, l = light[i];
        const left = offsets[x], dx = weights[x], right = Math.min(w-1,left+1);
        const at = nearest+(dx < .5 ? left : right);
        const region = edge[at];
        if (region === SPILL) {
          data[p] = data[p+1] = data[p+2] = 255;
          continue;
        }
        const local = (1-dy)*((1-dx)*paper[top+left]+dx*paper[top+right])
          + dy*((1-dx)*paper[bottom+left]+dx*paper[bottom+right]);
        const spread = color
          ? Math.max(data[p],data[p+1],data[p+2])-Math.min(data[p],data[p+1],data[p+2]) : 0;
        // Most of a page is blank. Skip the fine contrast pass there.
        const grainMinimum = floorMap ? floorMap[at] : 0;
        const weak = print ? Math.min(1, Math.max(0,(.39-print.level[at]/255)*5)) : 0;
        const text = print ? weak*print.confidence[at]/255 : 0;
        const cutoff = Math.max(grainMinimum,Math.max(3.5,threshold*local)*(1-.5*text));
        if (region !== SOLID_INK && l >= 36 && spread <= 34 && local-l <= cutoff) {
          data[p] = data[p+1] = data[p+2] = 255;
          continue;
        }
        // A thin stroke has lighter paper on opposite sides. A shadow edge
        // usually has just one bright side. Give the former a lower threshold.
        const a = x >= reach ? light[i-reach] : l, b = x+reach < width ? light[i+reach] : l;
        const c = light[i-up], d = light[i+down];
        const ridge = Math.max(0, Math.max(Math.min(a,b),Math.min(c,d))-l);
        const detail = x && y && x+1 < width && y+1 < height
          ? .25*(light[i-1]+light[i+1]+light[i-width]+light[i+width])-l : 0;
        const tight = (1-dy)*((1-dx)*fine[top+left]+dx*fine[top+right])
          + dy*((1-dx)*fine[bottom+left]+dx*fine[bottom+right]);
        const base = Math.max(36,local);
        const tx = tileX[x], nx = Math.min(cols-1,tx+1), blend = tileWeight[x];
        const peak = (1-frac)*((1-blend)*tiles[row+tx]+blend*tiles[row+nx])
          + frac*((1-blend)*tiles[after+tx]+blend*tiles[after+nx]);
        const black = Math.min(maximum,Math.max(minimum,peak*scale));
        // Reverse a little optical blur at two scales. Only strong detail
        // receives the full boost. Suppress isolated flecks on blank paper.
        const gap = base-l;
        const boost = Math.max(0,Math.min(1,(gap-5)/Math.max(10,black*base*.23)));
        // A camera speck has a sharp single-pixel peak with little support
        // from its neighbours. Limit its influence before boosting the ink.
        const grain = Math.max(-3.2,Math.min(3.2,detail*.74));
        const high = (detail-grain)*.74+((a+b+c+d)*.25-l-grain)*.44;
        const adjust = sharpness*boost*high-grain;
        const contrast = (gap+Math.max(-.12*base,Math.min(.16*base,adjust)))/base;
        const support = Math.min(1, Math.max(text, (contrast-.215)*8,
          (Math.max(ridge,tight-l)/Math.max(4,gap)-.37)*2.35));
        const localInk = print ? print.level[at]/255 : 0;
        let density;
        if (lowResolution && color) {
          // Small letters have only a few independent samples per stroke.
          // Preserve fractional coverage, with a soft shoulder for faint
          // figures instead of an edge threshold that splits the digits.
          const target = Math.max(.116,localInk*1.11);
          const inkPoint = black-text*.96*Math.max(0,black-target);
          const level = Math.max(.15,Math.min(.68,inkPoint*1.12+.024));
          const relative = (gap-detail*.52)/base;
          const coverage = Math.min(1,Math.max(0,(relative-.024)/level*gain));
          density = coverage*(1.4-.4*coverage);
          density *= Math.min(1,Math.max(support*.6,density*3.5-.42));
        } else {
          const noise = Math.max(threshold,4.35/base)*(1-.5*text);
          const inkPoint = black-text*.85*Math.max(0,black-Math.max(.105,localInk*1.3));
          const adjusted = contrast + text*(gap/base-contrast)*.75;
          const coverage = Math.min(1,Math.max(0,adjusted-noise)*gain/Math.max(.045,inkPoint-noise));
          density = support*(coverage + curve*coverage*(1-coverage)*(2*coverage-1));
        }
        if (strokes && region!==SOLID_INK && spread<35 && x && y && x+1<width && y+1<height) {
          // Recover the two sides of a softened stroke before increasing
          // contrast. The diagonal samples distinguish corners from noise.
          const ink = ((1-dy)*((1-dx)*strokes[top+left]+dx*strokes[top+right])
            +dy*((1-dx)*strokes[bottom+left]+dx*strokes[bottom+right]))/255;
          const diagonal = light[i-width-1]+light[i-width+1]+light[i+width-1]+light[i+width+1];
          const edgeDetail = (8*detail+diagonal-4*l)/12;
          const target = Math.min(.80,Math.max(.116,ink*1.27));
          const rel = (gap+Math.max(-.2*base,Math.min(.24*base,1.6*edgeDetail)))/base;
          const shape = Math.max(0,Math.min(1,(rel*gain/target-.115)/.885));
          const sharp = shape*(1+.76*(1-shape)*(2*shape-1));
          const confidence = Math.min(1,Math.max(0,(ink-.075)*11));
          // Keep partial pixel coverage in compressed or enlarged photos.
          // Dense print has enough samples to separate thinner strokes.
          const blend = lowResolution ? .28 : .84;
          density += blend*confidence*(sharp-density);
        }
        if (region === SOLID_INK) density = Math.max(density,1-Math.max(0,l-53)/167);
        else if (l < 35) density = Math.max(density,(35-l)/20);
        if (spread > 34) density = Math.max(density, Math.min(1,(spread-34)/50)*(1-l/245));
        if (grainMinimum && spread < 34 && region !== SOLID_INK && base > 45) {
          density *= Math.min(1,Math.max(0,(gap-grainMinimum)/Math.max(3,grainMinimum*.43)));
        }
        const tone = 255*(1-Math.min(1,density));
        if (color) {
          const chroma = Math.min(1,density*4)*(strokes && spread<26 ? .22 : 1.35);
          data[p] = tone + (data[p]-l)*chroma;
          data[p+1] = tone + (data[p+1]-l)*chroma;
          data[p+2] = tone + (data[p+2]-l)*chroma;
        } else data[p] = data[p+1] = data[p+2] = tone;
      }
    }
    if (color) clearSpecks(data,width,height,light,model);
    context.putImageData(frame,0,0);
    return output;
  }

  return {enhance};
})();
