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

  function detect(source) {
    const scale = 260 / Math.max(source.width, source.height);
    const w = Math.max(1, Math.round(source.width * scale)), h = Math.max(1, Math.round(source.height * scale));
    const context = pixels(canvas(w, h));
    context.drawImage(source, 0, 0, w, h);
    const rgba = context.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h), histogram = new Uint32Array(256);
    let sum = 0;
    for (let i = 0; i < gray.length; i++) {
      const at = i * 4;
      const value = Math.round(luma(rgba[at], rgba[at + 1], rgba[at + 2]));
      gray[i] = value;
      histogram[value]++;
      sum += value;
    }
    let count = 0, partial = 0, best = 0, threshold = 128;
    for (let value = 0; value < 255; value++) {
      count += histogram[value];
      partial += value * histogram[value];
      const other = gray.length - count;
      if (!count || !other) continue;
      const delta = partial / count - (sum - partial) / other;
      const score = count * other * delta * delta;
      if (score > best) { best = score; threshold = value; }
    }
    const seen = new Uint8Array(gray.length), queue = new Int32Array(gray.length);
    let winner = null, largest = 0;
    for (let start = 0; start < gray.length; start++) {
      if (seen[start] || gray[start] <= threshold) continue;
      let head = 0, tail = 1, border = 0;
      queue[0] = start;
      seen[start] = 1;
      const extrema = [-Infinity, -Infinity, -Infinity, -Infinity], corners = [];
      const visit = (index) => {
        if (seen[index] || gray[index] <= threshold) return;
        seen[index] = 1;
        queue[tail++] = index;
      };
      while (head < tail) {
        const at = queue[head++], x = at % w, y = Math.floor(at / w);
        if (x === 0 || x === w - 1 || y === 0 || y === h - 1) border++;
        if (x > 0) visit(at - 1);
        if (x < w - 1) visit(at + 1);
        if (y > 0) visit(at - w);
        if (y < h - 1) visit(at + w);
        const scores = [-x - y, x - y, x + y, y - x];
        for (let i = 0; i < 4; i++) {
          if (scores[i] > extrema[i]) {
            extrema[i] = scores[i];
            corners[i] = [(x + .5) / w, (y + .5) / h];
          }
        }
      }
      if (tail <= largest || tail < gray.length * .09 || border > (w + h) * .32 || !valid(corners, .08)) continue;
      largest = tail;
      winner = corners;
    }
    return winner;
  }

  function projection(points) {
    const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = points;
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    const det = dx1 * dy2 - dx2 * dy1;
    const g = (dx3 * dy2 - dx2 * dy3) / det, h = (dx1 * dy3 - dx3 * dy1) / det;
    return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
  }

  function straighten(source, points) {
    const distance = ([x,y], [a,b]) => Math.hypot((x-a) * source.width, (y-b) * source.height);
    const w = Math.max(distance(points[0], points[1]), distance(points[3], points[2]));
    const h = Math.max(distance(points[0], points[3]), distance(points[1], points[2]));
    const scale = Math.min(1, 2000 / Math.max(w, h));
    const output = canvas(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
    const ctx = pixels(output), image = ctx.createImageData(output.width, output.height);
    const input = pixels(source).getImageData(0, 0, source.width, source.height).data;
    const [a,b,c,d,e,f,g,k] = projection(points);
    for (let y = 0, at = 0; y < output.height; y++) {
      const v = (y + .5) / output.height;
      for (let x = 0; x < output.width; x++, at += 4) {
        const u = (x + .5) / output.width, z = 1 + g * u + k * v;
        const sx = clamp((a*u + b*v + c) / z * source.width - .5, 0, source.width - 1);
        const sy = clamp((d*u + e*v + f) / z * source.height - .5, 0, source.height - 1);
        const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
        const tl = (iy * source.width + ix) * 4;
        const tr = ix + 1 < source.width ? tl + 4 : tl;
        const bl = iy + 1 < source.height ? tl + source.width * 4 : tl;
        const br = bl + tr - tl;
        for (let i = 0; i < 3; i++) image.data[at+i] = (input[tl+i]*(1-fx)+input[tr+i]*fx)*(1-fy)+(input[bl+i]*(1-fx)+input[br+i]*fx)*fy;
        image.data[at+3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
    return output;
  }

  function finish(source, filter, rotation) {
    const sideways = rotation % 180 !== 0;
    const output = canvas(sideways ? source.height : source.width, sideways ? source.width : source.height);
    const ctx = pixels(output);
    ctx.translate(output.width / 2, output.height / 2);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.drawImage(source, -source.width / 2, -source.height / 2);
    if (filter === 'color') return output;
    const {width:w,height:h} = output;
    const image = ctx.getImageData(0, 0, w, h), data = image.data;
    const adaptive = filter === 'clean' || filter === 'bw';
    const stride = w + 1, radius = Math.max(4, Math.round(Math.min(w,h) / 24));
    const sums = adaptive ? new Uint32Array(stride * (h + 1)) : null;
    if (adaptive) {
      for (let y = 1, i = 0; y <= h; y++) {
        let row = 0;
        for (let x = 1; x <= w; x++, i += 4) {
          row += Math.round(luma(data[i],data[i+1],data[i+2]));
          sums[y*stride+x] = sums[(y-1)*stride+x] + row;
        }
      }
    }
    for (let y = 0, i = 0; y < h; y++) {
      const top = Math.max(0,y-radius), bottom = Math.min(h,y+radius+1);
      for (let x = 0; x < w; x++, i += 4) {
        const light = luma(data[i],data[i+1],data[i+2]);
        if (!adaptive) { data[i] = data[i+1] = data[i+2] = light; continue; }
        const left = Math.max(0,x-radius), right = Math.min(w,x+radius+1);
        const average = (sums[bottom*stride+right]-sums[top*stride+right]-sums[bottom*stride+left]+sums[top*stride+left])/((bottom-top)*(right-left));
        if (filter === 'bw') {
          data[i] = data[i+1] = data[i+2] = light < Math.max(55, average - 17) ? 0 : 255;
        } else {
          const gain = 247 / Math.max(130, average);
          for (let channel = 0; channel < 3; channel++) data[i+channel] = (data[i+channel] * gain - 247) * 1.16 + 247;
        }
      }
    }
    ctx.putImageData(image, 0, 0);
    return output;
  }

  async function pdf(surfaces) {
    const encoder = new TextEncoder(), chunks = [], offsets = [0];
    let length = 0;
    function push(value) {
      const bytes = typeof value === 'string' ? encoder.encode(value) : value;
      chunks.push(bytes);
      length += bytes.length;
    }
    function object(id, body, stream) {
      offsets[id] = length;
      push(`${id} 0 obj\n${body}`);
      if (stream) { push('\nstream\n'); push(stream); push('\nendstream'); }
      push('\nendobj\n');
    }
    push('%PDF-1.4\n');
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, `<< /Type /Pages /Count ${surfaces.length} /Kids [${surfaces.map((_,i) => `${3 + i*3} 0 R`).join(' ')}] >>`);
    for (let i = 0; i < surfaces.length; i++) {
      const surface = surfaces[i], id = 3 + i*3;
      const blob = await new Promise(resolve => surface.toBlob(resolve, 'image/jpeg', .9));
      if (!blob) throw new Error('Could not encode this page.');
      const jpeg = new Uint8Array(await blob.arrayBuffer());
      const ratio = 842 / Math.max(surface.width,surface.height);
      const w = (surface.width*ratio).toFixed(2), h = (surface.height*ratio).toFixed(2);
      const drawing = `q\n${w} 0 0 ${h} 0 0 cm\n/Paper Do\nQ`;
      object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Paper ${id+1} 0 R >> >> /Contents ${id+2} 0 R >>`);
      object(id+1, `<< /Type /XObject /Subtype /Image /Width ${surface.width} /Height ${surface.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
      object(id+2, `<< /Length ${drawing.length} >>`, encoder.encode(drawing));
    }
    const xref = length;
    push(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (const offset of offsets.slice(1)) push(`${String(offset).padStart(10,'0')} 00000 n \n`);
    push(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, {type:'application/pdf'});
  }

  function sample() {
    const surface = canvas(800, 710), ctx = pixels(surface);
    const desk = ctx.createLinearGradient(0,0,800,710);
    desk.addColorStop(0,'#426656'); desk.addColorStop(1,'#172e29');
    ctx.fillStyle = desk; ctx.fillRect(0,0,800,710);
    for (let y = 0; y < 710; y += 12) {
      ctx.fillStyle = y % 24 ? '#0e241911' : '#9cac8710'; ctx.fillRect(0,y,800,3);
    }
    ctx.save(); ctx.setTransform(.96,-.12,.20,1,105,103);
    ctx.fillStyle = '#0006'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 17; ctx.fillRect(4,9,480,510);
    ctx.shadowBlur = ctx.shadowOffsetY = 0;
    const paper = ctx.createLinearGradient(0,0,480,510);
    paper.addColorStop(0,'#fdf8e7'); paper.addColorStop(.68,'#e6dcc1'); paper.addColorStop(1,'#c0b696');
    ctx.fillStyle = paper; ctx.fillRect(0,0,480,510);
    ctx.fillStyle = '#213c31'; ctx.font = 'bold 43px Georgia'; ctx.fillText('Field Notes',38,86);
    ctx.fillStyle = '#4d6858'; ctx.font = '15px system-ui'; ctx.fillText('PAPERLIFT / SAMPLE DOCUMENT',39,119);
    ctx.fillStyle = '#7b8b73'; ctx.fillRect(39,148,400,2);
    ctx.fillStyle = '#294339'; ctx.font = 'bold 19px system-ui'; ctx.fillText('A morning in the garden',39,198);
    ctx.font = '16px system-ui';
    ['The first rain arrived before breakfast.', 'By noon, the beds were ready for planting.', 'Bring a pencil and check the seed trays.'].forEach((line,i) => ctx.fillText(line,39,231+i*28));
    ctx.fillStyle = '#b7c0a0'; ctx.fillRect(39,335,396,84);
    ctx.fillStyle = '#294339'; ctx.fillText('Next visit: water the seedlings.',56,382);
    ctx.restore();
    return surface;
  }

  return {box,canvas,pixels,clamp,valid,detect,straighten,finish,pdf,sample};
})();
