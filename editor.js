const PaperEditor = (() => {
  'use strict';
  const names = {select: 'Select', text: 'Text', field: 'Form field', ink: 'Draw', signature: 'Signature'};
  const hints = {
    select: 'Tap a mark to edit it. Drag to move it.',
    text: 'Tap the page to place text.',
    field: 'Tap the page to place a fillable PDF field.',
    ink: 'Draw on the page with your finger, stylus, or mouse.',
    signature: 'Tap the page to place your signature.'
  };
  const limit = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
  const clone = value => JSON.parse(JSON.stringify(value));
  const histories = new WeakMap();
  let ui, current, mode = 'select', selected = -1, gesture, pendingSignature;
  const byId = id => document.getElementById('pe-' + id);
  const list = () => current?.annotations ?? [];

  // Shared projects contain untrusted JSON. Only accept the fields used by the renderer.
  function sanitize(items) {
    if (!Array.isArray(items)) return [];
    let pointBudget = 150000;
    const out = [];
    for (const item of items.slice(0, 500)) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' || item.type === 'field') {
        if (![item.x,item.y,item.w,item.h].every(Number.isFinite)) continue;
        const w = limit(item.w,.01,1), h = limit(item.h,.005,1);
        out.push({type:item.type, x:limit(item.x,0,1-w), y:limit(item.y,0,1-h), w,h,
          turn:[0,1,2,3].includes(item.turn) ? item.turn : 0,
          text:String(item.text ?? '').slice(0,1000), label:String(item.label ?? '').slice(0,80),
          size:limit(Number.isFinite(item.size) ? item.size : .026,.008,.12)});
      } else if (item.type === 'ink' || item.type === 'signature') {
        if (!Array.isArray(item.strokes)) continue;
        const strokes = [];
        for (const stroke of item.strokes.slice(0,128)) {
          if (!Array.isArray(stroke) || !pointBudget) continue;
          const points = [];
          for (const point of stroke.slice(0,Math.min(4096,pointBudget))) {
            if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])) points.push([limit(point[0]),limit(point[1])]);
          }
          if (points.length) { strokes.push(points); pointBudget -= points.length; }
        }
        if (strokes.length) out.push({type:item.type,strokes,width:limit(Number.isFinite(item.width) ? item.width : .003,.0008,.05)});
      }
    }
    return out;
  }

  function bounds(item) {
    if (!item.strokes) return {x:item.x,y:item.y,w:item.w,h:item.h};
    let left = 1, top = 1, right = 0, bottom = 0;
    for (const stroke of item.strokes) for (const [x,y] of stroke) {
      left = Math.min(left,x); right = Math.max(right,x);
      top = Math.min(top,y); bottom = Math.max(bottom,y);
    }
    return {x:left,y:top,w:right-left,h:bottom-top};
  }

  function paintItem(ctx,item,w,h,fieldHint) {
    const unit = Math.min(w,h);
    ctx.save();
    if (item.strokes) {
      ctx.strokeStyle = ctx.fillStyle = item.type === 'signature' ? '#142849' : '#163d58';
      ctx.lineWidth = item.width * unit;
      ctx.lineCap = ctx.lineJoin = 'round';
      for (const stroke of item.strokes) {
        const [first,...rest] = stroke;
        ctx.beginPath();
        if (!rest.length) {
          ctx.arc(first[0]*w,first[1]*h,ctx.lineWidth/2,0,2*Math.PI);
          ctx.fill();
        } else {
          ctx.moveTo(first[0]*w,first[1]*h);
          for (const [x,y] of rest) ctx.lineTo(x*w,y*h);
          ctx.stroke();
        }
      }
    } else {
      const turn = item.turn || 0;
      const rw = turn % 2 ? item.h*h : item.w*w;
      const rh = turn % 2 ? item.w*w : item.h*h;
      ctx.translate((item.x+item.w/2)*w,(item.y+item.h/2)*h);
      ctx.rotate(turn*Math.PI/2);
      ctx.translate(-rw/2,-rh/2);
      const isField = item.type === 'field';
      if (isField) {
        ctx.fillStyle = '#f5f9fe'; ctx.fillRect(0,0,rw,rh);
        ctx.fillStyle = '#49708b'; ctx.fillRect(0,rh-Math.max(.7,unit*.0014),rw,Math.max(.7,unit*.0014));
      }
      ctx.beginPath(); ctx.rect(0,0,rw,rh); ctx.clip();
      const padding = isField ? Math.min(unit*.009,rw*.06) : 0;
      const text = item.text || (fieldHint ? (isField ? item.label || 'Fill in' : 'Type text') : '');
      ctx.fillStyle = item.text ? '#172b38' : '#52687b';
      let fontSize = Math.min(unit*item.size,rh*.79);
      ctx.font = fontSize + 'px Arial, sans-serif';
      const textWidth = ctx.measureText(text).width;
      if (textWidth > rw-padding*2) {
        fontSize *= Math.max(.01,(rw-padding*2)/textWidth);
        ctx.font = fontSize + 'px Arial, sans-serif';
      }
      ctx.textBaseline = 'middle';
      ctx.fillText(text,padding,rh/2);
    }
    ctx.restore();
  }

  function draw(ctx,page) {
    if (!page || page.cropping) return;
    const {width:w,height:h} = ctx.canvas;
    for (const item of page.annotations ?? []) paintItem(ctx,item,w,h,true);
    if (page !== current || selected < 0 || !list()[selected]) return;
    const b = bounds(list()[selected]);
    const scale = w / Math.max(1,ctx.canvas.getBoundingClientRect().width);
    ctx.save();
    ctx.strokeStyle = '#136e52'; ctx.lineWidth = 1.5*scale; ctx.setLineDash([4*scale,3*scale]);
    ctx.strokeRect(b.x*w-2*scale,b.y*h-2*scale,b.w*w+4*scale,b.h*h+4*scale);
    ctx.restore();
  }

  function snapshot() {
    if (!current) return;
    const past = histories.get(current) ?? [];
    past.push(clone(list()));
    if (past.length > 24) past.shift();
    histories.set(current,past);
  }

  function inspect() {
    const item = list()[selected], active = Boolean(item);
    for (const btn of ui.toolbar.querySelectorAll('[data-pe-tool]')) btn.setAttribute('aria-pressed',String(btn.dataset.peTool === mode));
    byId('hint').textContent = hints[mode];
    byId('undo').disabled = !histories.get(current)?.length;
    byId('inspector').hidden = !active;
    byId('value-label').hidden = !active || Boolean(item?.strokes);
    byId('name-label').hidden = item?.type !== 'field';
    byId('size-label').hidden = !active || Boolean(item?.strokes);
    if (active) {
      byId('value-caption').textContent = item.type === 'field' ? 'Field value' : 'Text';
      byId('value').value = item.text ?? '';
      byId('name').value = item.label ?? '';
      byId('size').value = String(Math.round((item.size ?? .026)*1000));
      byId('width').value = String(Math.round(bounds(item).w*100));
    }
    const picker = byId('items');
    picker.replaceChildren(new Option('Select a mark…',''));
    list().forEach((mark,i) => {
      const name = mark.type === 'field' ? mark.label : mark.text;
      picker.add(new Option((i+1)+'. '+names[mark.type]+(name ? ' · '+name.slice(0,30) : ''),String(i)));
    });
    picker.value = active ? String(selected) : '';
    picker.hidden = list().length === 0;
    ui.canvas.dataset.peMode = mode;
  }

  function refresh() {
    if (!ui) return;
    const page = ui.getPage();
    ui.toolbar.hidden = !page || page.cropping;
    if (current !== page || page?.cropping) {
      current = page; selected = -1; mode = 'select'; gesture = null; pendingSignature = null;
    }
    if (current) current.annotations ??= [];
    inspect();
  }

  function update() { inspect(); ui.redraw(); }
  function choose(tool) {
    if (tool === 'signature') { openSignature(); return; }
    mode = tool; selected = -1; gesture = null; pendingSignature = null;
    update();
  }

  function add(item) {
    snapshot();
    current.annotations.push(item);
    selected = current.annotations.length-1;
  }

  function point(event,canvas) {
    const rect = canvas.getBoundingClientRect();
    return [limit((event.clientX-rect.left)/rect.width),limit((event.clientY-rect.top)/rect.height)];
  }

  function shifted(item,dx,dy) {
    const b = bounds(item);
    dx = limit(dx,-b.x,1-b.x-b.w); dy = limit(dy,-b.y,1-b.y-b.h);
    if (item.strokes) return {...item,strokes:item.strokes.map(stroke => stroke.map(([x,y]) => [x+dx,y+dy]))};
    return {...item,x:item.x+dx,y:item.y+dy};
  }

  function place(pos) {
    const [x,y] = pos;
    const aspect = ui.canvas.width/ui.canvas.height;
    if (mode === 'signature' && pendingSignature) {
      const box = bounds(pendingSignature);
      const ratio = aspect*Math.max(.012,box.h)/(3*Math.max(.012,box.w));
      const w = Math.min(.36,.24/ratio), h = w*ratio;
      const left = limit(x,0,1-w), top = limit(y,0,1-h);
      add({type:'signature',width:.0033,strokes:pendingSignature.strokes.map(stroke => stroke.map(([px,py]) =>
        [left+(px-box.x)*w/Math.max(.012,box.w),top+(py-box.y)*h/Math.max(.012,box.h)]))});
      pendingSignature = null;
    } else if (mode === 'text' || mode === 'field') {
      const w = .34, h = limit(.046*Math.min(1,aspect),.012,.08);
      const label = mode === 'field' ? 'Field '+(1+list().filter(mark => mark.type === 'field').length) : '';
      add({type:mode,x:limit(x,0,1-w),y:limit(y,0,1-h),w,h,label,text:'',size:.026,turn:0});
    } else return;
    mode = 'select';
    update();
    if (!list()[selected].strokes) byId('value').focus({preventScroll:false});
  }

  function hit(x,y) {
    const rect = ui.canvas.getBoundingClientRect(), tx = 8/rect.width, ty = 8/rect.height;
    return list().findLastIndex(item => {
      const b = bounds(item);
      return x >= b.x-tx && x <= b.x+b.w+tx && y >= b.y-ty && y <= b.y+b.h+ty;
    });
  }

  function pointerDown(event) {
    if (!current || current.cropping || gesture || event.button !== 0) return;
    const pos = point(event,ui.canvas);
    if (['text','field','signature'].includes(mode)) { place(pos); return; }
    if (mode === 'ink') {
      add({type:'ink',width:.0035,strokes:[[pos]]});
      gesture = {id:event.pointerId,mode};
    } else {
      selected = hit(...pos);
      if (selected >= 0) gesture = {id:event.pointerId,mode:'move',pos,item:clone(list()[selected]),moved:false};
    }
    if (gesture) ui.canvas.setPointerCapture(event.pointerId);
    update();
  }

  function pointerMove(event) {
    if (!gesture || gesture.id !== event.pointerId || !current) return;
    const pos = point(event,ui.canvas);
    if (gesture.mode === 'ink') {
      const stroke = list()[selected].strokes[0];
      if (stroke.length < 4096) stroke.push(pos);
    } else {
      const dx = pos[0]-gesture.pos[0], dy = pos[1]-gesture.pos[1];
      if (!gesture.moved && Math.hypot(dx,dy) < .002) return;
      if (!gesture.moved) { snapshot(); gesture.moved = true; }
      current.annotations[selected] = shifted(gesture.item,dx,dy);
    }
    ui.redraw();
  }

  function remove() {
    if (selected < 0) return;
    snapshot(); current.annotations.splice(selected,1); selected = -1; update();
  }
  function undo() {
    const previous = histories.get(current)?.pop();
    if (previous) { current.annotations = previous; selected = -1; update(); }
  }

  function rotate(page) {
    if (!page?.annotations?.length) return;
    // Undo history belongs to the preceding coordinate system.
    histories.delete(page);
    for (const item of page.annotations) {
      if (item.strokes) item.strokes = item.strokes.map(stroke => stroke.map(([x,y]) => [1-y,x]));
      else {
        [item.x,item.y,item.w,item.h] = [1-item.y-item.h,item.x,item.h,item.w];
        item.turn = ((item.turn || 0)+1)%4;
      }
    }
    if (ui) inspect();
  }

  let signatureStrokes = [], penId = null;
  function showPad() {
    const pad = byId('pad'), ctx = pad.getContext('2d');
    ctx.clearRect(0,0,pad.width,pad.height);
    paintItem(ctx,{type:'signature',width:.013,strokes:signatureStrokes},pad.width,pad.height,false);
    byId('place-signature').disabled = !signatureStrokes.length;
  }
  function openSignature() {
    signatureStrokes = []; penId = null; showPad();
    byId('signature-dialog').showModal();
  }

  function init(options) {
    ui = options;
    ui.toolbar.classList.add('pe-toolbar');
    ui.toolbar.innerHTML = `<div class="pe-heading"><h3>PDF editor</h3><button type="button" id="pe-undo">Undo edit</button></div>
      <div class="pe-tools" role="group" aria-label="Annotation tools"></div>
      <p id="pe-hint"></p><select id="pe-items" aria-label="Select annotation"></select>
      <div id="pe-inspector" hidden><label id="pe-name-label">Field name<input id="pe-name" maxlength="80"></label>
      <label id="pe-value-label"><span id="pe-value-caption">Text</span><input id="pe-value" maxlength="1000"></label>
      <label id="pe-size-label">Text size<input id="pe-size" type="range" min="8" max="90" step="1"></label>
      <label id="pe-width-label">Mark width<input id="pe-width" type="range" min="3" max="100" step="1"></label>
      <button type="button" id="pe-remove">Remove mark</button></div>
      <dialog id="pe-signature-dialog" aria-labelledby="pe-dialog-title"><div class="pe-dialog-inner"><h3 id="pe-dialog-title">Draw your signature</h3>
      <canvas id="pe-pad" width="960" height="320" aria-label="Signature drawing pad"></canvas>
      <div class="pe-dialog-actions"><button id="pe-clear-pad">Clear</button><button id="pe-cancel">Cancel</button>
      <button class="primary" id="pe-place-signature">Place signature</button></div></div></dialog>`;
    const toolRow = ui.toolbar.querySelector('.pe-tools');
    for (const [tool,name] of Object.entries(names)) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = name; btn.dataset.peTool = tool;
      btn.addEventListener('click',() => choose(tool));
      toolRow.append(btn);
    }
    ui.canvas.tabIndex = 0;
    ui.canvas.addEventListener('pointerdown',pointerDown);
    ui.canvas.addEventListener('pointermove',pointerMove);
    ui.canvas.addEventListener('lostpointercapture',() => { gesture = null; if (ui) inspect(); });
    ui.canvas.addEventListener('keydown',event => {
      if (!current || current.cropping) return;
      if (event.key === 'Enter') { event.preventDefault(); place([.33,.45]); return; }
      if (event.key === 'Escape') { choose('select'); return; }
      if (selected < 0) return;
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); remove(); return; }
      const offsets = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
      const direction = offsets[event.key];
      if (!direction) return;
      event.preventDefault(); snapshot();
      const step = event.shiftKey ? .02 : .003;
      current.annotations[selected] = shifted(list()[selected],direction[0]*step,direction[1]*step);
      update();
    });
    byId('items').addEventListener('change',event => {
      selected = event.target.value === '' ? -1 : Number(event.target.value); mode = 'select'; update();
    });
    for (const [id,key] of [['value','text'],['name','label'],['size','size']]) {
      const control = byId(id);
      let changed = false;
      control.addEventListener('blur',() => { changed = false; });
      control.addEventListener('input',() => {
        if (selected < 0) return;
        if (!changed) { snapshot(); changed = true; }
        const mark = list()[selected];
        mark[key] = key === 'size' ? Number(control.value)/1000 : control.value;
        if (key === 'size') {
          const unit = Math.min(ui.canvas.width,ui.canvas.height);
          if (mark.turn % 2) {
            mark.w = limit(mark.size*1.7*unit/ui.canvas.width,.01,1);
            mark.x = limit(mark.x,0,1-mark.w);
          } else {
            mark.h = limit(mark.size*1.7*unit/ui.canvas.height,.005,1);
            mark.y = limit(mark.y,0,1-mark.h);
          }
        }
        const picker = byId('items');
        picker.options[selected+1].text = (selected+1)+'. '+names[mark.type]+' · '+(mark.type === 'field' ? mark.label : mark.text).slice(0,30);
        byId('undo').disabled = false;
        ui.redraw();
      });
    }
    const widthControl = byId('width');
    let initialWidthMark = null;
    widthControl.addEventListener('input',() => {
      if (selected < 0) return;
      if (!initialWidthMark) { snapshot(); initialWidthMark = clone(list()[selected]); }
      const item = initialWidthMark, b = bounds(item);
      const width = Number(widthControl.value)/100;
      if (item.strokes) {
        const factor = Math.min(width/Math.max(.001,b.w),1/Math.max(.001,b.h));
        const x = Math.min(b.x,1-b.w*factor), y = Math.min(b.y,1-b.h*factor);
        current.annotations[selected] = {...item,width:limit(item.width*factor,.0008,.05),
          strokes:item.strokes.map(stroke => stroke.map(([px,py]) => [x+(px-b.x)*factor,y+(py-b.y)*factor]))};
      } else {
        current.annotations[selected] = {...item,w:width,x:Math.min(item.x,1-width)};
      }
      byId('undo').disabled = false;
      ui.redraw();
    });
    widthControl.addEventListener('change',() => { initialWidthMark = null; });
    widthControl.addEventListener('blur',() => { initialWidthMark = null; });
    byId('remove').addEventListener('click',remove);
    byId('undo').addEventListener('click',undo);
    const pad = byId('pad'), dialog = byId('signature-dialog');
    pad.addEventListener('pointerdown',event => {
      if (event.button !== 0 || penId !== null || signatureStrokes.length >= 128) return;
      penId = event.pointerId; pad.setPointerCapture(penId);
      signatureStrokes.push([point(event,pad)]); showPad();
    });
    pad.addEventListener('pointermove',event => {
      if (event.pointerId !== penId) return;
      const line = signatureStrokes.at(-1);
      if (line.length < 4096) line.push(point(event,pad));
      showPad();
    });
    pad.addEventListener('lostpointercapture',() => { penId = null; });
    byId('clear-pad').addEventListener('click',() => { signatureStrokes = []; showPad(); });
    byId('cancel').addEventListener('click',() => dialog.close());
    byId('place-signature').addEventListener('click',() => {
      if (!signatureStrokes.length) return;
      pendingSignature = {strokes:signatureStrokes}; mode = 'signature'; selected = -1;
      dialog.close(); update(); ui.canvas.focus();
    });
    refresh();
  }

  function pdfString(value) {
    let hex = 'FEFF';
    for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i).toString(16).padStart(4,'0');
    return '<'+hex+'>';
  }

  async function pdf(pages,rendered,{paper,recognize} = {}) {
    const chunks = [], offsets = [0], encoder = new TextEncoder();
    const pageIds = [], widgetIds = [];
    let length = 0, lastId = 0;
    const reserve = () => ++lastId;
    const ref = id => id+' 0 R';
    const refs = ids => '['+ids.map(ref).join(' ')+']';
    const n = value => Number(value.toFixed(3));
    function push(value) {
      const bytes = typeof value === 'string' ? encoder.encode(value) : value;
      chunks.push(bytes); length += bytes.length;
    }
    function object(id,body,data) {
      offsets[id] = length;
      push(id+' 0 obj\n<< '+body);
      if (data !== undefined) {
        const bytes = typeof data === 'string' ? encoder.encode(data) : data;
        push(' /Length '+bytes.length+' >>\nstream\n'); push(bytes); push('\nendstream');
      } else push(' >>');
      push('\nendobj\n');
    }
    async function image(surface, grayscale) {
      if (grayscale && typeof CompressionStream === 'function') {
        const stride = surface.width;
        const samples = new Uint8Array(stride * surface.height);
        const ctx = surface.getContext('2d');
        // Encode strips to avoid allocating a second full RGBA copy of a phone photo.
        for (let top = 0; top < surface.height; top += 128) {
          const rows = Math.min(128, surface.height - top);
          const {data} = ctx.getImageData(0, top, surface.width, rows);
          for (let y = 0, i = 0; y < rows; y++) {
            const row = (top + y) * stride;
            for (let x = 0; x < surface.width; x++, i += 4) {
              samples[row+x] = data[i];
            }
          }
        }
        const compressed = new Blob([samples]).stream().pipeThrough(new CompressionStream('deflate'));
        const id = reserve();
        object(id,'/Type /XObject /Subtype /Image /Width '+surface.width+' /Height '+surface.height+
          ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',new Uint8Array(await new Response(compressed).arrayBuffer()));
        return id;
      }
      const blob = await new Promise(resolve => surface.toBlob(resolve,'image/jpeg',.97));
      if (!blob) throw new Error('Unable to encode PDF page.');
      const id = reserve();
      object(id,'/Type /XObject /Subtype /Image /Width '+surface.width+' /Height '+surface.height+
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',new Uint8Array(await blob.arrayBuffer()));
      return id;
    }
    push('%PDF-1.7\n');
    const catalog = reserve(), tree = reserve(), font = reserve();
    object(font,'/Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding');
    const measure = document.createElement('canvas').getContext('2d');
    const latin = value => /^[\x20-\x7e\xa0-\xff]*$/.test(value);
    for (const [pageIndex,page] of pages.entries()) {
      const surface = await rendered(page);
      const marks = page.annotations ?? [];
      const pageSize = paper ?? [surface.width,surface.height].map(length=>length*842/Math.max(surface.width,surface.height));
      const [pageWidth,pageHeight] = pageSize.map(n);
      const inset = paper ? 12 : 0;
      const size = Math.min((pageWidth-inset*2)/surface.width,(pageHeight-inset*2)/surface.height);
      const w = n(surface.width*size), h = n(surface.height*size), unit = Math.min(w,h);
      const offsetX = n((pageWidth-w)/2), offsetY = n((pageHeight-h)/2);
      const pageId = reserve(), widgets = [];
      pageIds.push(pageId);
      // Browser fonts supply glyphs outside WinAnsi, including Arabic, CJK, and emoji.
      let background = surface;
      const unicodeNotes = marks.filter(item => item.type === 'text' && !latin(item.text));
      if (unicodeNotes.length) {
        background = Scan.canvas(surface.width,surface.height);
        const ctx = background.getContext('2d');
        ctx.drawImage(surface,0,0); unicodeNotes.forEach(item => paintItem(ctx,item,surface.width,surface.height,false));
      }
      const photo = await image(background, ['bw','receipt','gray'].includes(page.filter) && background === surface);
      if (background !== surface) background.width = background.height = 1;
      const commands = ['q 1 0 0 1 '+offsetX+' '+offsetY+' cm','q '+w+' 0 0 '+h+' 0 0 cm /Paper Do Q'];
      if (recognize) {
        const words = await recognize(surface,pageIndex);
        const sx=w/surface.width, sy=h/surface.height;
        commands.push('q');
        for (const {text,bbox} of words) {
          const {x0,y0,x1,y1} = bbox;
          const fontSize = Math.max(1,(y1-y0)*sy);
          const visibleEncoding = text.replace(/[^\x20-\x7e\xa0-\xff]/g,'?');
          const hex = Array.from(visibleEncoding,c=>c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
          measure.font=fontSize+'px Arial, sans-serif';
          const stretch=100*(x1-x0)*sx/Math.max(.1,measure.measureText(visibleEncoding).width);
          commands.push('/Span << /ActualText '+pdfString(text)+' >> BDC BT /Helv '+n(fontSize)+' Tf 3 Tr '+n(stretch)+' Tz 1 0 0 1 '+n(x0*sx)+' '+n(h-y1*sy)+' Tm <'+hex+'> Tj ET EMC');
        }
        commands.push('Q');
      }
      for (const item of marks) {
        if (item.strokes) {
          commands.push('q '+(item.type === 'signature' ? '.078 .157 .286' : '.086 .239 .345')+' RG '+n(unit*item.width)+' w 1 J 1 j');
          for (const stroke of item.strokes) {
            const [first,...rest] = stroke;
            commands.push(n(first[0]*w)+' '+n(h-first[1]*h)+' m');
            if (!rest.length) commands.push(n(first[0]*w+.001)+' '+n(h-first[1]*h)+' l');
            for (const [x,y] of rest) commands.push(n(x*w)+' '+n(h-y*h)+' l');
            commands.push('S');
          }
          commands.push('Q');
          continue;
        }
        const turn = item.turn || 0;
        const rw = turn%2 ? item.h*h : item.w*w, rh = turn%2 ? item.w*w : item.h*h;
        let fontSize = Math.min(unit*item.size,rh*.79);
        if (item.type === 'text') {
          if (!item.text || !latin(item.text)) continue;
          measure.font = fontSize+'px Arial, sans-serif';
          fontSize *= Math.min(1,rw/Math.max(.001,measure.measureText(item.text).width));
          const cos = Math.round(Math.cos(turn*Math.PI/2)), sin = Math.round(Math.sin(turn*Math.PI/2));
          const left = -rw/2, baseline = fontSize*.34;
          const x = (item.x+item.w/2)*w+cos*left-sin*baseline;
          const y = (item.y+item.h/2)*h+sin*left+cos*baseline;
          const hex = Array.from(item.text,c => c.charCodeAt(0).toString(16).padStart(2,'0')).join('');
          commands.push('BT /Helv '+n(fontSize)+' Tf .09 .17 .22 rg '+[cos,-sin,sin,cos,n(x),n(h-y)].join(' ')+' Tm <'+hex+'> Tj ET');
          continue;
        }
        // The normal appearance is self-contained, including Unicode default values.
        // Each field remains a live AcroForm text widget in standard PDF viewers.
        const fw = item.w*w, fh = item.h*h;
        const rasterScale = Math.min(3,1600/Math.max(fw,fh));
        const raster = Scan.canvas(Math.max(1,Math.round(fw*rasterScale)),Math.max(1,Math.round(fh*rasterScale)));
        const rc = raster.getContext('2d');
        rc.fillStyle = '#f5f9fe'; rc.fillRect(0,0,raster.width,raster.height);
        rc.scale(raster.width/fw,raster.height/fh); rc.translate(-item.x*w,-item.y*h);
        paintItem(rc,item,w,h,false);
        const graphic = await image(raster);
        const appearance = reserve(), widget = reserve();
        object(appearance,'/Type /XObject /Subtype /Form /BBox [0 0 '+n(fw)+' '+n(fh)+'] /Resources << /XObject << /Field '+ref(graphic)+' >> >>',
          'q '+n(fw)+' 0 0 '+n(fh)+' 0 0 cm /Field Do Q');
        const rect = [offsetX+item.x*w,offsetY+h-(item.y+item.h)*h,offsetX+(item.x+item.w)*w,offsetY+h-item.y*h].map(n).join(' ');
        const label = item.label || 'Field';
        const key = label.replaceAll('.',' ')+' '+(pageIndex+1)+'-'+(widgets.length+1);
        object(widget,'/Type /Annot /Subtype /Widget /FT /Tx /F 4 /P '+ref(pageId)+' /Rect ['+rect+'] /T '+pdfString(key)+
          ' /TU '+pdfString(label)+' /V '+pdfString(item.text)+' /DV '+pdfString(item.text)+' /DA (/Helv 0 Tf 0.09 0.17 0.22 rg)'+
          ' /MK << /R '+((4-turn)%4*90)+' /BG [0.96 0.98 1] /BC [0.29 0.44 0.55] >> /BS << /W 1 /S /U >> /AP << /N '+ref(appearance)+' >>');
        widgets.push(widget); widgetIds.push(widget);
      }
      const content = reserve();
      object(content,'',commands.concat('Q').join('\n'));
      object(pageId,'/Type /Page /Parent '+ref(tree)+' /MediaBox [0 0 '+pageWidth+' '+pageHeight+'] /Resources << /XObject << /Paper '+ref(photo)+
        ' >> /Font << /Helv '+ref(font)+' >> >> /Contents '+ref(content)+' /Annots '+refs(widgets));
    }
    let form = '';
    if (widgetIds.length) {
      const acro = reserve();
      object(acro,'/Fields '+refs(widgetIds)+' /DR << /Font << /Helv '+ref(font)+' >> >> /DA (/Helv 0 Tf 0 g)');
      form = ' /AcroForm '+ref(acro);
    }
    object(tree,'/Type /Pages /Count '+pageIds.length+' /Kids '+refs(pageIds));
    object(catalog,'/Type /Catalog /Pages '+ref(tree)+form);
    const start = length;
    push('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
    for (const offset of offsets.slice(1)) push(String(offset).padStart(10,'0')+' 00000 n \n');
    push('trailer\n<< /Size '+offsets.length+' /Root '+ref(catalog)+' >>\nstartxref\n'+start+'\n%%EOF\n');
    return new Blob(chunks,{type:'application/pdf'});
  }

  return {init,refresh,draw,rotate,sanitize,hasAnnotations:page => Boolean(page?.annotations?.length),isActive:() => Boolean(current && !current.cropping),pdf};
})();
