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

  // On forms a column divider can obscure every rule at the center of
  // the sheet. Vote for long ridges across the full span instead. Keep
  // one observation per cross section so a paragraph cannot outweigh a
  // thin but continuous line. All coordinates are on the analysis copy.
  function rules(light,w,h,vertical,start,end) {
    const size=vertical?w:h, step=vertical?1:w, along=vertical?w:1;
    const span=end-start, reach=limit(Math.round(Math.min(w,h)*.005),2,5);
    const n=Math.min(span,520), ridges=[], samples=[];
    if (n<24) return [];
    for (let j=0;j<n;j++) {
      const u=(j+.5)/n-.5, off=(start+Math.floor((j+.5)*span/n))*along;
      const marks=[];
      for (let p=reach;p<size-reach;p++) {
        const i=off+p*step, l=light[i];
        if (l>=light[i-step] || l>light[i+step]) continue;
        const bg=Math.min(light[i-step*reach],light[i+step*reach]);
        if (bg-l<10) continue;
        let moment=0, sum=0;
        for (let k=1-reach;k<reach;k++) {
          const value=Math.max(0,bg-light[i+k*step]-4);
          moment+=k*value;
          sum+=value;
        }
        const x=p+.5+moment/sum;
        marks.push(x);
        samples.push(u,x);
      }
      ridges.push(marks);
    }
    const bins=new Float32Array(size), score=new Float32Array(size), slopes=new Float32Array(size);
    const steps=limit(Math.ceil(span*.055),4,35);
    for (let j=-steps;j<=steps;j++) {
      const tilt=.10*span*j/steps;
      bins.fill(0);
      for (let k=0;k<samples.length;k+=2) {
        const pos=samples[k+1]-samples[k]*tilt, index=Math.floor(pos), f=pos-index;
        if (index<0 || index+1>=size) continue;
        bins[index]+=1-f;
        bins[index+1]+=f;
      }
      for (let p=1;p<size-1;p++) {
        const value=bins[p]+.68*(bins[p-1]+bins[p+1]);
        if (value>score[p]) {score[p]=value; slopes[p]=tilt;}
      }
    }
    const lines=[];
    for (let p=reach;p<size-reach;p++) {
      if (score[p]<n*.26 || score[p]<score[p-1] || score[p]<=score[p+1]) continue;
      let center=p, slope=slopes[p], bow=0, count=0, error=0;
      // Fit y = center + slope*u + bow*u^2 using successively tighter
      // neighborhoods. The intersections of rules may be absent.
      for (const radius of [3.2,2.3,1.6]) {
        let x=0,xx=0,xxx=0,xxxx=0,y=0,xy=0,xxy=0;
        count=error=0;
        for (let j=0;j<n;j++) {
          const u=(j+.5)/n-.5, target=center+u*(slope+bow*u);
          let best=radius, v=0;
          for (const mark of ridges[j]) {
            const d=Math.abs(mark-target);
            if (d<best) {best=d;v=mark;}
          }
          if (!v) continue;
          count++; error+=best;
          x+=u; xx+=u*u; xxx+=u*u*u; xxxx+=u*u*u*u;
          y+=v; xy+=u*v; xxy+=u*u*v;
        }
        if (count<n*.55) break;
        const a=xx-x*x/count, b=xxx-x*xx/count, c=xxxx-xx*xx/count;
        const d=xy-x*y/count, e=xxy-xx*y/count;
        bow=vertical ? 0 : limit((e*a-b*d)/(a*c-b*b),-span*.09,span*.09);
        slope=(d-bow*b)/a;
        center=(y-slope*x-bow*xx)/count;
      }
      if (count<n*(vertical ? .69 : .64) || error/count>.52 || Math.abs(slope)>span*.11) continue;
      if (lines.length && center-lines.at(-1).center<2*reach) continue;
      lines.push({center,slope,bow});
    }
    return lines;
  }

  function grid(light,w,h) {
    const rows=rules(light,w,h,false,0,w);
    if (rows.length<3 || rows.length>18) return null;
    for (let i=0;i<rows.length-2;i++) {
      const a=Math.ceil(rows[i].center), b=Math.floor(rows[i+2].center);
      if (b-a<Math.max(26,.042*h) || b-a>h*.53) continue;
      const columns=rules(light,w,h,true,a,b);
      if (columns.length<3 || columns.at(-1).center-columns[0].center<w*.55) continue;
      const left=columns[0], right=columns.at(-1), span=right.center-left.center;
      if (columns.some(c=>Math.abs(c.slope-mix(left.slope,right.slope,(c.center-left.center)/span))>(b-a)*.026+1)) continue;
      // Reject implausible crossing rows even on forms with missing lines.
      const aligned=rows.filter((row,j)=>j>=i && j<=i+2 ||
        Math.abs(row.slope-rows[i].slope)<w*.045 && Math.abs(row.bow-rows[i].bow)<w*.09);
      if (aligned.some((row,j)=>j && (.5*Math.abs(row.slope-aligned[j-1].slope)+
        .25*Math.abs(row.bow-aligned[j-1].bow))>.4*(row.center-aligned[j-1].center))) continue;
      return {kind:'grid',rows:aligned,columns,w,h,a,b};
    }
    return null;
  }

  function gridMap(model,width,height) {
    const {w,h,a,b,columns,rows}=model;
    const offsets=new Float32Array(width), scales=new Float32Array(height);
    const shifts=new Float32Array(height), curves=new Float32Array(height);
    // Keep each divider vertical, including the inner ones on bowed
    // sheets. Limit the shear between close rules to avoid pinching text.
    let k=1;
    for (let x=0;x<width;x++) {
      const u=(x+.5)*w/width;
      while (k+1<columns.length && u>columns[k].center) k++;
      const prev=columns[k-1], next=columns[k];
      const f=limit((u-prev.center)/(next.center-prev.center),0,1);
      const margin=limit(Math.min(u,w-u)/(.017*w),0,1);
      const value=mix(prev.slope,next.slope,f)*margin/w;
      offsets[x]=x ? limit(value,offsets[x-1]-.38/width,offsets[x-1]+.38/width) : value;
    }
    let r=1;
    for (let y=0;y<height;y++) {
      const v=(y+.5)/height*h;
      while (r+1<rows.length && v>rows[r].center) r++;
      const prev=rows[r-1], next=rows[r];
      const t=limit((v-prev.center)/(next.center-prev.center),-.65,1.65);
      const fade=limit(Math.min(v,h-v)/(.038*h),0,1);
      shifts[y]=mix(prev.slope,next.slope,t)*fade/h;
      curves[y]=mix(prev.bow,next.bow,t)*fade/h;
      scales[y]=limit((v-a)/(b-a)-.5,-.65,.65)*fade;
    }
    return {offsets,scales,shifts,curves};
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
  function prepare(model,width,height) {
    if (model.kind==='grid') return gridMap(model,width,height);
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
