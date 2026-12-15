// Infer distortion from the print inside the cropped page. Fit only on a
// reduced copy. The camera pixels are sampled once, by Scan.straighten.
const Flatten = (() => {
  const limit = (x,a,b) => Math.max(a,Math.min(x,b));
  const mix = (a,b,t) => a+(b-a)*t;

  function analyze(source, points, mids, receipt) {
    const scale = Math.min(1,(receipt ? 1280 : 1120)/Math.max(source.width,source.height));
    const small = Scan.canvas(Math.max(1,Math.round(source.width*scale)),Math.max(1,Math.round(source.height*scale)));
    const ctx = Scan.pixels(small);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source,0,0,small.width,small.height);
    const sheet = Scan.straighten(small,points,mids);
    const {width:w,height:h} = sheet;
    if (w<125 || h<200) return null;
    const data = Scan.pixels(sheet).getImageData(0,0,w,h).data;
    const light = new Uint8Array(w*h);
    for (let i=0;i<light.length;i++) light[i] = (77*data[4*i]+150*data[4*i+1]+29*data[4*i+2])>>8;
    if (receipt || w/h<.54) return textLines(light,w,h);
    if (w/h<1.6) return frame(light,w,h) || grid(light,w,h);
    return null;
  }

  // Project ink onto candidate directions. A line of text gives a sharp
  // peak when the projection matches its baseline. Use overlapping bands
  // because the slope can change sign along a curled roll of paper.
  function textLines(light,w,h) {
    const margin = Math.ceil(.13*w)+4, stride = h+2*margin;
    const x0 = Math.round(w*.034), reach = Math.max(3,Math.round(w*.014));
    const samples = [];
    let ink = 0;
    for (let y=reach;y<h-reach;y++) {
      for (let x=x0;x<w-x0;x++) {
        const i=y*w+x;
        const local = Math.max(light[i+reach*w],light[i-reach*w],light[i+reach],light[i-reach]);
        const value = local-light[i];
        if (value<17) continue;
        const weight = Math.min(1,(value-12)/77);
        samples.push(x-(w-1)*.5,y+margin,weight);
        ink+=weight;
      }
    }
    if (ink<w*h*.009 || ink>w*h*.37) return null;
    const n=limit(Math.round(5.5*h/w),7,22);
    const bins=97, delta=.005, mid=(bins-1)/2;
    const hist=new Float32Array(stride), accum=new Float64Array(stride+1);
    const radius=Math.round(Math.max(.23*w,h/n*1.15));
    const step=Math.max(1,Math.ceil(samples.length/270000))*3;
    function project(mid,delta) {
      const bins=mid*2+1;
      const scores=Array.from({length:n},()=>new Float64Array(bins));
      for (let k=0;k<bins;k++) {
        const slope=(k-mid)*delta;
        hist.fill(0);
        for (let i=0;i<samples.length;i+=step) {
          const pos=samples[i+1]-samples[i]*slope, row=pos|0;
          const fraction=pos-row, weight=samples[i+2];
          hist[row]+=weight*(1-fraction);
          hist[row+1]+=weight*fraction;
        }
        // Contrast in the projected signal, independent of the number of
        // words. A soft window avoids preferring angles that lose a row.
        const span=limit(Math.round(w*.009),2,7);
        let sum=0;
        for (let j=0;j<stride;j++) {
          const diff=2*hist[j]-(hist[j-span]||0)-(hist[j+span]||0);
          sum+=diff*diff;
          accum[j+1]=sum;
        }
        for (let j=0;j<n;j++) {
          const center=margin+Math.floor((j+.5)*h/n);
          let score=0;
          for (let r=1;r<=4;r++) {
            const a=Math.round(radius*r/4);
            score+=accum[Math.min(stride,center+a)]-accum[Math.max(0,center-a)];
          }
          scores[j][k]=score;
        }
      }
      return scores;
    }
    const scores=project(mid,delta);
    const strongest = Math.max(...scores.map(row=>Math.max(...row)));
    const peaks=[], weights=[];
    for (let j=0;j<n;j++) {
      const row=scores[j], peak=Math.max(...row), k=row.indexOf(peak);
      const noise=row.slice().sort()[mid];
      const prominence=(peak-noise)/Math.max(peak,1);
      const gain=limit((prominence-.18)*2,0,1)*Math.min(1,peak*10/strongest);
      const fraction=k>0 && k+1<bins ?
        .5*(row[k+1]-row[k-1])/(2*row[k]-row[k-1]-row[k+1]+.0001) : 0;
      peaks.push((k-mid+fraction)*delta);
      weights.push(k<2 || k>bins-3 ? 0 : gain);
    }
    if (weights.filter(v=>v>.2).length<Math.max(3,n*.3)) return null;
    // Robust local linear regression interpolates across gaps such as logos
    // and rejects a single QR, dotted rule or diagonal mark as an outlier.
    const slopes=[];
    for (let i=0;i<n;i++) {
      let slope=0, change=0;
      const nearby=peaks.filter((p,j)=>Math.abs(j-i)<=2 && weights[j]>.16).sort((a,b)=>a-b);
      if (nearby.length) slope=nearby[nearby.length>>1];
      for (const pass of [0,1,2]) {
        let total=0,t=0,d=0,tt=0,td=0;
        for (let j=0;j<n;j++) {
          const x=j-i, y=peaks[j], residual=y-slope-change*x;
          const sigma=pass===0 ? 1.9 : 1.38;
          const confidence=pass===0 && !nearby.length ? 1 : 1/(1+(residual/(pass===0 ? .047 : .023))**2);
          const weight=weights[j]*Math.exp(-x*x/(2*sigma*sigma))*confidence;
          total+=weight; t+=x*weight; d+=y*weight;
          tt+=x*x*weight; td+=x*y*weight;
        }
        if (total<.025) break;
        change=limit((td*total-t*d)/(tt*total-t*t+.04*total),-.033,.033);
        slope=(d-t*change)/total;
      }
      slopes.push(limit(slope,-.205,.205));
    }
    // Bound the Jacobian even if a photo has two unrelated directions of
    // print. Keep one correction across areas without reliable text.
    const cap=Math.min(.045,.28*h/(w*n));
    for (let i=1;i<n;i++) slopes[i]=limit(slopes[i],slopes[i-1]-cap,slopes[i-1]+cap);
    const corrected=slopes.map((s,i)=>.6*s+.2*(slopes[i-1]??s)+.2*(slopes[i+1]??s));
    if (Math.max(...corrected.map(Math.abs))<.003) corrected.fill(0);

    // A receipt can also bow across its width. Hold the fitted baseline
    // angle fixed, and search for a shallow arc about the center of each
    // row. Accept an arc only where adjacent bands support the same bend.
    for (let i=0;i<samples.length;i+=step) {
      const x=samples[i], y=samples[i+1]-margin;
      const center=y-x*sample(corrected,y*n/h-.5);
      samples[i+1]-=x*sample(corrected,center*n/h-.5);
      samples[i]=-4*x*x/w;
    }
    const arcScores=project(12,.002);
    const bends=arcScores.map((row,i)=>{
      const peak=Math.max(...row), k=row.indexOf(peak);
      if (weights[i]<.20 || peak<1.035*row[12] || !k || k===24) return 0;
      return (k-12)*.002;
    });
    const arcs=bends.map((bend,i)=>{
      const prior=bends[i-1] || 0, next=bends[i+1] || 0;
      if (!bend || (bend*prior<=0 && bend*next<=0)) return 0;
      return .5*bend+.25*prior+.25*next;
    });
    // Extend the canvas at the ends. A shear in a fixed rectangle can
    // otherwise cut the first or last row right where the correction peaks.
    const end=i=>Math.abs(corrected[i])*.52+Math.abs(arcs[i]);
    const extra=Math.max(end(0),end(n-1))*w/h;
    return {kind:'lines',slopes:corrected,arcs,extra};
  }

  // Follow a faint inset border on a form. Dynamic programming rewards a
  // continuous, thin ridge rather than a column of unrelated glyphs.
  function side(light,w,h,axis,far) {
    const across=axis ? h : w, length=axis ? w : h;
    const stride=axis ? w : 1, step=axis ? 1 : w;
    const lo=Math.max(5,Math.floor(across*.016)), hi=Math.round(across*.176);
    const count=hi-lo, blocks=72, limitStep=Math.ceil(.22*length/blocks)+1;
    if (count<6) return null;
    const signal=new Float32Array(blocks*count), path=new Int16Array(blocks*count);
    const reach=Math.max(2,Math.min(5,Math.round(across*.004)));
    let previous=new Float32Array(count), current=new Float32Array(count);
    for (let j=0;j<blocks;j++) {
      const top=Math.round(j*length/blocks), bottom=Math.round((j+1)*length/blocks);
      for (let i=0;i<count;i++) {
        const x=far?across-1-lo-i:lo+i, pos=j*count+i;
        let value=0;
        for (let y=top;y<bottom;y++) {
          const p=x*stride+y*step;
          const ink=Math.min(light[p],light[p+stride],light[p-stride]);
          const difference=Math.min(light[p-stride*reach],light[p+stride*reach])-ink;
          value+=limit((difference-9)/37,0,1);
        }
        const strength=signal[pos]=value/(bottom-top);
        let best=previous[i], winner=i;
        for (let k=Math.max(0,i-limitStep);k<=Math.min(count-1,i+limitStep);k++) {
          const candidate=previous[k]-.065*Math.abs(i-k)-.016*(i-k)**2;
          if (candidate>best) { best=candidate; winner=k; }
        }
        path[pos]=winner;
        current[i]=best+strength;
      }
      [previous,current]=[current,previous];
    }
    const coords=new Float32Array(blocks), good=[];
    let x=previous.indexOf(Math.max(...previous));
    for (let j=blocks-1;j>=0;j--) {
      const pos=j*count+x;
      const value=signal[pos];
      // The broad search above tolerates gaps but has a one-pixel plateau.
      // Refine the ridge at subpixel precision before fitting the curve.
      const center=far?across-1-lo-x:lo+x;
      let weight=0, moment=0, hits=0;
      const top=Math.round(j*length/blocks), bottom=Math.round((j+1)*length/blocks);
      const band=Math.min(5,Math.max(3,reach));
      for (let y=top;y<bottom;y++) {
        const i=center*stride+y*step;
        const reference=Math.min(light[i-band*stride],light[i+band*stride]);
        let sum=0, delta=0;
        for (let d=1-band;d<band;d++) {
          const ink=Math.max(0,reference-light[i+d*stride]-7);
          sum+=ink;
          delta+=ink*d;
        }
        if (sum<16) continue;
        const confidence=Math.min(1,sum/96);
        hits++;
        weight+=confidence;
        moment+=confidence*delta/sum;
      }
      coords[j]=center+.5+(weight>0 ? moment/weight : 0);
      if (value>.28 && hits>(bottom-top)*.37) good.push(j);
      x=path[pos];
    }
    if (good.length<blocks*.61 || good[0]-good.at(-1)<blocks*.7) return null;
    // Interpolate through short breaks and suppress pixel quantization
    // with a small local least-squares fit.
    const curve=new Float32Array(blocks+1);
    for (let i=0;i<=blocks;i++) {
      let s=0,t=0,d=0,tt=0,td=0;
      for (const j of good) {
        const x=j+.5-i, v=coords[j];
        const weight=Math.exp(-x*x/24);
        s+=weight; t+=weight*x; d+=weight*v; tt+=weight*x*x; td+=weight*x*v;
      }
      const slope=limit((s*td-t*d)/(s*tt-t*t+.06*s),-length*.16/blocks,length*.16/blocks);
      curve[i]=limit((d-slope*t)/(s*across),.006,.994);
    }
    const anchor=curve.slice().sort()[blocks>>1];
    if (curve.some(v=>Math.abs(v-anchor)>.068)) return null;
    return {anchor,curve};
  }

  // Follow dark, narrow strokes across the sheet in short strips. Fitting
  // one straight line to the whole stroke misses S-bends and tilted ends.
  // Only bounded, continuous paths can become an axis of a table.
  function rules(light,w,h,vertical,start,end) {
    const size=vertical?w:h, step=vertical?1:w, along=vertical?w:1;
    const span=end-start, reach=limit(Math.round(Math.min(w,h)*.005),2,5);
    const n=Math.min(span,720);
    if (n<24) return [];
    const blocks=limit(Math.floor(span/(vertical?6:9)),8,80);
    const band=span/blocks, travel=Math.ceil(band*(vertical ? .29:.19))+1;
    const signals=new Float32Array(blocks*size), ridges=[];
    for (let j=0;j<n;j++) {
      const u=(j+.5)/n, off=(start+Math.floor(u*span))*along;
      const strip=Math.floor(u*blocks)*size, marks=[];
      for (let p=reach;p<size-reach;p++) {
        const i=off+p*step, l=light[i];
        if (l>=light[i-step] || l>light[i+step]) continue;
        const bg=Math.min(light[i-step*reach],light[i+step*reach]);
        if (bg-l<Math.max(6,bg*.036)) continue;
        let moment=0, sum=0;
        for (let k=1-reach;k<reach;k++) {
          const value=Math.max(0,bg-light[i+k*step]-4);
          moment+=k*value;
          sum+=value;
        }
        const x=p+moment/sum;
        marks.push(x+.5);
        const ink=Math.min(1,(bg-l-2)/Math.max(9,bg*.09))*blocks/n;
        for (let z=Math.round(x)-1;z<=Math.round(x)+1;z++) {
          signals[strip+z]+=ink*Math.max(0,1-.6*Math.abs(z-x));
        }
      }
      ridges.push(marks);
    }
    // Accumulate evidence from both ends. Trace back from peaks in the
    // middle, so a folded corner or a short gap cannot set the direction.
    const right=new Int16Array(size);
    const mid=blocks>>1, path=new Int16Array(blocks*size), scores=new Float32Array(size);
    for (const dir of [1,-1]) {
      let previous=new Float32Array(size), current=new Float32Array(size);
      for (let j=dir>0?0:blocks-1;j!==mid+dir;j+=dir) {
        const base=j*size;
        for (let p=1;p<size-1;p++) {
          let best=previous[p], winner=p;
          for (let k=Math.max(1,p-travel);k<=Math.min(size-2,p+travel);k++) {
            const d=Math.abs(k-p), candidate=previous[k]-.045*d-.022*d*d;
            if (candidate>best) {best=candidate; winner=k;}
          }
          current[p]=best+Math.min(1,signals[base+p]);
          if (j===mid) scores[p]+=dir>0?current[p]:best;
          if (j!==mid || dir>0) path[base+p]=winner;
          else right[p]=winner;
        }
        [previous,current]=[current,previous];
      }
    }
    const found=[];
    for (let p=reach;p<size-reach;p++) {
      if (scores[p]<blocks*.40 || scores[p]<scores[p-1] || scores[p]<=scores[p+1]) continue;
      if (found.some(row=>Math.abs(row.seed-p)<2*reach)) continue;
      const trace=new Float32Array(blocks);
      trace[mid]=p+.5;
      let cur=p;
      for (let j=mid;j>0;j--) {
        cur=path[j*size+cur];
        trace[j-1]=cur+.5;
      }
      cur=right[p];
      for (let j=mid+1;j<blocks;j++) {
        trace[j]=cur+.5;
        cur=path[j*size+cur];
      }
      const values=new Float32Array(n);
      let hits=0, error=0, onLine=0;
      for (let j=0;j<n;j++) {
        const target=sample(trace,(j+.5)*blocks/n-.5);
        let distance=1.85;
        for (const mark of ridges[j]) {
          const d=Math.abs(mark-target);
          if (d<distance) {distance=d; values[j]=mark;}
        }
        if (!values[j]) continue;
        error+=distance;
        hits++;
        if (distance<.88) onLine++;
      }
      if (hits<n*(vertical ? .65:.60) || onLine<n*.51 || error/hits>.65) continue;
      const curve=fitRule(values,blocks,span);
      if (!curve) continue;
      const center=sample(curve,blocks*.5);
      const slope=curve[blocks]-curve[0];
      if (Math.abs(slope)>.14*span || curve.some(v=>Math.abs(v-center)>span*.11)) continue;
      found.push({center,slope,curve,seed:p,coverage:hits/n});
    }
    return found.sort((a,b)=>a.center-b.center);
  }

  // Robust local regression recovers subpixel centers between crossings.
  // Downweight text touching the rule and bridge missing intersections.
  function fitRule(values,blocks,span) {
    const n=values.length, curve=new Float32Array(blocks+1);
    const radius=limit(n*.77/blocks,2.7,14);
    for (let j=0;j<=blocks;j++) {
      const center=n*j/blocks;
      const start=Math.max(0,Math.floor(center-4*radius)), end=Math.min(n,Math.ceil(center+4*radius));
      let c=0, m=0;
      for (let pass=0;pass<2;pass++) {
        let s=0,x=0,xx=0,y=0,xy=0;
        for (let i=start;i<end;i++) {
          const v=values[i];
          if (!v) continue;
          const t=i+.5-center;
          const confidence=pass ? 1/(1+((v-c-m*t)/.65)**2) : 1;
          const weight=Math.exp(-.5*(t/radius)**2)*confidence;
          s+=weight; x+=t*weight; xx+=t*t*weight;
          y+=v*weight; xy+=v*t*weight;
        }
        if (s<.22) break;
        const slope=(s*xy-x*y)/(s*xx-x*x+.12*s);
        m=limit(slope,-.30*span/n,.30*span/n);
        c=(y-m*x)/s;
      }
      curve[j]=c;
    }
    const first=curve.findIndex(v=>v>0);
    if (first<0) return null;
    curve.fill(curve[first],0,first);
    for (let i=first+1;i<=blocks;i++) {
      if (!curve[i]) curve[i]=curve[i-1];
      if (Math.abs(curve[i]-curve[i-1])>span/blocks*.32+.5) return null;
    }
    return curve;
  }

  // Inspect the vertical rules in coordinates relative to the local top
  // and bottom of each row. A level crop through a bowed table can miss
  // the ends of several dividers and estimate the wrong slope.
  function traceColumns(light,w,h,rows) {
    const top=rows[0].center, bottom=rows.at(-1).center;
    const height=Math.round(bottom-top);
    if (height<24) return [];
    const band=new Uint8Array(w*height);
    const lines=rows.map(row=>Float32Array.from({length:w},(_,i)=>
      sample(row.curve,(i+.5)/w*(row.curve.length-1))-.5));
    let k=1;
    for (let j=0,at=0;j<height;j++) {
      const v=top+(j+.5)/height*(bottom-top);
      while (k+1<rows.length && v>rows[k].center) k++;
      const f=(v-rows[k-1].center)/(rows[k].center-rows[k-1].center);
      const a=lines[k-1], b=lines[k];
      for (let x=0;x<w;x++,at++) {
        const y=limit(mix(a[x],b[x],f),0,h-1.001), i=Math.floor(y);
        band[at]=mix(light[i*w+x],light[(i+1)*w+x],y-i);
      }
    }
    return rules(band,w,height,true,0,height);
  }

  function separated(first,last) {
    const gap=last.center-first.center;
    return gap>3 && first.curve.every((v,k)=>last.curve[k]-v>.48*gap);
  }

  function grid(light,w,h) {
    const rows=rules(light,w,h,false,0,w);
    if (rows.length<2 || rows.length>48) return null;
    // Verify candidate rows against perpendicular strokes. Nearby body
    // text can also form a continuous ridge. Keep it out of the mesh.
    let trials=0;
    for (const gap of [2,1]) for (let i=0;i+gap<rows.length;i++) {
      const group=rows.slice(i,i+gap+1);
      const a=group[0].center, b=group.at(-1).center;
      if (b-a<Math.max(26,.043*h) || b-a>h*.55) continue;
      if (group.some((row,j)=>j && !separated(group[j-1],row))) continue;
      if (++trials>12) return null;
      const columns=traceColumns(light,w,h,group);
      if (columns.length<(gap===1?4:3) || columns.at(-1).center-columns[0].center<w*.55) continue;
      if (columns.some((c,k)=>k && !separated(columns[k-1],c))) continue;
      if (columns[0].curve.some(x=>x<=0) || columns.at(-1).curve.some(x=>x>=w)) continue;
      const aligned=group.slice();
      for (const row of rows) {
        if (row.coverage<.85 || row.center>=a && row.center<=b) continue;
        if (Math.abs(row.slope-rows[i].slope)>w*.052) continue;
        const at=aligned.findIndex(line=>line.center>row.center);
        const j=at<0?aligned.length:at;
        if (j && !separated(aligned[j-1],row)) continue;
        if (j<aligned.length && !separated(row,aligned[j])) continue;
        aligned.splice(j,0,row);
      }
      return {kind:'grid',rows:aligned,columns,w,h,a,b};
    }
    return null;
  }

  // Build a mesh through the actual printed coordinates. The output
  // intervals retain the photographed column widths and row heights.
  function gridMap(model,width,height,inset) {
    const {w,h,a,b,columns,rows}=model;
    const position=(i,size)=>inset+(i+.5)/size*(1-2*inset);
    const horizontal=rows.map(row=>Float32Array.from({length:width},(_,i)=>
      (sample(row.curve,position(i,width)*(row.curve.length-1))-row.center)/h));
    const vertical=columns.map(col=>Float32Array.from({length:height},(_,i)=>{
      const y=position(i,height)*h;
      const t=(y-a)/(b-a);
      const fade=limit(Math.min(y,h-y)/(.04*h),0,1);
      return (sample(col.curve,t*(col.curve.length-1))-col.center)*fade/w;
    }));
    function intervals(lines,maps,n,size,extra) {
      const lower=[],upper=[],fraction=new Float32Array(n);
      let k=1;
      for (let i=0;i<n;i++) {
        const u=position(i,n)*size;
        while (k+1<lines.length && u>lines[k].center) k++;
        const left=lines[k-1].center, right=lines[k].center;
        fraction[i]=limit((u-left)/(right-left),-extra,1+extra);
        lower.push(maps[k-1]); upper.push(maps[k]);
      }
      return {lower,upper,fraction};
    }
    const x=intervals(columns,vertical,width,w,0);
    const y=intervals(rows,horizontal,height,h,.35);
    // Interpolate from the outermost divider to the page edge. A fixed
    // fade width leaves the outer lines slanted on tight crops.
    const left=columns[0].center/w, right=1-columns.at(-1).center/w;
    const dx=new Float32Array(width), dy=new Float32Array(height);
    for (let i=0;i<width;i++) {
      const u=position(i,width);
      dx[i]=Math.min(u/left,(1-u)/right,1);
    }
    for (let i=0;i<height;i++) {
      const v=position(i,height);
      dy[i]=limit(Math.min(v,1-v)/.05,0,1);
    }
    return {x,y,dx,dy};
  }

  function frame(light,w,h) {
    const left=side(light,w,h,false,false);
    if (!left) return null;
    const right=side(light,w,h,false,true);
    if (!right) return null;
    const top=side(light,w,h,true,false);
    if (!top) return null;
    const bottom=side(light,w,h,true,true);
    if (!bottom) return null;
    return {kind:'frame',left,right,top,bottom,extra:0};
  }

  function sample(values,x) {
    const u=limit(x,0,values.length-1), i=Math.floor(u);
    return mix(values[i],values[Math.min(i+1,values.length-1)],u-i);
  }

  function coordinate(value,near,far,a,b) {
    if (value<near) return value*a/near;
    if (value>far) return 1-(1-value)*(1-b)/(1-far);
    return mix(a,b,(value-near)/(far-near));
  }

  // Precompute the separable components once for the final camera lookup.
  function prepare(model,width,height,inset = 0) {
    if (model.kind==='grid') return gridMap(model,width,height,inset);
    if (model.kind==='lines') {
      const {slopes,arcs,extra}=model, ratio=width/height*(1+2*extra);
      const rows=new Float32Array(height), shifts=new Float32Array(height), curves=new Float32Array(height);
      for (let i=0;i<height;i++) {
        const y=rows[i]=(i+.5)/height*(1+2*extra)-extra;
        shifts[i]=sample(slopes,y*slopes.length-.5)*ratio;
        curves[i]=-4*sample(arcs,y*arcs.length-.5)*ratio;
      }
      return {rows,shifts,curves};
    }
    const {left,right,top,bottom}=model;
    const offsets=(side,size)=>Float32Array.from({length:size},(_,i)=>sample(side.curve,(i+.5)/size*(side.curve.length-1)));
    return {left:offsets(left,height),right:offsets(right,height),top:offsets(top,width),bottom:offsets(bottom,width)};
  }
  return {analyze,prepare,coordinate};
})();
