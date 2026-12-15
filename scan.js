const Scan = (() => {
  const box = (inset = 0) => [[inset, inset], [1 - inset, inset], [1 - inset, 1 - inset], [inset, 1 - inset]];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const canvas = (width, height) => Object.assign(document.createElement('canvas'), {width, height});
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
  const previews = new WeakMap();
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
      const range = Math.floor(Math.min(length*.23,Math.min(width,height)*.17));
      let best = 0, bend = 0;
      for (let shift = -range; shift <= range; shift++) {
        const response = [];
        for (const [px,py,weight] of samples) {
          const sx = px + nx*weight*shift, sy = py + ny*weight*shift;
          const xOut = Math.round(sx-2.5*nx), yOut = Math.round(sy-2.5*ny);
          const xIn = Math.round(sx+2.5*nx), yIn = Math.round(sy+2.5*ny);
          if (Math.min(xOut,xIn) < 0 || Math.max(xOut,xIn) >= width || Math.min(yOut,yIn) < 0 || Math.max(yOut,yIn) >= height) continue;
          const outer = yOut*width+xOut, inner = yIn*width+xIn;
          response.push(Math.max(polarity*(neutral[inner]-neutral[outer]),.85*polarity*(light[inner]-light[outer])));
        }
        if (response.length < samples.length*.65) continue;
        response.sort((a,b) => a-b);
        const score = .48*response[Math.floor(response.length*.25)] + .52*response[Math.floor(response.length*.55)] - .33*Math.abs(shift);
        if (score > best) { best = score; bend = shift; }
      }
      strengths.push(Math.max(0,best));
      if (best < 12 || Math.abs(bend) < 2.5) continue;
      // Shift slightly toward the paper at the fitted edge to avoid a colored fringe.
      midpoints[side][0] = clamp(midpoints[side][0]+(bend+1)*nx/width,0,1);
      midpoints[side][1] = clamp(midpoints[side][1]+(bend+1)*ny/height,0,1);
    }
    return {midpoints,strengths};
  }

  function trace(source,points) {
    const frame = preview(source);
    if (frame.leaf === points || frame.receipt === points) return edgeMidpoints(points);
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
          if (Math.abs(delta)>=8) edges.push([along-length/2,across,delta]);
        }
      }
      const margin=Math.ceil(length*.45), bins=breadth+2*margin+5;
      const ranked=[[],[]];
      for (let step=-18;step<=18;step++) {
        const slope=step*.041;
        const positive=new Float32Array(bins), negative=new Float32Array(bins);
        for (const [position,across,delta] of edges) {
          const at=Math.round(across-position*slope)+margin;
          (delta>0?positive:negative)[at]+=Math.min(Math.abs(delta),42);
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
          if (unique.length===18) break;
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
          if (score>bestScore) { bestScore=score; best=quad; }
        }
      }
    }
    return best;
  }

  // Find an oblique notebook gutter from repeated rules ending on both sides
  // of a narrow blank strip. Only isolate a leaf when it clearly dominates.
  function notebookLeaf(source, points) {
    const scale = Math.min(1,480/Math.max(source.width,source.height));
    const thumb = canvas(Math.max(1,Math.round(source.width*scale)),Math.max(1,Math.round(source.height*scale)));
    pixels(thumb).drawImage(source,0,0,thumb.width,thumb.height);
    const {width:w,height:h,light} = preview(straighten(thumb,points));
    if (w<150 || h<180) return null;
    const stride=w+1, prefix=new Uint16Array(stride*h);
    for (let y=0; y<h; y++) {
      for (let x=0; x<w; x++) prefix[y*stride+x+1]=prefix[y*stride+x]+(light[y*w+x]<210);
    }
    const gap=Math.max(2,Math.round(w*.012)), band=Math.round(w*.062);
    let best=null, bestScore=0;
    for (const side of [-1,1]) {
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
              leftRules+=darkLeft>=band*.29;
              rightRules+=darkRight>=band*.29;
              blankInk+=prefix[at+gap]-prefix[at-gap];
            }
            left+=leftRules;
            right+=rightRules;
            sections+=leftRules>=2 && rightRules>=2;
          }
          const blankRatio=blankInk/(h*.68*2*gap);
          const score=Math.min(left,right)-blankRatio*h*1.3;
          if (sections<3 || Math.min(left,right)<11 || blankRatio>.021 || score<=bestScore) continue;
          bestScore=score;
          best={side,middle,tilt};
        }
      }
    }
    if (!best) return null;
    const {side,middle,tilt}=best, inset=-side*.005;
    const top=middle-tilt*.5+inset, bottom=middle+tilt*.5+inset;
    const matrix=projection(points);
    const leaf=side>0 ? [[0,0],[top,0],[bottom,1],[0,1]] : [[top,0],[1,0],[1,1],[bottom,1]];
    return leaf.map(([x,y])=>projectedPoint(matrix,x,y));
  }

  function detect(source) {
    const frame = preview(source), {width,height} = frame;
    frame.receipt = receiptOutline(frame);
    if (frame.receipt) return frame.receipt;
    let winner = null, best = 0;
    const candidates = new Set();
    for (const channel of ['neutral','light','inverted']) {
      if (channel === 'inverted' && winner) break;
      const polarity = channel === 'inverted' ? -1 : 1;
      const values = polarity === 1 ? frame[channel] : Uint8Array.from(frame.light, light => 255-light);
      const split = splitThreshold(values);
      for (const threshold of new Set([split,Math.max(4,split-30),Math.min(245,split+18)])) {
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
          candidates.add(key);
          const area = (cross(points[0],points[1],points[2])+cross(points[0],points[2],points[3]))*.5;
          if (tail/(values.length*area) < .44) continue;
          // A darker sheet against a bright desk needs strong evidence across its outline.
          if (polarity < 0 && (area < .18 || frame.light[queue[tail>>1]] < 105)) continue;
          const {strengths} = traceEdges(frame,points,polarity);
          const edges = strengths.filter(n => n > 9);
          if (edges.length < (polarity < 0 ? 4 : 2)) continue;
          const support = strengths.reduce((total,value) => total+Math.min(120,value),0)/4;
          const score = (support+14) * Math.sqrt(area);
          if (score > best) { best = score; winner = points; frame.polarity = polarity; }
        }
      }
    }
    if (winner) winner = recoverClippedCorner(frame,winner);
    let leaf = notebookLeaf(source,winner ?? box());
    if (winner) {
      // A shadow can break a notebook page into separate connected regions.
      // Check the whole frame when the segmented crop is unusually tight.
      const area = (cross(winner[0],winner[1],winner[2])+cross(winner[0],winner[2],winner[3]))*.5;
      if (area < .74) {
        const fullLeaf = notebookLeaf(source,box());
        if (fullLeaf && fullLeaf.some(([x,y]) =>
          winner.some((point,index)=>cross(point,winner[(index+1)%4],[x,y])<-.055))) leaf = fullLeaf;
      }
    }
    frame.leaf = leaf;
    return leaf ?? winner;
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

  function straighten(source, points, midpoints, inset = 0) {
    const distance = ([x,y],[a,b]) => Math.hypot((x-a)*source.width,(y-b)*source.height);
    let w = Math.max(distance(points[0],points[1]),distance(points[3],points[2]));
    let h = Math.max(distance(points[0],points[3]),distance(points[1],points[2]));
    const [a,b,c,d,e,f,g,k] = projection(points);
    // Perpendicular page axes in camera coordinates constrain the physical page ratio.
    // Only use the inferred focal length when the perspective provides a plausible value.
    const ax = (a-.5*g)*source.width, ay = (d-.5*g)*source.height;
    const bx = (b-.5*k)*source.width, by = (e-.5*k)*source.height;
    const extent = Math.max(source.width,source.height), focalSquared = -(ax*bx+ay*by)/(g*k);
    if (focalSquared > (.35*extent)**2 && focalSquared < (3*extent)**2 && Math.abs(g*k) > .001) {
      const aspect = Math.sqrt((ax*ax+ay*ay+focalSquared*g*g)/(bx*bx+by*by+focalSquared*k*k));
      if (aspect > w/h) w = Math.min(w*1.65,h*aspect);
      else h = Math.min(h*1.65,w/aspect);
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
    const image = ctx.createImageData(output.width,output.height);
    const input = pixels(source).getImageData(0,0,source.width,source.height).data;
    for (let y = 0, at = 0; y < output.height; y++) {
      const v = inset+(y+.5)/output.height*(1-2*inset);
      const bendV = 4*v*(1-v);
      const horizontalX = (1-v)*bends[0][0]+v*bends[2][0];
      const horizontalY = (1-v)*bends[0][1]+v*bends[2][1];
      for (let x = 0; x < output.width; x++,at += 4) {
        const u = inset+(x+.5)/output.width*(1-2*inset), z = 1+g*u+k*v;
        let px = (a*u+b*v+c)/z, py = (d*u+e*v+f)/z;
        if (curved) {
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

  function cleanupMap(source) {
    const scale = Math.min(1, 760/Math.max(source.width,source.height));
    const w = Math.max(1,Math.round(source.width*scale)), h = Math.max(1,Math.round(source.height*scale));
    const ctx = pixels(canvas(w,h));
    ctx.drawImage(source,0,0,w,h);
    const {data} = ctx.getImageData(0,0,w,h);
    let light = new Uint8Array(w*h);
    for (let i=0; i<light.length; i++) light[i] = luma(data[4*i],data[4*i+1],data[4*i+2]);
    const outside = new Uint8Array(light.length), queue = new Int32Array(light.length);
    let head = 0, tail = 0;
    function visit(i) {
      if (outside[i]) return;
      const x=i%w, y=Math.floor(i/w), edge=Math.min(x/w,(w-1-x)/w,y/h,(h-1-y)/h);
      if (edge > .15) return;
      const r=data[i*4], g=data[i*4+1], b=data[i*4+2];
      const chroma=Math.max(r,g,b)-Math.min(r,g,b);
      if (chroma < 44 && !(edge < .028 && light[i] < 110)) return;
      outside[i]=1;
      queue[tail++]=i;
    }
    for (let x=0; x<w; x++) { visit(x); visit((h-1)*w+x); }
    for (let y=0; y<h; y++) { visit(y*w); visit(y*w+w-1); }
    while (head<tail) {
      const i=queue[head++];
      if (i%w) visit(i-1);
      if (i%w<w-1) visit(i+1);
      if (i>=w) visit(i-w);
      if (i+w<light.length) visit(i+w);
    }
    const observed = light;
    // Closing estimates paper brightness through letters, table rules, and QR modules.
    const radius=Math.max(2,Math.round(Math.min(w,h)*.014));
    for (const choose of [Math.max,Math.min]) {
      for (const [stride, extent] of [[1,w],[w,h]]) {
        const next=new Uint8Array(light.length);
        for (let i=0; i<light.length; i++) {
          const axis=stride===1 ? i%w : Math.floor(i/w);
          let value=light[i];
          for (let d=Math.max(-axis,-radius); d<=Math.min(extent-1-axis,radius); d++) value=choose(value,light[i+d*stride]);
          next[i]=value;
        }
        light=next;
      }
    }
    return {w,h,outside,light,observed};
  }

  function shadowBoundary(model,x,y,value,local) {
    if (local-value < 22 || value < 25) return local;
    const {w,h,light,observed,outside} = model;
    let best = 22, estimate = local;
    for (let row=Math.max(0,y-2); row<=Math.min(h-1,y+2); row++) {
      for (let col=Math.max(0,x-2); col<=Math.min(w-1,x+2); col++) {
        const i=row*w+col;
        if (outside[i] || light[i]-observed[i]>11) continue;
        const score=Math.abs(observed[i]-value)+3*(Math.abs(col-x)+Math.abs(row-y));
        if (score<best) { best=score; estimate=light[i]; }
      }
    }
    return estimate;
  }

  function deskewAngle(source) {
    const {width,height,light} = preview(source);
    const edges = [];
    for (let y=Math.ceil(height*.05); y<height*.95-1; y++) {
      for (let x=Math.ceil(width*.06); x<width*.94-1; x++) {
        const at=y*width+x, delta=Math.abs(light[at-width]-light[at+width]);
        if (delta>28 && delta>Math.abs(light[at-1]-light[at+1])*1.1) edges.push([x-width/2,y,Math.min(90,delta)]);
      }
    }
    if (edges.length<150) return 0;
    function score(angle) {
      const slope=Math.tan(angle*Math.PI/180), margin=Math.ceil(width*.07);
      const histogram=new Float32Array(height+2*margin+3);
      for (const [x,y,weight] of edges) {
        const pos=y-x*slope+margin, row=Math.floor(pos), fractional=pos-row;
        histogram[row]+=weight*(1-fractional);
        histogram[row+1]+=weight*fractional;
      }
      return histogram.reduce((sum,value,i)=>sum+(value+(histogram[i+1]??0))**2,0);
    }
    const zero=score(0);
    let best=zero, angle=0;
    for (let guess=-6; guess<=6; guess+=.25) {
      const result=score(guess);
      if (result>best) { best=result; angle=guess; }
    }
    const coarse=angle;
    for (let offset=-4; offset<=4; offset++) {
      const guess=coarse+offset*.05, result=score(guess);
      if (result>best) { best=result; angle=guess; }
    }
    return Math.abs(angle)<.15 || best<zero*1.025 ? 0 : -angle;
  }

  function deskew(source, fineAngle = 0, auto = true) {
    const angle=(auto ? deskewAngle(source) : 0)+fineAngle;
    if (Math.abs(angle)<.05) return source;
    const radians=angle*Math.PI/180, sin=Math.abs(Math.sin(radians)), cos=Math.cos(radians);
    const w=source.width, h=source.height;
    const fit=Math.min(w/(w*cos+h*sin),h/(h*cos+w*sin));
    const output=canvas(w,h), ctx=pixels(output);
    ctx.fillStyle='white';
    ctx.fillRect(0,0,w,h);
    ctx.imageSmoothingQuality='high';
    ctx.translate(w/2,h/2);
    ctx.rotate(radians);
    ctx.scale(fit,fit);
    ctx.drawImage(source,-w/2,-h/2);
    return output;
  }

  function finish(source, filter, rotation, strength = 'normal') {
    if (filter === 'color' && rotation % 360 === 0) return source;
    const sideways = rotation % 180 !== 0;
    const output = canvas(sideways ? source.height : source.width, sideways ? source.width : source.height);
    const ctx = pixels(output);
    ctx.translate(output.width/2,output.height/2);
    ctx.rotate(rotation*Math.PI/180);
    ctx.drawImage(source,-source.width/2,-source.height/2);
    if (filter === 'color') return output;
    const {width:w,height:h} = output;
    const image = ctx.getImageData(0,0,w,h), data = image.data;
    const light = new Uint8Array(w*h);
    for (let i = 0; i < light.length; i++) light[i] = Math.round(luma(data[i*4],data[i*4+1],data[i*4+2]));
    const adaptive = filter === 'clean' || filter === 'bw';
    const cleanup = adaptive ? cleanupMap(output) : null;
    const gain = strength === 'strong' ? 2.35 : strength === 'soft' ? 1.45 : 1.9;
    const threshold = strength === 'strong' ? .07 : strength === 'soft' ? .14 : .105;
    for (let y = 0; y < h; y++) {
      const sy = adaptive ? clamp((y+.5)*cleanup.h/h-.5,0,cleanup.h-1) : 0;
      const ly = Math.floor(sy), dy = sy-ly;
      const nw = adaptive ? ly*cleanup.w : 0, sw = adaptive ? Math.min(ly+1,cleanup.h-1)*cleanup.w : 0;
      for (let x = 0; x < w; x++) {
        const at = y*w+x, i = at*4, value = light[at];
        let detail = 0;
        if (x && y && x+1 < w && y+1 < h) {
          detail = clamp((value-(light[at-1]+light[at+1]+light[at-w]+light[at+w])*.25)*.8,-18,18);
        }
        if (!adaptive) {
          data[i] = data[i+1] = data[i+2] = value+detail;
          continue;
        }
        const sx=clamp((x+.5)*cleanup.w/w-.5,0,cleanup.w-1);
        const lx=Math.floor(sx), rx=Math.min(lx+1,cleanup.w-1);
        if (cleanup.outside[Math.round(sy)*cleanup.w+Math.round(sx)]) {
          data[i]=data[i+1]=data[i+2]=255;
          continue;
        }
        const dx=sx-lx;
        const lightingAtPixel=(1-dy)*((1-dx)*cleanup.light[nw+lx]+dx*cleanup.light[nw+rx])+dy*((1-dx)*cleanup.light[sw+lx]+dx*cleanup.light[sw+rx]);
        const local = shadowBoundary(cleanup,Math.round(sx),Math.round(sy),value,lightingAtPixel);
        // Compare ink with the local paper level, even when the shadow is deep.
        const illumination = Math.max(24,local);
        const contrast = (illumination-value-detail*.3)/illumination;
        // Local edges can be pale ink even when their average brightness is close to paper.
        const ink = Math.max(0,contrast-threshold,contrast-.17+Math.max(0,-detail-3)*.011);
        if (filter === 'bw') {
          // Keep gray coverage on the edges of letters rather than thickening every stroke.
          const tone = (1-clamp(ink*gain*1.08,0,1))*255;
          data[i] = data[i+1] = data[i+2] = tone;
          continue;
        }
        const whitened = 255-clamp(ink*gain,0,1)*255;
        // Preserve ink color while keeping near-white paper neutral under colored shadows.
        const colorStrength = clamp((255-whitened)/45,0,1);
        for (let channel = 0; channel < 3; channel++) {
          data[i+channel] = whitened+(data[i+channel]-value)*colorStrength;
        }
      }
    }
    ctx.putImageData(image,0,0);
    return output;
  }


  const isReceipt = (source,points) => Boolean(points && previews.get(source)?.receipt === points);
  function needsCropReview(source,points) {
    const frame = previews.get(source);
    if (!frame || frame.leaf===points || frame.receipt===points) return false;
    const length = (i,j)=>Math.hypot(
      (points[i][0]-points[j][0])*source.width,(points[i][1]-points[j][1])*source.height);
    return (length(0,1)+length(2,3))/(length(0,3)+length(1,2)) < .66;
  }
  return {box,canvas,pixels,clamp,valid,detect,trace,edgeMidpoints,straighten,deskew,finish,isReceipt,needsCropReview};
})();
