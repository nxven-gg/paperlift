const Scan = (() => {
  const box = (inset = 0) => [[inset, inset], [1 - inset, inset], [1 - inset, 1 - inset], [inset, 1 - inset]];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const canvas = (width, height) => typeof document === 'undefined'
    ? (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : new PixelSurface(width, height))
    : Object.assign(document.createElement('canvas'), {width, height});
  const pixels = (surface) => surface.getContext('2d', {willReadFrequently: true});
  const luma = (r, g, b) => .299 * r + .587 * g + .114 * b;

  function valid(points, minimum = .015) {
    let area = 0;
    for (let i = 0; i < 4; i++) {
      const [x, y] = points[i], [a, b] = points[(i + 1) % 4], [c, d] = points[(i + 2) % 4];
      if ((a - x) * (d - b) - (b - y) * (c - a) <= 0) return false;
      area += x * b - a * y;
    }
    return area / 2 >= minimum;
  }

  // Geometry runs on a reduced copy. Resampling and enhancement use the capture itself.
  const previews = new WeakMap(), transferred = new WeakMap();
  function preview(source) {
    if (previews.has(source)) return previews.get(source);
    const scale = Math.min(1, 480 / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const ctx = pixels(canvas(width, height));
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const neutral = new Uint8Array(width * height), light = new Uint8Array(neutral.length);
    for (let i = 0; i < neutral.length; i++) {
      const r = rgba[4*i], g = rgba[4*i+1], b = rgba[4*i+2];
      const chroma = Math.max(r,g,b) - Math.min(r,g,b);
      light[i] = Math.round(luma(r,g,b));
      neutral[i] = Math.max(0, light[i] - .78 * chroma);
    }
    const result = {width,height,neutral,light};
    previews.set(source,result);
    return result;
  }

  function splitThreshold(values) {
    const bins = new Uint32Array(256);
    let total = 0;
    for (const value of values) { bins[value]++; total += value; }
    let count = 0, partial = 0, best = 0, threshold = 128;
    for (let value = 0; value < 255; value++) {
      count += bins[value];
      partial += value * bins[value];
      if (!count || count === values.length) continue;
      const other = values.length - count;
      const diff = partial/count - (total-partial)/other;
      const score = diff*diff*count*other;
      if (score > best) { best = score; threshold = value; }
    }
    return threshold;
  }

  // When a desk and a page are both pale, a global threshold usually splits
  // off the lettering. Try a second split near the surrounding desk tone.
  function borderTone(values,width,height) {
    const rim=[];
    for (let x=0;x<width;x+=4) rim.push(values[x],values[(height-1)*width+x]);
    for (let y=0;y<height;y+=4) rim.push(values[y*width],values[y*width+width-1]);
    return rim.sort((a,b)=>a-b)[rim.length>>1];
  }

  function bridgeInk(values,width,height) {
    const result=values.slice();
    for (let y=2;y<height-2;y++) {
      for (let x=2;x<width-2;x++) {
        const i=y*width+x;
        result[i]=Math.max(values[i],
          Math.min(values[i-2],values[i+2]),Math.min(values[i-2*width],values[i+2*width]),
          Math.min(values[i-2*width-2],values[i+2*width+2]),Math.min(values[i-2*width+2],values[i+2*width-2]));
      }
    }
    return result;
  }

  const cross = (a,b,c) => (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  function boundingQuad(queue, length, width, height) {
    const left = new Int32Array(height).fill(width), right = new Int32Array(height).fill(-1);
    for (let i = 0; i < length; i++) {
      const at = queue[i], x = at % width, y = Math.floor(at/width);
      left[y] = Math.min(left[y],x);
      right[y] = Math.max(right[y],x);
    }
    const rim = [];
    for (let y = 0; y < height; y++) if (right[y] >= 0) {
      rim.push([left[y],y]);
      if (right[y] !== left[y]) rim.push([right[y],y]);
    }
    rim.sort((a,b) => a[0]-b[0] || a[1]-b[1]);
    function hullHalf(points) {
      const half = [];
      for (const point of points) {
        while (half.length > 1 && cross(half.at(-2),half.at(-1),point) <= 0) half.pop();
        half.push(point);
      }
      half.pop();
      return half;
    }
    const hull = hullHalf(rim).concat(hullHalf(rim.reverse()));
    // Remove the least significant turn until the four dominant corners remain.
    while (hull.length > 4) {
      let smallest = Infinity, weakest = 0;
      for (let i = 0; i < hull.length; i++) {
        const area = cross(hull[(i+hull.length-1)%hull.length],hull[i],hull[(i+1)%hull.length]);
        if (area < smallest) { smallest = area; weakest = i; }
      }
      hull.splice(weakest,1);
    }
    if (hull.length !== 4) return null;
    const start = hull.reduce((best,p,i) => p[0]+p[1] < hull[best][0]+hull[best][1] ? i : best,0);
    const normalize = (value,size) => value === 0 ? 0 : value === size-1 ? 1 : (value+.5)/size;
    return hull.slice(start).concat(hull.slice(0,start)).map(([x,y]) => [normalize(x,width),normalize(y,height)]);
  }

  function projectedPoint(matrix,u,v) {
    const [a,b,c,d,e,f,g,k] = matrix, z = 1 + g*u + k*v;
    return [(a*u+b*v+c)/z,(d*u+e*v+f)/z];
  }

  const edgeUV = [[0,0,1,0],[1,0,0,1],[1,1,-1,0],[0,1,0,-1]];
  function edgeMidpoints(points) {
    const matrix = projection(points);
    return edgeUV.map(([x,y,dx,dy]) => projectedPoint(matrix,x+dx*.5,y+dy*.5));
  }

  function traceEdges(frame, points, polarity = 1) {
    const {width,height,neutral,light} = frame;
    const matrix = projection(points), midpoints = edgeMidpoints(points), strengths = [];
    for (let side = 0; side < 4; side++) {
      const next = points[(side+1)%4], point = points[side];
      const dx = (next[0]-point[0])*width, dy = (next[1]-point[1])*height;
      const length = Math.hypot(dx,dy), nx = -dy/length, ny = dx/length;
      const [x,y,du,dv] = edgeUV[side], samples = [];
      for (let j = 2; j <= 18; j++) {
        const t = j/20, pos = projectedPoint(matrix,x+du*t,y+dv*t);
        samples.push([pos[0]*width-.5,pos[1]*height-.5,4*t*(1-t)]);
      }
      const depth = Math.abs(cross(point, next, points[(side+2)%4]))*width*height/length;
      const range = Math.floor(Math.min(length*.14,depth*.14,Math.min(width,height)*.12));
      let best = 0, bend = 0;
      for (let shift = -range; shift <= range; shift++) {
        const response = [];
        for (const [px,py,weight] of samples) {
          const sx = px + nx*weight*shift, sy = py + ny*weight*shift;
          const xOut = Math.round(sx-2.5*nx), yOut = Math.round(sy-2.5*ny);
          const xIn = Math.round(sx+2.5*nx), yIn = Math.round(sy+2.5*ny);
          if (Math.min(xOut,xIn) < 0 || Math.max(xOut,xIn) >= width || Math.min(yOut,yIn) < 0 || Math.max(yOut,yIn) >= height) continue;
          const outer = yOut*width+xOut, inner = yIn*width+xIn;
          let delta=Math.max(polarity*(neutral[inner]-neutral[outer]),.85*polarity*(light[inner]-light[outer]));
          if (delta>0 && sx>=6 && sy>=6 && sx<width-6 && sy<height-6) {
            const outside=Math.round(sy-5.5*ny)*width+Math.round(sx-5.5*nx);
            const inside=Math.round(sy+5.5*ny)*width+Math.round(sx+5.5*nx);
            const far=Math.max(polarity*(neutral[inside]-neutral[outside]),.85*polarity*(light[inside]-light[outside]));
            delta=Math.min(delta,Math.max(0,far)*1.5);
          }
          response.push(delta);
        }
        if (response.length < samples.length*.65) continue;
        response.sort((a,b) => a-b);
        const score = .48*response[Math.floor(response.length*.25)] + .52*response[Math.floor(response.length*.55)] - .33*Math.abs(shift);
        if (score > best) { best = score; bend = shift; }
      }
      strengths.push(Math.max(0,best));
      if (best < (polarity===1 ? 12 : 35) || Math.abs(bend) < 2.5) continue;
      // Shift slightly toward the paper at the fitted edge to avoid a colored fringe.
      midpoints[side][0] = clamp(midpoints[side][0]+(bend+1)*nx/width,0,1);
      midpoints[side][1] = clamp(midpoints[side][1]+(bend+1)*ny/height,0,1);
    }
    return {midpoints,strengths};
  }

  function trace(source,points) {
    const saved=transferred.get(source);
    if (saved?.points===points && saved.mids) return saved.mids;
    const frame = preview(source);
    if (frame.mids && frame.detected===points) return frame.mids;
    return traceEdges(frame,points,frame.polarity).midpoints;
  }

  // Thin receipts can be split into multiple blobs by print and shadows.
  // Look for four continuous paper transitions independently of the fill.
  function receiptOutline({width:w,height:h,light,neutral}) {
    if (h<150 || w<85) return null;
    const first = candidates(false), last = candidates(true);
    let best = null, bestScore = 0;

    function candidates(horizontal) {
      const length=horizontal?w:h, breadth=horizontal?h:w;
      const edges=[];
      const pixel=(x,y)=>horizontal?x*w+y:y*w+x;
      for (let along=3; along<length-3; along+=2) {
        for (let across=4; across<breadth-4; across++) {
          const response = channel => {
            const a=channel[pixel(across-2,along)]+channel[pixel(across-3,along)];
            const b=channel[pixel(across+2,along)]+channel[pixel(across+3,along)];
            return (b-a)*.5;
          };
          const gray=response(light), chrome=response(neutral);
          const delta=Math.abs(gray)>Math.abs(chrome) ? gray : chrome;
          if (Math.abs(delta)>=10) edges.push(along-length/2,across,Math.max(-42,Math.min(delta,42)));
        }
      }
      const margin=Math.ceil(length*.45), bins=breadth+2*margin+5;
      const ranked=[[],[]];
      for (let step=-18;step<=18;step++) {
        const slope=step*.041;
        const positive=new Float32Array(bins), negative=new Float32Array(bins);
        for (let j=0;j<edges.length;j+=3) {
          const at=Math.round(edges[j+1]-edges[j]*slope)+margin, delta=edges[j+2];
          (delta>0?positive:negative)[at]+=Math.abs(delta);
        }
        [positive,negative].forEach((votes,sign)=>{
          for (let i=1;i<bins-2;i++) {
            const score=(votes[i-1]+votes[i]+votes[i+1])/length;
            if (score>1.2 && votes[i]>=votes[i-1] && votes[i]>=votes[i+1]) {
              ranked[sign].push({slope,center:i-margin,score,origin:length/2});
            }
          }
        });
      }
      return ranked.map(lines=>{
        const unique=[];
        for (const line of lines.sort((a,b)=>b.score-a.score)) {
          if (unique.some(other=>Math.abs(other.center-line.center)<5 &&
            Math.abs(other.slope-line.slope)*length<11)) continue;
          unique.push(line);
          if (unique.length===12) break;
        }
        return unique;
      });
    }

    function intersection(vertical,horizontal) {
      const a=vertical.center-vertical.origin*vertical.slope;
      const b=horizontal.center-horizontal.origin*horizontal.slope;
      const x=(a+vertical.slope*b)/(1-vertical.slope*horizontal.slope);
      return [x,b+horizontal.slope*x];
    }
    function strength(a,b,polarity) {
      const dx=b[0]-a[0], dy=b[1]-a[1], length=Math.hypot(dx,dy);
      const nx=-dy/length, ny=dx/length;
      let good=0, total=0;
      const at=(x,y)=>Math.round(y)*w+Math.round(x);
      for (let i=1;i<=19;i++) {
        const x=a[0]+dx*i/20, y=a[1]+dy*i/20;
        if (x<5 || y<5 || x>w-6 || y>h-6) continue;
        const inner=at(x+4*nx,y+4*ny), outer=at(x-4*nx,y-4*ny);
        const delta=Math.max(polarity*(light[inner]-light[outer]),polarity*(neutral[inner]-neutral[outer]));
        if (delta>=8) { good++; total+=Math.min(delta,55); }
      }
      return good>=13 ? total/19 : 0;
    }
    for (const sign of [0,1]) {
      const polarity=sign===0?1:-1;
      for (const left of first[sign]) for (const right of first[1-sign]) {
        if (right.center-left.center<w*.08 || Math.abs(right.slope-left.slope)>.37) continue;
        for (const top of last[sign]) for (const bottom of last[1-sign]) {
          if (bottom.center-top.center<h*.30 || Math.abs(bottom.slope-top.slope)>.82) continue;
          const corners=[intersection(left,top),intersection(right,top),intersection(right,bottom),intersection(left,bottom)];
          if (corners.some(([x,y])=>x<1 || x>w-2 || y<1 || y>h-2)) continue;
          const distance=(i,j)=>Math.hypot(corners[i][0]-corners[j][0],corners[i][1]-corners[j][1]);
          const wide=(distance(0,1)+distance(3,2))*.5, tall=(distance(0,3)+distance(1,2))*.5;
          if (wide/tall>.63 || wide/tall<.16 || tall<h*.44 || wide* tall < w*h*.085) continue;
          const quad=corners.map(([x,y])=>[(x+.5)/w,(y+.5)/h]);
          if (!valid(quad,.075)) continue;
          const scores=corners.map((point,i)=>strength(point,corners[(i+1)%4],polarity));
          if (scores.some(value=>value<7)) continue;
          const score=(Math.min(...scores)*2+scores.reduce((a,b)=>a+b,0))*Math.sqrt(wide*tall/(w*h));
          if (score>bestScore) { bestScore=score; best={quad,polarity}; }
        }
      }
    }
    return best;
  }

  // A deep shadow can eat a corner of the connected component. Fit the four
  // boundaries to light transitions and extrapolate through the missing parts.
  function fitPerimeter(frame, points, polarity) {
    const {width:w,height:h,neutral,light}=frame;
    const lines=points.map(([x,y],side)=>{
      const [a,b]=points[(side+1)%4], dx=(a-x)*w, dy=(b-y)*h;
      const length=Math.hypot(dx,dy), nx=-dy/length, ny=dx/length;
      const start=[x*w-.5,y*h-.5], end=[a*w-.5,b*h-.5];
      const line=[start,end];
      if (length<35 || ((x===a && (x===0 || x===1)) || (y===b && (y===0 || y===1)))) return line;
      const range=Math.ceil(Math.min(length*.13,Math.min(w,h)*.105));
      const samples=[];
      for (let i=1;i<32;i++) {
        const t=i/32, px=start[0]+t*dx, py=start[1]+t*dy;
        let best=12, offset=0;
        for (let k=-range;k<=range;k++) {
          const sx=px+nx*k, sy=py+ny*k;
          if (sx<3 || sy<3 || sx>w-4 || sy>h-4) continue;
          const inside=Math.round(sy+ny*2)*w+Math.round(sx+nx*2);
          const outside=Math.round(sy-ny*2)*w+Math.round(sx-nx*2);
          const delta=polarity*(neutral[inside]-neutral[outside]);
          const bright=polarity*(light[inside]-light[outside]);
          // Paper transitions persist for more than the width of an ink stroke.
          const score=Math.max(delta,bright*.82)-Math.abs(k)*1.4;
          if (score>best) { best=score; offset=k; }
        }
        if (best>12) samples.push([t,offset]);
      }
      if (samples.length<17) return line;
      let best=0, intercept=0, slope=0;
      for (let i=0;i<samples.length;i++) {
        const [t,s]=samples[i];
        for (let j=i+1;j<samples.length;j++) {
          const [u,o]=samples[j];
          if (u-t<.36) continue;
          const m=(o-s)/(u-t), c=s-t*m;
          let score=0;
          for (const [v,d] of samples) score+=Math.max(0,1-Math.abs(d-c-v*m)*.24);
          if (score>best) { best=score; intercept=c; slope=m; }
        }
      }
      if (best<13 || Math.abs(slope)>length*.18) return line;
      return line.map(([px,py],i)=>{
        const amount=clamp(intercept+i*slope,-range,range);
        return [px+amount*nx,py+amount*ny];
      });
    });
    const refined=lines.map(([a,b],side)=>{
      const [c,d]=lines[(side+3)%4];
      const t=cross(c,d,a)/(cross(c,d,a)-cross(c,d,b));
      return [clamp((a[0]+t*(b[0]-a[0])+.5)/w,0,1),clamp((a[1]+t*(b[1]-a[1])+.5)/h,0,1)];
    });
    return refined.every(pair=>pair.every(Number.isFinite)) && valid(refined) ? refined : points;
  }

  // Find an oblique notebook gutter from repeated rules ending on both sides
  // of a blank strip. Only isolate a leaf if the facing page runs off frame.
  function notebookLeaf(source, points) {
    const leftEdge=Math.max(points[0][0],points[3][0])<.025;
    const rightEdge=Math.min(points[1][0],points[2][0])>.975;
    if (!leftEdge && !rightEdge) return null;
    const scale = Math.min(1,480/Math.max(source.width,source.height));
    const thumb = canvas(Math.max(1,Math.round(source.width*scale)),Math.max(1,Math.round(source.height*scale)));
    pixels(thumb).drawImage(source,0,0,thumb.width,thumb.height);
    const {width:w,height:h,light} = preview(straighten(thumb,points));
    if (w<150 || h<180) return null;
    const stride=w+1, prefix=new Uint16Array(stride*h);
    for (let y=2; y<h-2; y++) {
      for (let x=0; x<w; x++) {
        const at=y*w+x;
        const ink=Math.min(light[at-2*w],light[at+2*w])-light[at]>10;
        prefix[y*stride+x+1]=prefix[y*stride+x]+ink;
      }
    }
    const gap=Math.max(2,Math.round(w*.012)), band=Math.round(w*.062);
    let best=null, bestScore=0;
    for (const side of [-1,1]) {
      if ((side===1 && !rightEdge) || (side===-1 && !leftEdge)) continue;
      for (let offset=.16; offset<=.33; offset+=.008) {
        const middle=side<0 ? offset : 1-offset;
        for (let tilt=-.18; tilt<=.18; tilt+=.014) {
          let left=0, right=0, blankInk=0, sections=0;
          for (let section=0; section<4; section++) {
            let leftRules=0, rightRules=0;
            const start=Math.floor(h*(.18+section*.17)), end=Math.floor(h*(.35+section*.17));
            for (let y=start; y<end; y++) {
              const x=Math.round(w*(middle+tilt*(y/h-.5)));
              if (x<gap+band || x+gap+band>w) continue;
              const at=y*stride+x;
              const darkLeft=prefix[at-gap]-prefix[at-gap-band];
              const darkRight=prefix[at+gap+band]-prefix[at+gap];
              leftRules+=darkLeft>=band*.49;
              rightRules+=darkRight>=band*.49;
              blankInk+=prefix[at+gap]-prefix[at-gap];
            }
            left+=leftRules;
            right+=rightRules;
            sections+=leftRules>=2 && rightRules>=2;
          }
          const blankRatio=blankInk/(h*.68*2*gap);
          const score=Math.min(left,right)-blankRatio*h*1.3;
          if (sections<3 || Math.min(left,right)<10 || blankRatio>.012 || score<=bestScore) continue;
          bestScore=score;
          best={side,middle,tilt};
        }
      }
    }
    if (!best) return null;
    const {side,middle,tilt}=best, inset=-side*.005;
    const top=middle-tilt*.5+inset, bottom=middle+tilt*.5+inset;
    const matrix=projection(points);
    // Leave the dark binding and the notebook cover outside the selected leaf.
    const leaf=side>0 ? [[0,0],[top,.014],[bottom,.994],[0,.994]] : [[top,.014],[1,0],[1,.994],[bottom,.994]];
    return leaf.map(([x,y])=>projectedPoint(matrix,x,y));
  }

  function detect(source) {
    if (transferred.has(source)) return transferred.get(source).points;
    const frame = preview(source), {width,height} = frame;
    if ('detected' in frame) return frame.detected;
    let winner = null, best = 0, edgeCount = 0;
    const candidates = new Set();
    for (const channel of ['neutral','light','paper','inverted']) {
      if (winner && (channel==='inverted' || (channel==='paper' && edgeCount===4))) break;
      if (channel==='paper' && borderTone(frame.neutral,width,height)<145) continue;
      const polarity = channel === 'inverted' ? -1 : 1;
      const values = channel==='paper' ? bridgeInk(frame.neutral.map((ink,i)=>
        Math.max(0,ink-.65*(frame.light[i]-ink))),width,height)
        : polarity === 1 ? frame[channel] : Uint8Array.from(frame.light, light => 255-light);
      const split = splitThreshold(values);
      const border=borderTone(values,width,height);
      const thresholds=new Set(channel==='paper' ? [] : [split,Math.max(4,split-30),Math.min(245,split+18)]);
      if (channel==='paper' || border>split || polarity<0) thresholds.add(Math.min(249,border+5));
      if (channel==='paper') thresholds.add(border+1);
      for (const threshold of thresholds) {
        const seen = new Uint8Array(values.length), queue = new Int32Array(values.length);
        for (let start = 0; start < values.length; start++) {
          if (seen[start] || values[start] <= threshold) continue;
          let head = 0, tail = 1;
          queue[0] = start; seen[start] = 1;
          const visit = index => {
            if (seen[index] || values[index] <= threshold) return;
            seen[index] = 1;
            queue[tail++] = index;
          };
          while (head < tail) {
            const at = queue[head++], x = at % width;
            if (x) visit(at-1);
            if (x+1 < width) visit(at+1);
            if (at >= width) visit(at-width);
            if (at+width < values.length) visit(at+width);
          }
          if (tail < values.length*.065) continue;
          const points = boundingQuad(queue,tail,width,height);
          if (!points || !valid(points,.08)) continue;
          const key = polarity + ':' + points.flat().map(n => Math.round(n*180)).join(',');
          if (candidates.has(key)) continue;
          const area = (cross(points[0],points[1],points[2])+cross(points[0],points[2],points[3]))*.5;
          if (tail/(values.length*area) < .44) continue;
          // A darker sheet against a bright desk needs strong evidence across its outline.
          if (polarity < 0 && (area < .18 || frame.light[queue[tail>>1]] < 105)) continue;
          candidates.add(key);
          const {strengths} = traceEdges(frame,points,polarity);
          const edges = strengths.filter(n => n > (polarity<0 && area>.36 ? 4 : 9));
          if (edges.length < (polarity < 0 ? 4 : 2)) {
            // On a near-white desk even a few levels of contrast can delineate
            // a solid sheet if the component fills the entire proposed area.
            if (polarity!==-1 || area<.4 || tail<.955*area*values.length || Math.min(...strengths)<1.5) continue;
          }
          const support = strengths.reduce((total,value) => total+Math.min(120,value),0)/4;
          const score = (support+14) * Math.sqrt(area);
          if (score > best) { best = score; winner = points; frame.polarity = polarity; edgeCount=edges.length; }
        }
      }
    }
    if (winner && edgeCount<4 && frame.polarity>0) winner=fitPerimeter(frame,recoverClippedCorner(frame,winner),frame.polarity);
    else if (winner && edgeCount===4 && narrow(source,winner)) {
      // A missing tip on a long receipt can bias a short end by several
      // degrees. Refit only mismatched ends, keeping genuine bowed edges.
      const angle=(a,b)=>Math.atan2((winner[b][1]-winner[a][1])*height,(winner[b][0]-winner[a][0])*width);
      if (Math.abs(angle(0,1)-angle(3,2))>.055) {
        const before=traceEdges(frame,winner,frame.polarity).strengths;
        const fitted=fitPerimeter(frame,winner,frame.polarity);
        const after=traceEdges(frame,fitted,frame.polarity).strengths;
        if (after.every((strength,i)=>strength>=before[i]*.92) &&
            after[0]+after[2]>before[0]+before[2]) winner=fitted;
      }
    }
    const area=winner ? (cross(winner[0],winner[1],winner[2])+cross(winner[0],winner[2],winner[3]))*.5 : 0;
    // Check for the whole page first. A crease or ruled column inside a larger
    // sheet can otherwise look like the long edge of a narrow receipt.
    frame.leaf=notebookLeaf(source,winner ?? box());
    if (frame.leaf) winner=frame.leaf;
    else if (edgeCount<4 && area<.54) {
      const receipt=receiptOutline(frame);
      if (receipt) {
        const q=receipt.quad;
        const receiptArea=(cross(q[0],q[1],q[2])+cross(q[0],q[2],q[3]))*.5;
        if (receiptArea>=area*.87 && (!winner || narrow(source,winner) || receiptArea>area*1.22)) {
          frame.polarity=receipt.polarity;
          winner=fitPerimeter(frame,q,frame.polarity);
          edgeCount=4;
        }
      }
    }
    if (winner) {
      const {midpoints,strengths}=traceEdges(frame,winner,frame.polarity);
      if (frame.leaf) {
        const straight=edgeMidpoints(winner);
        const gutter=winner[1][0]>.975 ? 3 : 1;
        midpoints[gutter]=straight[gutter];
      } else if (narrow(source,winner) && edgeCount===4 && strengths.every(n=>n>9) &&
        !inkBeyondSides(frame,winner)) frame.receipt=winner;
      frame.mids=midpoints;
    }
    frame.detected=winner;
    return winner;
  }

  // Print continuing just across a proposed receipt boundary is a common
  // symptom of locking onto a fold. Ask for review instead of accepting it.
  function inkBeyondSides({width:w,height:h,light,neutral},points) {
    const matrix=projection(points);
    for (const side of [0,1]) {
      let printed=0, paper=0;
      for (let j=1;j<100;j++) {
        let strokes=0;
        for (let k=1;k<=12;k++) {
          const [x,y]=projectedPoint(matrix,side+(side?1:-1)*(.025+k*.018),j/100);
          if (x<.01 || y<.02 || x>.99 || y>.98) continue;
          const at=Math.floor(y*h)*w+Math.floor(x*w);
          paper+=neutral[at]>143;
          if (Math.min(light[at-2*w],light[at+2*w])-light[at]>14) strokes++;
        }
        if (strokes>=2) printed++;
      }
      if (printed>6 && paper>540) return true;
    }
    return false;
  }

  function recoverClippedCorner(frame, points) {
    const {width,height,light} = frame;
    const area = (a,b,c,d) => (cross(a,b,c)+cross(a,c,d))*.5;
    const currentArea = area(...points);
    let result = points, strongest = 0;
    for (let i=0; i<4; i++) {
      const adjacent = points[(i+1)%4], opposite = points[(i+2)%4], other = points[(i+3)%4];
      const corner = adjacent.map((coordinate,axis)=>clamp(coordinate+other[axis]-opposite[axis],0,1));
      const candidate = points.slice();
      candidate[i] = corner;
      const addedArea = area(...candidate)-currentArea;
      if (addedArea<.055 || addedArea>.19 || !valid(candidate)) continue;
      let rows = 0, bright = 0, total = 0;
      for (let y=2; y<height-2; y++) {
        let strokes = 0;
        for (let x=2; x<width-2; x++) {
          const pixel = [x/width,y/height];
          if (candidate.some((p,j)=>cross(p,candidate[(j+1)%4],pixel)<.006)) continue;
          if (points.every((p,j)=>cross(p,points[(j+1)%4],pixel)>=-.009)) continue;
          const at = y*width+x, level = light[at];
          total++;
          bright += level>=112;
          if ((light[at-2*width]+light[at+2*width])/2-level>18 && level<190) strokes++;
        }
        if (strokes>=width*.025) rows++;
      }
      if (rows>=7 && bright>total*.68 && rows>strongest) {
        result = candidate;
        strongest = rows;
      }
    }
    return result;
  }


  function projection(points) {
    const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = points;
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det;
    return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
  }

  // Follow long horizontal rules on a small perspective-corrected copy. Fitting
  // displacements across several rows keeps handwriting and isolated marks
  // from pulling the page around. The final image is sampled only once.
  function ruledWarp(source, points, mids, width, height) {
    const scale=Math.min(1,760/Math.max(source.width,source.height));
    if (width*scale<110 || height*scale<130) return null;
    const small=canvas(Math.round(source.width*scale),Math.round(source.height*scale));
    const ctx=pixels(small);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(source,0,0,small.width,small.height);
    const flat=straighten(small,points,mids), w=flat.width, h=flat.height;
    const data=pixels(flat).getImageData(0,0,w,h).data;
    const count=2*Math.max(4,Math.floor(w/35))+1, step=w/count, center=count>>1;
    const bands=[];
    for (let i=0;i<count;i++) {
      const contrast=new Float32Array(h), signal=new Float32Array(h);
      const left=Math.round(i*step), right=Math.round((i+1)*step);
      for (let y=3;y<h-3;y++) {
        let strength=0;
        for (let x=left;x<right;x++) {
          const at=(y*w+x)*4+1;
          const local=Math.min(data[at-12*w],data[at+12*w])-data[at];
          strength+=clamp(local-4,0,65);
        }
        contrast[y]=strength/(right-left);
      }
      for (let y=4;y<h-4;y++) signal[y]=contrast[y]+.48*(contrast[y-1]+contrast[y+1]);
      bands.push(signal);
    }
    const lines=[];
    for (let y=5;y<h-5;y++) {
      const ridge=bands[center];
      if (ridge[y]<11 || ridge[y]<ridge[y-1] || ridge[y]<=ridge[y+1]) continue;
      const values=new Float32Array(count);
      let length=0;
      for (const dir of [-1,1]) {
        let row=y, slope=0, misses=0;
        for (let i=center;i>=0 && i<count;i+=dir) {
          const signal=bands[i], expected=row+slope;
          const radius=i===center ? 0 : Math.ceil(step*.23);
          let peak=0, at=0;
          for (let j=Math.max(4,Math.round(expected)-radius);j<=Math.min(h-5,Math.round(expected)+radius);j++) {
            const score=signal[j]-Math.abs(j-expected)*2.2;
            if (score>peak) { peak=score; at=j; }
          }
          if (peak<8) {
            if (++misses>1) break;
            row=expected;
            continue;
          }
          const next=at+(signal[at+1]-signal[at-1])/(2*signal[at]-signal[at-1]-signal[at+1]+.001)*.5;
          if (Math.abs(next-at)>.8 || Math.abs(next-y)>w*.115) break;
          if (i!==center) slope=.48*slope+.52*(next-row);
          if (!values[i]) length++;
          values[i]=row=next;
          misses=0;
        }
      }
      if (length<count*.69) continue;
      const median=values.filter(Boolean).sort()[length>>1];
      if (lines.length && median-lines.at(-1).median<6) continue;
      lines.push({values,median});
    }
    if (lines.length<4 || lines.at(-1).median-lines[0].median<h*.32) return null;
    const fits=Array.from({length:5},()=>new Float32Array(count).fill(NaN));
    let validBands=0;
    for (let i=0;i<count;i++) {
      let intercept=0, slope=0, good=false;
      for (const limit of [Infinity,Math.max(2,w*.007)]) {
        let n=0, x=0, y=0, xx=0, xy=0;
        for (const line of lines) {
          if (!line.values[i]) continue;
          const t=line.median/h, diff=line.values[i]-line.median;
          if (Math.abs(diff-intercept-slope*t)>limit) continue;
          n++; x+=t; y+=diff; xx+=t*t; xy+=t*diff;
        }
        if (n<Math.max(3,lines.length*.55) || n*xx-x*x<.01*n*n) { good=false; break; }
        slope=(n*xy-x*y)/(n*xx-x*x);
        intercept=(y-slope*x)/n;
        good=true;
      }
      if (!good) continue;
      validBands++;
      // A crease can flatten out halfway down the sheet. Retain a smoothed
      // local residual at five heights when nearby lines agree.
      fits.forEach((fit,index)=>{
        const v=index/(fits.length-1), nearby=[];
        for (const {values,median} of lines) {
          const row=median/h;
          if (!values[i] || Math.abs(row-v)>.23) continue;
          const residual=values[i]-median-intercept-slope*row;
          if (Math.abs(residual)<w*.026) nearby.push(residual);
        }
        nearby.sort((a,b)=>a-b);
        fit[i]=intercept+slope*v+(nearby.length>=2 ? nearby[nearby.length>>1] : 0);
      });
    }
    if (validBands<count*.7) return null;
    const maps=[];
    for (const fit of fits) {
      const smoothed=new Float32Array(count);
      for (let i=0;i<count;i++) {
        let l=i,r=i;
        while (l>0 && isNaN(fit[l])) l--;
        while (r<count-1 && isNaN(fit[r])) r++;
        const c=Number.isNaN(fit[l]) ? fit[r] : Number.isNaN(fit[r]) ? fit[l]
          : l===r ? fit[i] : fit[l]+(fit[r]-fit[l])*(i-l)/(r-l);
        const a=fit[i-1], b=fit[i+1];
        smoothed[i]=.76*c+.12*(isNaN(a)?c:a)+.12*(isNaN(b)?c:b);
        if (Math.abs(smoothed[i])>Math.min(w*.12,h*.06) || (i && Math.abs(smoothed[i]-smoothed[i-1])>step*.32)) return null;
      }
      const map=new Float32Array(width);
      for (let x=0;x<width;x++) {
        const pos=clamp((x+.5)/width*count-.5,0,count-1), i=Math.floor(pos);
        map[x]=(smoothed[i]*(1-pos+i)+smoothed[Math.min(count-1,i+1)]*(pos-i))/h;
      }
      maps.push(map);
    }
    return maps;
  }

  function straighten(source, points, midpoints, inset = 0, autoFlatten = false) {
    const distance = ([x,y],[a,b]) => Math.hypot((x-a)*source.width,(y-b)*source.height);
    let w = Math.max(distance(points[0],points[1]),distance(points[3],points[2]));
    let h = Math.max(distance(points[0],points[3]),distance(points[1],points[2]));
    const [a,b,c,d,e,f,g,k] = projection(points);
    // Perpendicular page axes in camera coordinates constrain the physical page ratio.
    // Only use the inferred focal length when the perspective provides a plausible value.
    const ax = (a-.5*g)*source.width, ay = (d-.5*g)*source.height;
    const bx = (b-.5*k)*source.width, by = (e-.5*k)*source.height;
    const extent = Math.max(source.width,source.height), focalSquared = -(ax*bx+ay*by)/(g*k);
    if (focalSquared > (.35*extent)**2 && focalSquared < (1.8*extent)**2 && Math.abs(g*k) > .001) {
      const aspect = Math.sqrt((ax*ax+ay*ay+focalSquared*g*g)/(bx*bx+by*by+focalSquared*k*k));
      if (aspect > w/h) w = Math.min(w*1.35,h*aspect);
      else h = Math.min(h*1.35,w/aspect);
    }
    const scale = Math.min(1,4608/Math.max(w,h),Math.sqrt(14e6/(w*h)));
    const width = Math.max(1,Math.round(w*scale)), height = Math.max(1,Math.round(h*scale));
    const neutral = edgeMidpoints(points);
    const bends = neutral.map(([x,y],i) => [(midpoints?.[i]?.[0] ?? x)-x,(midpoints?.[i]?.[1] ?? y)-y]);
    const curved = bends.some(([x,y]) => Math.abs(x)+Math.abs(y) > 1e-6);
    const full = !curved && points.every(([x,y],i) => x === [0,1,1,0][i] && y === [0,0,1,1][i]);
    if (full && width === source.width && height === source.height) return source;
    const output = canvas(width,height), ctx = pixels(output);
    if (full) {
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source,0,0,output.width,output.height);
      return output;
    }
    const warp=autoFlatten && ruledWarp(source,points,midpoints,width,height);
    const image = ctx.createImageData(output.width,output.height);
    const input = pixels(source).getImageData(0,0,source.width,source.height).data;
    for (let y = 0, at = 0; y < output.height; y++) {
      const row = inset+(y+.5)/output.height*(1-2*inset);
      const fade = Math.min(1,row*16,(1-row)*16);
      const segment=warp ? row*(warp.length-1) : 0, index=Math.floor(segment), mix=segment-index;
      const above=warp && warp[index], below=warp && warp[index+1];
      for (let x = 0; x < output.width; x++,at += 4) {
        const v = warp ? row+fade*((1-mix)*above[x]+mix*below[x]) : row;
        const u = inset+(x+.5)/output.width*(1-2*inset), z = 1+g*u+k*v;
        let px = (a*u+b*v+c)/z, py = (d*u+e*v+f)/z;
        if (curved) {
          const bendV = 4*v*(1-v);
          const horizontalX = (1-v)*bends[0][0]+v*bends[2][0];
          const horizontalY = (1-v)*bends[0][1]+v*bends[2][1];
          const bendU = 4*u*(1-u);
          px += bendU*horizontalX + bendV*((1-u)*bends[3][0]+u*bends[1][0]);
          py += bendU*horizontalY + bendV*((1-u)*bends[3][1]+u*bends[1][1]);
        }
        const sx = clamp(px*source.width-.5,0,source.width-1);
        const sy = clamp(py*source.height-.5,0,source.height-1);
        const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx-ix, fy = sy-iy;
        const tl = (iy*source.width+ix)*4;
        const tr = ix+1 < source.width ? tl+4 : tl;
        const bl = iy+1 < source.height ? tl+source.width*4 : tl;
        const br = bl+tr-tl;
        for (let i = 0; i < 3; i++) image.data[at+i] = (input[tl+i]*(1-fx)+input[tr+i]*fx)*(1-fy)+(input[bl+i]*(1-fx)+input[br+i]*fx)*fy;
        image.data[at+3] = 255;
      }
    }
    ctx.putImageData(image,0,0);
    return output;
  }

  function deskewAngle(source) {
    const {width,height,light} = preview(source);
    const edges = [];
    for (let y=Math.ceil(height*.05); y<height*.95-1; y++) {
      for (let x=Math.ceil(width*.06); x<width*.94-1; x++) {
        const at=y*width+x, delta=Math.abs(light[at-width]-light[at+width]);
        if (delta>22 && delta>Math.abs(light[at-1]-light[at+1])*1.1) edges.push(x-width/2,y,Math.min(90,delta));
      }
    }
    if (edges.length<450) return 0;
    const margin=Math.ceil(width*.11);
    const histogram=new Float32Array(height+2*margin+3);
    function score(angle) {
      const slope=Math.tan(angle*Math.PI/180);
      histogram.fill(0);
      for (let i=0;i<edges.length;i+=3) {
        const pos=edges[i+1]-edges[i]*slope+margin, row=Math.floor(pos), fractional=pos-row, weight=edges[i+2];
        histogram[row]+=weight*(1-fractional);
        histogram[row+1]+=weight*fractional;
      }
      return histogram.reduce((sum,value,i)=>sum+(value+(histogram[i+1]??0))**2,0);
    }
    const zero=score(0);
    let best=zero, angle=0;
    for (let guess=-10; guess<=10; guess+=.25) {
      const result=score(guess);
      if (result>best) { best=result; angle=guess; }
    }
    const coarse=angle;
    for (let offset=-4; offset<=4; offset++) {
      const guess=coarse+offset*.05, result=score(guess);
      if (result>best) { best=result; angle=guess; }
    }
    return Math.abs(angle)<.15 || best<zero*(1.025+Math.abs(angle)*.003) ? 0 : -angle;
  }

  function deskew(source, fineAngle = 0, auto = true) {
    const angle=(auto ? deskewAngle(source) : 0)+fineAngle;
    if (Math.abs(angle)<.05) return source;
    const radians=angle*Math.PI/180, sin=Math.abs(Math.sin(radians)), cos=Math.cos(radians);
    const w=source.width, h=source.height;
    // Expand the working surface to keep the original character detail on
    // long, narrow receipts. Respect the same memory limit as straighten().
    const boxWidth=w*cos+h*sin, boxHeight=h*cos+w*sin;
    const fit=Math.min(1,4608/Math.max(boxWidth,boxHeight),Math.sqrt(14e6/(boxWidth*boxHeight)));
    const output=canvas(Math.ceil(boxWidth*fit),Math.ceil(boxHeight*fit)), ctx=pixels(output);
    ctx.fillStyle='white';
    ctx.fillRect(0,0,output.width,output.height);
    ctx.imageSmoothingQuality='high';
    ctx.translate(output.width/2,output.height/2);
    ctx.rotate(radians);
    ctx.scale(fit,fit);
    ctx.drawImage(source,-w/2,-h/2);
    return output;
  }

  function finish(source, filter, rotation, strength = 'normal') {
    const page = filter === 'color' ? source : Clarity.enhance(source,filter,strength);
    if (rotation % 360 === 0) return page;
    const sideways = rotation % 180 !== 0;
    const output = canvas(sideways ? page.height : page.width, sideways ? page.width : page.height);
    const ctx = pixels(output);
    ctx.translate(output.width/2,output.height/2);
    ctx.rotate(rotation*Math.PI/180);
    ctx.drawImage(page,-page.width/2,-page.height/2);
    return output;
  }

  function isReceipt(source,points) {
    const saved=transferred.get(source);
    if (saved?.points===points) return Boolean(saved.receipt);
    return Boolean(points && previews.get(source)?.receipt===points);
  }
  function narrow(source,points) {
    const length = (i,j)=>Math.hypot(
      (points[i][0]-points[j][0])*source.width,(points[i][1]-points[j][1])*source.height);
    return (length(0,1)+length(2,3))/(length(0,3)+length(1,2)) < .66;
  }
  function needsCropReview(source,points) {
    const saved=transferred.get(source);
    if (saved?.points===points) return Boolean(saved.review);
    const frame=previews.get(source);
    if (!frame || frame.leaf===points || frame.receipt===points) return false;
    return narrow(source,points);
  }
  function remember(source,{points,mids,receipt,review}) {
    if (!points) return;
    transferred.set(source,{points,mids,receipt,review});
  }
  return {box,canvas,pixels,clamp,valid,detect,trace,edgeMidpoints,straighten,deskew,finish,isReceipt,needsCropReview,remember};
})();
self.Scan=Scan;
