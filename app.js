const $ = (id) => document.getElementById(id);
const state = {pages: [], selected: null, busy: false, stream: null, cameraAttempt: 0, detail: false, mode: 'scan'};
const previewLimit = Processing.previewLimit;
const view = $('view');
const context = view.getContext('2d');
let statusTimer;
function status(message = '') {
  clearTimeout(statusTimer);
  $('status').textContent = message;
  if (!state.busy) statusTimer = setTimeout(()=>{ $('status').textContent = ''; }, message.length > 50 ? 5000 : 1800);
}
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const labels = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

function pageFromImage(source, name, points = Scan.box()) {
  return {source, name, points, mids: Scan.edgeMidpoints(points), cropping: false, filter: 'pro', rotation: 0, annotations: [], showCurves: true};
}

async function detectCrop(source) {
  const reduced = copyImage(source,source.width,source.height,480);
  const crop = await Processing.process(reduced,{detect:true});
  if (crop) Scan.remember(source,crop);
  return crop || null;
}

async function newPage(source, name, file) {
  const crop = await detectCrop(source);
  const page = pageFromImage(source, name, crop?.points ?? Scan.box());
  page.photoSize = {width:source.width,height:source.height};
  page.cropping = !crop || crop.review;
  page.autoCrop = Boolean(crop);
  if (crop) page.mids = crop.mids;
  page.detectedCrop = crop;
  if (crop?.receipt) page.filter = 'receipt';
  if (file) compactPhoto(page,file);
  return page;
}

// Holding a decoded 12 MP RGBA canvas costs 48 MB per page. Keep the original
// file and a working preview for large photos, decoding only on full renders.
// Camera frames have no backing file. Archive them losslessly off the active page.
function compactPhoto(page, file) {
  const source = page.source;
  if (Math.max(source.width,source.height) <= previewLimit) return;
  const small = page.previewSource || copyImage(source,source.width,source.height,previewLimit);
  page.source = small;
  page.originalFile = file;
}
function originalView(page) {
  if (!page.originalView) {
    const entry = {};
    entry.promise = loadImage(page.originalFile).then(image => entry.image = image);
    page.originalView = entry;
  }
  return page.originalView;
}

function renderOptions(page) {
  return {points:page.points, mids:page.mids, automatic:!!page.autoCrop,
    receipt:!!page.autoCrop && !!page.detectedCrop?.receipt, digital:page.digital && !page.autoCrop,
    photo:!!page.photoSize, flatten:page.flatten !== false, angle:page.fineAngle || 0, filter:page.filter, rotation:page.rotation, strength:page.inkStrength};
}

// One preview and one export render at most. Ignore late results from a previous
// filter, crop or page, and never use the reduced preview in a PDF.
function renderPage(page, full) {
  const options = renderOptions(page);
  const key = JSON.stringify(options);
  const slot = full ? 'fullRender' : 'preview';
  if (page.fullRender?.key === key) return page.fullRender;
  if (page[slot]?.key === key) return page[slot];
  const entry = {key};
  page[slot] = entry;
  const source = page.source;
  const original = full || Math.max(source.width,source.height) <= previewLimit;
  const input = original ? source : (page.previewSource ??= copyImage(source,source.width,source.height,previewLimit));
  const unchanged = options.digital && !options.angle && !options.rotation && options.filter === 'color'
    && !page.customCrop;
  if (unchanged && !(full && page.originalFile)) entry.image = input;
  const render = image => unchanged ? image : Processing.process(image,options);
  entry.promise = (full && page.originalFile ? loadImage(page.originalFile) : Promise.resolve(input))
    .then(render).then(image => entry.image = image);
  return entry;
}

async function rendered(page) {
  const result = await renderPage(page,true).promise;
  releaseBuffers(page);
  return result;
}

function releaseBuffers(page) {
  if (!page || page === state.selected) return;
  page.originalView = page.fullRender = page.preview = page.previewSource = null;
  if (!page.originalFile && !page.archiving && !page.digital && state.pages.includes(page)
      && page.source.width*page.source.height > 2500000) {
    page.archiving = true;
    page.source.toBlob(file=>{
      page.archiving = false;
      if (file && page !== state.selected && state.pages.includes(page)) compactPhoto(page,file);
    },'image/png');
  }
}

function setBusy(busy) {
  state.busy = busy;
  document.body.classList.toggle('busy',busy);
  for (const id of ['page-head','pages','edit-controls','editor','viewbar','open-project','tool-grid','nav-tools','mobile-dock']) $(id).inert = busy;
  if (!busy) {
    const text = $('status').textContent;
    status(/^Added \d+ pages?\.$|^Sample opened|^Camera photo added|^PDF ready/.test(text) ? '' : text);
  }
  for (const id of ['upload','camera','live-camera','demo','add','more-camera','phone-camera','more-phone']) $(id).disabled = busy;
  $('download').disabled = busy || state.pages.length === 0;
  $('rebuild').disabled = busy || state.pages.length === 0;
  $('share').disabled = busy || state.pages.length === 0;
  $('drop').setAttribute('aria-busy', String(busy));
}

function showPage(page) {
  const previous = state.selected;
  state.compare = false;
  document.body.classList.remove('tools-only');
  $('return-bar').hidden = true;
  $('nav-scan').setAttribute('aria-pressed','true');
  $('nav-tools').setAttribute('aria-pressed','false');
  if (page !== previous || page?.cropping) state.detail = false;
  state.selected = page;
  releaseBuffers(previous);
  document.body.classList.toggle('has-pages', Boolean(page));
  $('viewbar').hidden = !page || page.cropping;
  $('compare').setAttribute('aria-pressed','false');
  $('compare').hidden = !page || state.mode === 'edit';
  $('apply-look').hidden = state.pages.length < 2;
  $('editor').classList.remove('comparing');
  $('zoom').hidden = Boolean(page?.cropping);
  $('empty').hidden = Boolean(page);
  $('editor').hidden = $('edit-controls').hidden = !page;
  $('workspace-title').textContent = page ? `Page ${state.pages.indexOf(page) + 1}` : 'Workspace';
  $('workspace-detail').textContent = !page ? 'Ready to capture' : page.cropping ? 'Review page edges' : page.detectedCrop?.receipt && page.autoCrop ? 'Receipt detected' : page.autoCrop ? 'Auto-cropped' : 'Preview';
  $('crop-controls').hidden = !page?.cropping;
  $('scan-controls').hidden = !page || page.cropping;
  $('handles').hidden = !page?.cropping;
  $('crop-overlay').hidden = !page?.cropping;
  $('crop-lens').hidden = true;
  if (page?.cropping) syncCropTools(page);
  syncMode();
  if (page) {
    for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === page.filter));
    paint();
  }
  updatePages();
  if (page !== previous) window.scrollTo(0,0);
  if (page) $('dock-pages').innerHTML = icon('layers-2')+'Pages ('+state.pages.length+')';
}

function paint() {
  const page = state.selected;
  if (!page || document.body.classList.contains('tools-only')) return;
  const raw = page.cropping || state.compare;
  // Place and display marks against the exact geometry used during export.
  const exact = state.detail || state.mode === 'edit' || PaperEditor.hasAnnotations(page);
  const inspecting = state.compare && state.detail && page.originalFile;
  if (!inspecting) page.originalView = null;
  const entry = inspecting ? originalView(page) : raw ? null : renderPage(page,exact);
  const image = entry ? entry.image : page.source;
  $('editor').classList.toggle('processing',!image);
  $('canvas-wrap').inert = !image;
  $('editor').classList.toggle('comparing',!!state.compare);
  $('compare').setAttribute('aria-pressed',String(!!state.compare));
  if (!image) {
    $('resolution').textContent = 'Processing…';
    if (!entry.waiting) {
      entry.waiting = true;
      entry.promise.then(()=>{
        if (state.selected === page && [page.fullRender,page.preview,page.originalView].includes(entry)) paint();
      }).catch(()=>{
        if (state.selected !== page || ![page.preview,page.fullRender,page.originalView].includes(entry)) return;
        $('editor').classList.remove('processing');
        status('Could not process this scan. Try a smaller photo or use Color.');
      });
    }
    return;
  }
  const stage = $('editor');
  const dpi = Math.min(3, window.devicePixelRatio || 1);
  const maxHeight = Math.max(265, Math.min(720, window.innerHeight * (window.innerWidth < 780 ? .56 : .62)));
  const fit = Math.min(1, maxHeight / image.height, Math.max(1, stage.clientWidth - (page.cropping ? 48 : 32)) / image.width);
  // Detail mode shows a source pixel at least once per device pixel.
  const scale = state.detail ? Math.max(fit, 1 / dpi) : fit;
  const cssWidth = Math.max(1, Math.round(image.width * scale)), cssHeight = Math.max(1, Math.round(image.height * scale));
  const width = Math.max(1, Math.round(cssWidth * dpi)), height = Math.max(1, Math.round(cssHeight * dpi));
  stage.classList.toggle('detail', state.detail);
  $('zoom').innerHTML = state.detail ? icon('zoom-out')+'Fit page' : icon('zoom-in')+'Zoom';
  $('compare').innerHTML = icon('flip-horizontal-2') + (state.compare ? 'Show scan' : 'Original');
  $('zoom').setAttribute('aria-pressed', String(state.detail));
  const previewLabel = image.tableAligned ? 'Table aligned' : 'Scan preview';
  $('resolution').textContent = state.compare ? 'Original photo' : !state.detail ? previewLabel : image.width.toLocaleString() + ' × ' + image.height.toLocaleString() + ' px';
  if (view.width !== width || view.height !== height) { view.width = width; view.height = height; }
  view.style.width = cssWidth + 'px';
  view.style.height = cssHeight + 'px';
  $('canvas-wrap').style.width = cssWidth + 'px';
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, 0, 0, width, height);
  if (state.compare) return;
  if (entry && page.thumbnail && !page.thumbnail.rendered.has(image)) drawThumb(page.thumbnail,image);
  if (!page.cropping) { PaperEditor.draw(context, page); return; }
  const overlay = $('crop-overlay');
  if (overlay.width !== width || overlay.height !== height) { overlay.width = width; overlay.height = height; }
  paintCrop(page);
}

function paintCrop(page, index) {
  const overlay = $('crop-overlay');
  const {width,height} = overlay, context = overlay.getContext('2d');
  context.clearRect(0,0,width,height);
  function outline() {
    context.moveTo(page.points[0][0]*width, page.points[0][1]*height);
    page.points.forEach(([x,y], i) => {
      const [nx,ny] = page.points[(i+1)%4];
      const [mx,my] = page.mids[i];
      context.quadraticCurveTo((2*mx-(x+nx)/2)*width, (2*my-(y+ny)/2)*height, nx*width, ny*height);
    });
    context.closePath();
  }
  context.beginPath();
  context.rect(0, 0, width, height);
  outline();
  context.fillStyle = '#07170da8';
  context.fill('evenodd');
  context.beginPath();
  outline();
  context.lineWidth = Math.min(3,window.devicePixelRatio || 1)*2;
  context.strokeStyle = '#82fff1';
  context.stroke();
  [...page.points, ...page.mids].forEach(([x,y], i) => {
    const handle = $('handles').children[i];
    handle.style.left = x*100 + '%';
    handle.style.top = y*100 + '%';
    if (i >= 4) handle.classList.toggle('pinned',Boolean(page.pinned?.[i-4]));
  });
  if (index === undefined) return;
  const lens = $('crop-lens'), ctx = lens.getContext('2d');
  const [x,y] = [...page.points,...page.mids][index];
  const source = page.source, size = Math.min(source.width,source.height)*.105;
  const ratio = lens.width/size, center = lens.width/2;
  lens.classList.toggle('right',x<.5);
  lens.classList.toggle('bottom',y<.5);
  lens.hidden = false;
  ctx.fillStyle = '#273c35';
  ctx.fillRect(0,0,lens.width,lens.height);
  // Keep the crosshair on the selected point even when it is at the image boundary.
  const left = x*source.width - size/2, top = y*source.height - size/2;
  const sx = Math.max(0,left), sy = Math.max(0,top);
  const sw = Math.min(source.width,left+size)-sx, sh = Math.min(source.height,top+size)-sy;
  if (sw>0 && sh>0) ctx.drawImage(source,sx,sy,sw,sh,(sx-left)*ratio,(sy-top)*ratio,sw*ratio,sh*ratio);
  ctx.strokeStyle = '#234a38';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(center-18,center);
  ctx.lineTo(center+18,center);
  ctx.moveTo(center,center-18);
  ctx.lineTo(center,center+18);
  ctx.stroke();
  ctx.strokeStyle = '#82fff1';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawThumb(thumb,image) {
  const factor = Math.min(68/image.width,82/image.height);
  const ctx=thumb.getContext('2d');
  ctx.clearRect(0,0,68,82);
  ctx.drawImage(image,(68-image.width*factor)/2,(82-image.height*factor)/2,image.width*factor,image.height*factor);
  thumb.rendered = new WeakSet([image]);
}
function updatePages() {
  const list = $('pages');
  list.replaceChildren();
  $('import-note').hidden = !state.pages.some(page=>page.importedPdf);
  $('count').textContent = state.pages.length + (state.pages.length === 1 ? ' page' : ' pages');
  $('rebuild').disabled = state.busy || !state.pages.length;
  $('share').disabled = state.busy || !state.pages.length;
  $('no-pages').hidden = state.pages.length > 0;
  $('add-controls').hidden = state.pages.length === 0;
  $('download').disabled = state.busy || state.pages.length === 0;
  state.pages.forEach((page, index) => {
    const row = document.createElement('li');
    row.className = `page-row${page === state.selected ? ' selected' : ''}`;
    const button = (text, label, className, handler) => {
      const control = document.createElement('button');
      control.className = className;
      if (label) {
        control.innerHTML = icon(text === '×' ? 'trash-2' : text === '↑' ? 'arrow-up' : 'arrow-down');
        control.title = label;
      } else control.textContent = text;
      if (label) control.setAttribute('aria-label', label);
      control.addEventListener('click', handler);
      row.append(control);
      return control;
    };
    const select = button(`${index + 1}. ${page.name}`, null, 'page-select', () => {
      showPage(page);
      list.children[index]?.firstElementChild.focus({preventScroll:true});
    });
    const thumb = Scan.canvas(68,82);
    page.thumbnail = thumb;
    drawThumb(thumb,page.preview?.image || page.source);
    select.prepend(thumb);
    if (page.cropping) {
      row.classList.add('review');
      select.lastChild.textContent = 'Check edges · '+ (index+1);
    }
    if (page === state.selected) select.setAttribute('aria-current','true');
    for (const [delta, direction, symbol] of [[-1,'earlier','↑'],[1,'later','↓']]) {
      const target = index + delta;
      button(symbol, `Move page ${index + 1} ${direction}`, 'page-action', () => {
        state.pages.splice(index, 1);
        state.pages.splice(target, 0, page);
        showPage(state.selected);
        list.children[target]?.firstElementChild.focus();
      }).disabled = target < 0 || target >= state.pages.length;
    }
    button('×', `Remove page ${index + 1}`, 'page-action', () => {
      state.pages.splice(index, 1);
      if (!state.pages.length) resetSettings();
      showPage(page === state.selected ? state.pages[Math.min(index,state.pages.length - 1)] ?? null : state.selected);
      (list.children[Math.min(index,state.pages.length - 1)]?.firstElementChild ?? $('upload')).focus();
    });
    list.append(row);
  });
}

function copyImage(image, width, height, maxSide = 4608) {
  if (!width || !height) throw new Error('The image is empty.');
  const scale = Math.min(1,maxSide/Math.max(width,height),Math.sqrt(14_000_000/(width*height)));
  const surface = Scan.canvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
  const ctx = Scan.pixels(surface);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,surface.width,surface.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image,0,0,surface.width,surface.height);
  return surface;
}

async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return copyImage(image,image.naturalWidth,image.naturalHeight);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function append(pages) {
  if (!pages.length) return;
  state.pages.push(...pages);
  showPage(pages[0]);
}

async function importPdf(file, name) {
  const reader = await import('./pdf-reader/pdf.mjs');
  reader.GlobalWorkerOptions.workerSrc = new URL('pdf-reader/pdf.worker.mjs',location.href).href;
  const task = reader.getDocument({data:new Uint8Array(await file.arrayBuffer()),isEvalSupported:false,enableXfa:false});
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 32) throw new Error('Import up to 32 PDF pages at a time.');
    const pages = [];
    for (let i=1; i<=pdf.numPages; i++) {
      status(`Opening PDF page ${i} of ${pdf.numPages}…`);
      const sheet = await pdf.getPage(i);
      const base = sheet.getViewport({scale:1});
      const scale = Math.min(300/72,4608/Math.max(base.width,base.height),Math.sqrt(80_000_000/(pdf.numPages*base.width*base.height)));
      const viewport = sheet.getViewport({scale});
      const image = Scan.canvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
      await sheet.render({canvasContext:Scan.pixels(image),viewport}).promise;
      const page = pageFromImage(image,`${name} · ${i}`);
      page.digital = page.importedPdf = true;
      page.filter = 'color';
      pages.push(page);
      sheet.cleanup();
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

async function importFiles(files, action = '') {
  if (!files.length || state.busy) return;
  setBusy(true);
  status('Opening documents…');
  const added = [], rejected = [];
  const starting = !state.pages.length;
  let firstName;
  try {
    for (const file of files) {
      try {
        const name=file.name.replace(/\.[^.]+$/, '') || file.name;
        if (file.type==='application/pdf' || /\.pdf$/i.test(file.name)) added.push(...await importPdf(file,name));
        else {
          status('Finding page edges…');
          const image = await loadImage(file);
          const page = await newPage(image,name,file);
          if (action==='capture') {
            try {
              page.captureQuality = FocusGuide.measure(image);
            } catch { /* A focus reading is optional for imported photos. */ }
          }
          added.push(page);
        }
        firstName ??= name;
      }
      catch (error) { rejected.push(file.name + (error.message?.startsWith('Import up to') ? ' ('+error.message+')' : '')); }
    }
    if (added.length) {
      if (starting) $('filename').value = firstName.slice(0,100) || 'Paperlift scan';
      state.mode = action === 'edit' ? 'edit' : 'scan';
      if (action === 'ocr') $('searchable').checked = true;
      append(added);
      if (action === 'crop' && !added[0].cropping) $('recrop').click();
    }
    const summary = added.length ? (added[0].cropping ? 'Review the page edges, then apply the crop.' : `Added ${added.length} ${added.length === 1 ? 'page' : 'pages'}.`) : '';
    status([summary, rejected.length ? `Could not open ${rejected.join(', ')}.` : ''].filter(Boolean).join(' '));
  } finally { setBusy(false); }
}

const cropSnapshot = page => ({customCrop:page.customCrop,points:page.points,mids:page.mids,autoCrop:page.autoCrop,pinned:page.pinned});
function syncCropTools(page) {
  $('undo-crop').disabled = !page.cropHistory?.length;
  $('cancel-crop').hidden = !page.cropBefore;
  $('curve-crop').setAttribute('aria-pressed',String(Boolean(page.showCurves)));
  $('crop-hint').textContent = page.detectedCrop?.review && page.autoCrop
    ? 'Print may run past the crop. Check both ends and drag the handles out to include all the text.'
    : page.showCurves ? 'Drag a square onto the curved edge. It stays there when you move a corner.'
    : 'Drag the four corners onto the paper. A close-up appears while you drag.';
  for (const handle of $('handles').querySelectorAll('.mid')) handle.hidden = !page.showCurves;
}

function rememberCrop(page) {
  page.cropHistory ??= [];
  page.cropHistory.push(cropSnapshot(page));
  if (page.cropHistory.length > 20) page.cropHistory.shift();
  $('undo-crop').disabled = false;
}

function setPoints(page, points, mids = Scan.edgeMidpoints(points), autoCrop = false, pinned = []) {
  if (!Scan.valid(points)) return;
  page.points = points;
  page.autoCrop = autoCrop;
  page.mids = mids;
  page.pinned = pinned;
  page.customCrop = true;
}

[...labels.map(label => label + ' corner'), 'Top edge', 'Right edge', 'Bottom edge', 'Left edge'].forEach((label, index) => {
  const handle = document.createElement('button');
  handle.className = index < 4 ? 'handle' : 'handle mid';
  handle.setAttribute('aria-label', `${label} crop handle. Use arrow keys to move.`);
  $('handles').append(handle);
  let drag = null, rect, offset, pending, frame = 0, dragPage;
  function move(x, y) {
    const page = state.selected;
    if (!page?.cropping) return;
    const position = [Scan.clamp(x,0,1), Scan.clamp(y,0,1)];
    if (index < 4) {
      const points = page.points.slice();
      points[index] = position;
      if (!Scan.valid(points)) return;
      const oldNeutral = Scan.edgeMidpoints(page.points);
      const newNeutral = Scan.edgeMidpoints(points);
      const {width,height} = page.source;
      const distance = (a,b)=>Math.hypot((a[0]-b[0])*width,(a[1]-b[1])*height);
      if (page.pinned?.some((pinned,side)=>pinned &&
        distance(page.mids[side],newNeutral[side]) > .3*distance(points[side],points[(side+1)%4]))) return;
      const mids = newNeutral.map((pair, side) => page.pinned?.[side] ? page.mids[side] :
        pair.map((value, axis) => Scan.clamp(value + page.mids[side][axis] - oldNeutral[side][axis], 0, 1)));
      setPoints(page, points, mids, false, page.pinned);
    } else {
      const mids = page.mids.slice();
      const side = index - 4, neutral = Scan.edgeMidpoints(page.points)[side];
      const [ax,ay] = page.points[side], [bx,by] = page.points[(side+1)%4];
      const w = page.source.width, h = page.source.height;
      const distance = Math.hypot((position[0]-neutral[0])*w,(position[1]-neutral[1])*h);
      const limit = Math.hypot((bx-ax)*w,(by-ay)*h)*.2;
      const scale = distance>limit ? limit/distance : 1;
      mids[side] = neutral.map((value,axis)=>value+(position[axis]-value)*scale);
      const pinned = [...(page.pinned ?? [])];
      pinned[side] = true;
      setPoints(page, page.points, mids,false,pinned);
    }
  }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag !== null || !state.selected?.cropping) return;
    event.preventDefault();
    drag = event.pointerId;
    dragPage = state.selected;
    rect = view.getBoundingClientRect();
    const [x,y] = [...dragPage.points,...dragPage.mids][index];
    offset = [x-(event.clientX-rect.left)/rect.width,y-(event.clientY-rect.top)/rect.height];
    pending = null;
    rememberCrop(dragPage);
    handle.setPointerCapture(drag);
    paintCrop(dragPage,index);
  });
  function flush() {
    frame = 0;
    if (!pending || state.selected !== dragPage || !dragPage.cropping) return;
    move(...pending);
    pending = null;
    paintCrop(dragPage,index);
  }
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== drag) return;
    pending = [(event.clientX-rect.left)/rect.width+offset[0],(event.clientY-rect.top)/rect.height+offset[1]];
    if (!frame) frame = requestAnimationFrame(flush);
  });
  handle.addEventListener('lostpointercapture', () => {
    if (frame) cancelAnimationFrame(frame);
    flush();
    $('crop-lens').hidden = true;
    drag = dragPage = null;
  });
  handle.addEventListener('keydown', event => {
    const steps = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const offset = steps[event.key];
    if (!offset || !state.selected) return;
    event.preventDefault();
    const [x,y] = [...state.selected.points, ...state.selected.mids][index], step = event.shiftKey ? .03 : .008;
    rememberCrop(state.selected);
    move(x+offset[0]*step,y+offset[1]*step);
    paintCrop(state.selected);
  });
});

// Measure the photographed crop before any interpolation. A large output
// canvas does not mean the original camera captured the letters in detail.
function syncPhotoTip(page) {
  const tip = $('source-tip');
  tip.hidden = true;
  if (!page?.photoSize || page.cropping || PaperEditor.hasAnnotations(page)) return;
  const {width,height} = page.photoSize;
  const side = (i,j) => Math.hypot((page.points[i][0]-page.points[j][0])*width,
    (page.points[i][1]-page.points[j][1])*height);
  const across = Math.round((side(0,1)+side(3,2))/2);
  const down = Math.round((side(0,3)+side(1,2))/2);
  const limited = Math.max(across,down)<1150 || Math.min(across,down)<(page.detectedCrop?.receipt ? 490 : 725);
  const soft = page.captureQuality === 'soft' || page.captureQuality === 'dark';
  if (!limited && !soft && !page.priorPhoto) return;
  tip.hidden = false;
  const mobile = $('phone-camera').hidden;
  $('source-note').textContent = soft
    ? 'Small print may be hard to read. Check with Zoom or retake in brighter light.'
    : limited
    ? 'Original crop is '+across+' × '+down+' px. Check small print with Zoom.'
    : 'Photo replaced. Check the new scan before exporting.';
  $('replace-photo').textContent = mobile ? 'Retake' : 'Replace photo';
  $('replace-photo').hidden = !limited && !soft;
  $('restore-photo').hidden = !page.priorPhoto;
}
function swapPhoto(page,replacement) {
  const index = state.pages.indexOf(page);
  if (index<0 || state.selected!==page || PaperEditor.hasAnnotations(page)) return;
  state.pages[index] = replacement;
  showPage(replacement);
}
$('replace-photo').onclick = () => {
  const picker = $('replacement');
  if ($('phone-camera').hidden) picker.setAttribute('capture','environment');
  else picker.removeAttribute('capture');
  picker.click();
};
$('replacement').onchange = async event => {
  const file = event.target.files[0], page = state.selected;
  event.target.value = '';
  if (!file || !page || state.busy || PaperEditor.hasAnnotations(page)) return;
  setBusy(true);
  try {
    const next = await newPage(await loadImage(file),page.name,file);
    // One undo level, with the old page kept intact on cancel or failure.
    next.priorPhoto = page;
    delete page.priorPhoto;
    swapPhoto(page,next);
  } catch {
    status('Could not open this photo. Your previous scan is still here.');
  } finally { setBusy(false); }
};
$('restore-photo').onclick = () => {
  const page = state.selected;
  if (page?.priorPhoto) swapPhoto(page,page.priorPhoto);
};

function pickFiles(action = '') {
  $('files').dataset.action = action;
  $('files').accept = action === 'photos' ? 'image/*' : 'image/*,application/pdf,.pdf';
  $('files').click();
}
for (const id of ['upload','add']) $(id).addEventListener('click', () => pickFiles());
for (const id of ['files','capture']) $(id).addEventListener('change', event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  importFiles(files,id==='capture' ? 'capture' : event.target.dataset.action);
});
for (const type of ['dragenter','dragover']) $('drop').addEventListener(type,event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  $('drop').classList.add('dragging');
});
$('drop').addEventListener('dragleave',event => {
  if (!$('drop').contains(event.relatedTarget)) $('drop').classList.remove('dragging');
});
$('drop').addEventListener('drop',event => {
  event.preventDefault();
  $('drop').classList.remove('dragging');
  importFiles(Array.from(event.dataTransfer.files));
});

$('demo').addEventListener('click', async () => {
  setBusy(true);
  status('Preparing sample…');
  try {
    append([await newPage(studioSample(),'Delivery note')]);
    status('Sample opened. Choose Original to compare.');
  } finally { setBusy(false); }
});
$('compare').addEventListener('click',()=>{
  state.compare = !state.compare;
  paint();
});
$('zoom').addEventListener('click', () => { state.detail = !state.detail; paint(); });

$('detect').addEventListener('click', async () => {
  const page = state.selected;
  if (page.detectedCrop === undefined) page.detectedCrop = await detectCrop(page.source);
  if (page !== state.selected || !page.cropping) return;
  if (!page.detectedCrop) {
    status('Auto crop could not find the page. Drag the corners to set the crop.');
    return;
  }
  rememberCrop(page);
  setPoints(page,page.detectedCrop.points,page.detectedCrop.mids,true);
  paintCrop(page);
  status('Page edges detected.');
});
$('full').addEventListener('click', () => {
  const page = state.selected;
  rememberCrop(page);
  setPoints(page,Scan.box());
  paintCrop(page);
  status('Using the full photo.');
});
$('curve-crop').addEventListener('click',()=>{
  const page = state.selected;
  page.showCurves = !page.showCurves;
  syncCropTools(page);
});
$('undo-crop').addEventListener('click',()=>{
  const page = state.selected, prior = page.cropHistory?.pop();
  if (!prior) return;
  setPoints(page,prior.points,prior.mids,prior.autoCrop,prior.pinned);
  page.customCrop = prior.customCrop;
  syncCropTools(page);
  paintCrop(page);
});
$('cancel-crop').addEventListener('click',()=>{
  const page = state.selected, prior = page.cropBefore;
  if (!prior) return;
  setPoints(page,prior.points,prior.mids,prior.autoCrop,prior.pinned);
  page.customCrop = prior.customCrop;
  page.cropBefore = null;
  page.cropHistory = [];
  page.cropping = false;
  showPage(page);
  $('recrop').focus({preventScroll:true});
});
$('apply').addEventListener('click', () => {
  const page = state.selected;
  page.cropBefore = null;
  page.cropHistory = [];
  page.cropping = false;
  showPage(page);
  status('Crop applied.');
  $('recrop').focus({preventScroll:true});
});
$('recrop').addEventListener('click', () => {
  const page = state.selected;
  page.cropBefore = cropSnapshot(page);
  page.cropping = true;
  showPage(page);
  $('editor').scrollIntoView({block:'nearest'});
  $('handles').firstElementChild.focus({preventScroll:true});
});
$('auto-clean').addEventListener('click', async () => {
  const page = state.selected;
  if (!page || PaperEditor.hasAnnotations(page)) return;
  if (page.detectedCrop === undefined) page.detectedCrop = await detectCrop(page.source);
  if (page !== state.selected || page.cropping || PaperEditor.hasAnnotations(page)) return;
  const crop = page.detectedCrop;
  if (!crop || crop.review) {
    $('recrop').click();
    if (crop) $('detect').click();
    status('Check all four paper edges before applying the crop.');
    return;
  }
  setPoints(page,crop.points,crop.mids,true);
  page.fineAngle = 0;
  page.flatten = true;
  page.filter = crop.receipt ? 'receipt' : 'pro';
  showPage(page);
  status('Page cropped, straightened, and cleaned.');
});
for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click', () => {
  state.selected.filter = button.dataset.filter;
  state.compare = false;
  showPage(state.selected);
});
$('flatten').addEventListener('change', () => {
  const page = state.selected;
  if (!page || PaperEditor.hasAnnotations(page)) return;
  page.flatten = $('flatten').checked;
  state.compare = false;
  paint();
});
$('rotate').addEventListener('click', () => {
  PaperEditor.rotate(state.selected);
  state.selected.rotation = (state.selected.rotation + 90) % 360;
  state.compare = false;
  paint();
});
function syncMode() {
  const editing = state.mode === 'edit';
  $('mode-scan').setAttribute('aria-pressed', String(!editing));
  $('mode-edit').setAttribute('aria-pressed', String(editing));
  $('scan-settings').hidden = editing;
  $('auto-clean').disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  const flatten = $('flatten');
  flatten.closest('label').hidden = !state.selected || !!(state.selected.digital && !state.selected.autoCrop);
  flatten.checked = state.selected?.flatten !== false;
  flatten.disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  syncPhotoTip(state.selected);
  $('ink-strength').value = state.selected?.inkStrength ?? 'normal';
  const filter = state.selected?.filter;
  $('ink-strength').disabled = !filter || filter === 'color';
  $('compare').hidden = editing;
  $('filter-hint').textContent = ({
    pro: 'Sharpens small print and reduces shadows. Check fine details with Zoom.',
    clean: 'Balances shadows and keeps pen colors. Try Receipt for faded print.',
    receipt: 'Restores faded print. Choose Fit scan to keep the receipt long and narrow.',
    color: 'Keeps the original colors and shading.',
    gray: 'Balances the paper tone and removes color.',
    bw: 'For high-contrast text. Try Soft ink for thin strokes.'
  })[filter] || '';
  if (state.selected && PaperEditor.hasAnnotations(state.selected)) $('filter-hint').textContent += ' Remove marks to adjust the crop or angle.';
  $('recrop').disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  $('rebuild-controls').hidden = !editing;
  const fine = $('fine-rotate');
  fine.value = state.selected?.fineAngle ?? 0;
  fine.disabled = !state.selected || PaperEditor.hasAnnotations(state.selected);
  fine.title = fine.disabled && state.selected ? 'Fine rotate before adding marks.' : '';
  PaperEditor.refresh();
}
for (const mode of ['scan', 'edit']) {
  $('mode-' + mode).addEventListener('click', () => {
    state.compare = false;
    state.mode = mode;
    syncMode();
    paint();
  });
}
$('fine-rotate').addEventListener('change',event=>{
  const page=state.selected;
  if (!page || PaperEditor.hasAnnotations(page)) return;
  page.fineAngle=Scan.clamp(event.target.valueAsNumber || 0,-8,8);
  event.target.value=page.fineAngle;
  state.compare = false;
  paint();
});
$('ink-strength').addEventListener('change',event=>{
  state.selected.inkStrength = event.target.value;
  state.compare = false;
  paint();
});
window.addEventListener('resize',paint);

const dialog = $('camera-dialog'), video = $('video');
let stopFocusGuide, stopEdges;
let cameraCapture;
let cameraFallback = 'capture';
let stillCamera;
function prepareStill(track) {
  if (typeof ImageCapture !== 'function' || !ImageCapture.prototype.takePhoto) return;
  try {
    const camera = new ImageCapture(track);
    stillCamera = {camera};
    $('hd-option').hidden = false;
    // Ask the camera driver for the largest supported still. Omit the
    // dimensions when a very large sensor could exhaust mobile memory.
    camera.getPhotoCapabilities?.().then(caps=>{
      if (stillCamera?.camera !== camera) return;
      const width = caps.imageWidth?.max, height = caps.imageHeight?.max;
      if (width && height && width*height<=20000000) stillCamera.settings = {imageWidth:width,imageHeight:height};
    }).catch(()=>{});
  } catch { /* A live video track alone is enough for instant capture. */ }
}

// Test that the camera still depicts the scene at the tap. Some drivers
// deliver it after the user has already moved. Compare small normalized
// thumbnails so automatic exposure changes do not make a new scene.
function sameScene(frame,photo) {
  if ((frame.width<frame.height)!==(photo.width<photo.height)) return false;
  const thumbnail = Scan.canvas(32,32), ctx = Scan.pixels(thumbnail);
  ctx.imageSmoothingQuality = 'high';
  const sample = image=>{
    ctx.drawImage(image,0,0,32,32);
    return ctx.getImageData(0,0,32,32).data;
  };
  const a=sample(frame), b=sample(photo);
  let x=0, y=0, xx=0, yy=0, xy=0;
  for (let i=1;i<a.length;i+=4) {
    x+=a[i]; y+=b[i]; xx+=a[i]*a[i]; yy+=b[i]*b[i]; xy+=a[i]*b[i];
  }
  const n=a.length/4;
  const vx=xx-x*x/n, vy=yy-y*y/n;
  if (vy<9*n) return vx<9*n;
  return xy-x*y/n > .58*Math.sqrt(vx*vy);
}

async function selectStill(still,frame,attempt) {
  let timer;
  try {
    const {camera,settings}=still;
    const capture = async () => {
      const file = await camera.takePhoto(settings);
      if (!file?.size || attempt!==state.cameraAttempt) return;
      return {file,photo:await loadImage(file)};
    };
    const result = await Promise.race([
      capture(),
      new Promise(resolve=>{timer=setTimeout(resolve,1800);})
    ]);
    if (!result) return;
    const {file,photo} = result;
    if (attempt!==state.cameraAttempt || photo.width*photo.height<frame.width*frame.height*.95 ||
        !sameScene(frame,photo)) return;
    const quality=FocusGuide.measure(photo);
    if (quality!=='clear' && FocusGuide.measure(frame)==='clear') {
      // A high-resolution sensor can spread an edge over more pixels.
      // Compare at the live frame's scale before turning the still down.
      if (photo.width <= frame.width) return;
      const matched = copyImage(photo,photo.width,photo.height,Math.max(frame.width,frame.height));
      const comparable = FocusGuide.measure(matched);
      matched.width = matched.height = 1;
      if (comparable!=='clear') return;
    }
    return {photo,file};
  } catch { /* Preserve the exact tap frame on unsupported or busy cameras. */ }
  finally { clearTimeout(timer); }
}
function releaseCamera() {
  stillCamera = null;
  $('hd-option').hidden = true;
  $('native-camera').disabled = $('hd-photo').disabled = false;
  $('auto-option').hidden = true;
  $('auto-snap').checked = false;
  stopEdges?.();
  stopEdges = null;
  stopFocusGuide?.();
  stopFocusGuide = null;
  state.cameraAttempt++;
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = video.srcObject = null;
  $('take').disabled = true;
}
async function camera(onCapture, fallback = 'capture') {
  cameraCapture = onCapture;
  cameraFallback = fallback;
  if (!navigator.mediaDevices?.getUserMedia) { $(fallback).click(); return; }
  $('auto-option').hidden = true;
  const attempt = ++state.cameraAttempt;
  dialog.showModal();
  $('camera-status').textContent = 'Waiting for camera access…';
  try {
    for (const width of [4096, 1920]) {
      const constraints = {facingMode:{ideal:'environment'},width:{ideal:width},height:{ideal:width*.75}};
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({video:constraints,audio:false});
        if (attempt !== state.cameraAttempt || !dialog.open) { stream.getTracks().forEach(track => track.stop()); return; }
        state.stream = video.srcObject = stream;
        const track = stream.getVideoTracks()[0];
        await video.play();
        if (attempt !== state.cameraAttempt || !dialog.open) return;
        if (track.readyState === 'ended' || Math.min(video.videoWidth,video.videoHeight) < 64) throw new Error('Empty camera frame');
        try {
          if (track.getCapabilities?.().focusMode?.includes('continuous')) {
            track.applyConstraints({...track.getConstraints(), advanced:[{focusMode:'continuous'}]}).catch(() => {});
          }
        } catch { /* Keep the camera's default focus settings. */ }
        track.addEventListener('ended', () => {
          if (attempt !== state.cameraAttempt) return;
          releaseCamera();
          $('camera-status').textContent = 'Camera disconnected. Open the device camera to take a photo.';
        }, {once:true});
        prepareStill(track);
        $('take').disabled = false;
        $('camera-status').textContent = 'Fit the full page in the frame.';
        try {
          stopFocusGuide = FocusGuide.start(video, $('focus-guide'));
        } catch { /* The manual shutter works without focus guidance. */ }
        stopEdges = liveEdges(video);
        return;
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        if (attempt !== state.cameraAttempt || !dialog.open) return;
        if (width === 1920 || error.name === 'NotAllowedError') throw error;
      }
    }
  } catch {
    if (attempt === state.cameraAttempt && dialog.open) {
      releaseCamera();
      $('camera-status').textContent = 'Camera unavailable. Choose a photo with your device instead.';
    }
  }
}
$('camera').addEventListener('click',() => {
  if ($('phone-camera').hidden) $('capture').click();
  else camera();
});
for (const id of ['live-camera','more-camera']) $(id).addEventListener('click',()=>camera());
function closeCamera() {
  releaseCamera();
  dialog.close();
}
dialog.addEventListener('cancel',releaseCamera);
$('close-camera').addEventListener('click',closeCamera);
$('native-camera').addEventListener('click',() => { closeCamera(); $(cameraFallback).click(); });
// Suppress the synthetic click after a tap. The camera dialog closes before
// touchend, so a second click would land on a control under the shutter.
$('take').addEventListener('touchstart',event=>{
  if (event.touches.length !== 1 || !event.cancelable) return;
  event.preventDefault();
  captureFrame();
},{passive:false});
$('take').addEventListener('click',captureFrame);
async function captureFrame() {
  if ($('take').disabled || state.busy) return;
  let source;
  try {
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || Math.min(video.videoWidth,video.videoHeight) < 64) {
      throw new Error('No camera frame');
    }
    // Copy the displayed frame before yielding. At that point the photo is fixed.
    source = copyImage(video, video.videoWidth, video.videoHeight);
  } catch {
    $('camera-status').textContent = 'No camera frame yet. Try again or open the device camera.';
    return;
  }
  const receivePhoto = cameraCapture;
  const attempt = state.cameraAttempt;
  const hd = stillCamera && $('hd-photo').checked;
  let file;
  if (hd) {
    $('take').disabled = $('hd-photo').disabled = true;
    const pending = selectStill(stillCamera,source,attempt);
    stopEdges?.();
    stopFocusGuide?.();
    stopEdges = stopFocusGuide = null;
    video.pause();
    $('camera-status').textContent = 'Saving photo…';
    const still = await pending;
    if (attempt !== state.cameraAttempt || !dialog.open) return;
    if (still) {
      source.width = source.height = 1;
      source = still.photo;
      file = still.file;
    }
  }
  closeCamera();
  if (receivePhoto) { receivePhoto(source); return; }
  setBusy(true);
  status('Photo taken. Straightening page…');
  try {
    await nextFrame();
    let quality;
    try {
      quality = FocusGuide.measure(source);
    } catch { /* Focus guidance is optional for a captured photo. */ }
    const page = await newPage(source,'Camera photo',file);
    page.captureQuality = quality;
    append([page]);
    status(file ? 'HD photo added.' : hd ? 'Saved the frame from your tap.' : 'Camera photo added.');
  } catch {
    status('Could not process the photo. Try taking it again.');
  } finally {
    setBusy(false);
  }
}

const paperSizes = {a4:[210,297],a5:[148,210],a3:[297,420],letter:[215.9,279.4],legal:[215.9,355.6]};

const pdfResult = $('pdf-result');
let pdfFile;

function showPdfResult(blob, filename) {
  pdfFile = new File([blob],filename,{type:'application/pdf'});
  $('pdf-result-name').textContent = filename;
  const canShareFiles = Boolean(navigator.share && navigator.canShare?.({files:[pdfFile]}));
  $('share-pdf').hidden = !canShareFiles;
  $('pdf-result-note').textContent = canShareFiles
    ? 'Choose Share PDF to send the file through WhatsApp or another app on your device.'
    : 'Download the PDF, then attach it as a document in WhatsApp or another app.';
  pdfResult.showModal();
}

pdfResult.addEventListener('close',()=>{ pdfFile = null; });
$('save-pdf').addEventListener('click',()=>{
  if (!pdfFile) return;
  const url = URL.createObjectURL(pdfFile);
  const link = document.createElement('a');
  link.href = url;
  link.download = pdfFile.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60_000);
  $('pdf-result-note').textContent = 'Check your browser’s downloads. You can attach the PDF as a document in WhatsApp.';
});
$('share-pdf').addEventListener('click',async ()=>{
  if (!pdfFile) return;
  const file = pdfFile;
  $('share-pdf').disabled = true;
  try {
    await navigator.share({files:[file]});
  } catch (error) {
    if (file === pdfFile && error.name !== 'AbortError') {
      $('pdf-result-note').textContent = 'File sharing could not open. Download the PDF and attach it as a document in WhatsApp.';
    }
  } finally {
    $('share-pdf').disabled = false;
  }
});

// Printed table borders confuse the text layout engine. Mask only long,
// thin rules on a disposable OCR input. The visible PDF page stays intact.
function recognitionInput(surface) {
  const copy = copyImage(surface,surface.width,surface.height,2800);
  const {width,height} = copy, ctx = Scan.pixels(copy);
  const {data} = ctx.getImageData(0,0,width,height);
  const rows = new Uint32Array(height), columns = new Uint32Array(width);
  for (let y=0,i=0;y<height;y++) {
    for (let x=0;x<width;x++,i+=4) {
      if (data[i+1]<160) { rows[y]++; columns[x]++; }
    }
  }
  const thin = Math.max(3,Math.round(Math.min(width,height)*.008));
  function rules(counts,threshold) {
    const lines=[];
    for (let i=0;i<counts.length;i++) {
      if (counts[i]<threshold) continue;
      const first=i;
      while (counts[i]>=threshold) i++;
      if (i-first<=thin) lines.push([first-1,i-first+2]);
    }
    return lines;
  }
  const horizontal = rules(rows,width*.55);
  if (horizontal.length>=3) {
    ctx.fillStyle='white';
    for (const [pos,size] of horizontal) ctx.fillRect(0,pos,width,size);
    for (const [pos,size] of rules(columns,height*.28)) ctx.fillRect(pos,0,size,height);
  }
  return copy;
}

async function makeOcrWorker() {
  if (!window.Tesseract) {
    await new Promise((resolve,reject) => {
      const script = document.createElement('script');
      script.src = 'ocr/tesseract.min.js';
      script.onload = resolve;
      script.onerror = () => { script.remove(); reject(new Error('OCR could not load.')); };
      document.head.append(script);
    });
  }
  const assets = new URL('ocr/',location.href);
  return Tesseract.createWorker($('ocr-language').value.split('+'),1,{
    workerPath: new URL('worker.min.js',assets).href,
    corePath: new URL('tesseract-core-lstm.wasm.js',assets).href,
    langPath: assets.href.replace(/\/$/,''),
    workerBlobURL: false
  });
}

async function exportPdf(rebuild = false) {
  if (!state.pages.length || state.busy) return;
  const pages = state.pages.slice();
  const name = $('filename').value.trim().replace(/\.pdf$/i,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-') || 'paperlift-scan';
  setBusy(true);
  status(rebuild ? 'Loading on-device text recognition…' : 'Building PDF…');
  const paper=paperSizes[$('paper-size').value]?.map(mm=>mm*72/25.4);
  if (paper && $('paper-orientation').value==='landscape') paper.reverse();
  let worker;
  let wordCount=0;
  try {
    await nextFrame();
    if (rebuild) worker=await makeOcrWorker();
    const blob = await PaperEditor.pdf(pages, page => {
      status(`Preparing page ${pages.indexOf(page)+1} of ${pages.length}…`);
      return rendered(page);
    }, {
      paper,
      recognize: worker && (async (surface,index) => {
        status(`Recognizing text on page ${index+1} of ${pages.length}…`);
        const input = recognitionInput(surface);
        const {data} = await worker.recognize(input,{}, {blocks:true});
        const words = (data.blocks ?? []).flatMap(block=>block.paragraphs)
          .flatMap(paragraph=>paragraph.lines).flatMap(line=>line.words)
          .filter(word=>word.text.trim() && word.bbox.x1>word.bbox.x0 && word.bbox.y1>word.bbox.y0);
        const sx = surface.width/input.width, sy = surface.height/input.height;
        for (const {bbox} of words) {
          bbox.x0 *= sx; bbox.x1 *= sx; bbox.y0 *= sy; bbox.y1 *= sy;
        }
        input.width = input.height = 1;
        wordCount+=words.length;
        return words;
      })
    });
    showPdfResult(blob,rebuild ? `${name} - searchable.pdf` : `${name}.pdf`);
    status(rebuild ? (wordCount ? `Searchable PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.` : 'PDF ready. Text recognition found no text.') : `PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.`);
  } catch {
    status(rebuild ? 'Could not rebuild the PDF. Try again or use Export PDF.' : 'Could not create the PDF. Try again.');
  } finally {
    if (worker) await worker.terminate().catch(()=>{});
    pages.forEach(releaseBuffers);
    setBusy(false);
  }
}
$('download').addEventListener('click',()=>exportPdf($('searchable').checked));
$('rebuild').addEventListener('click',()=>exportPdf(true));

PaperEditor.init({canvas:view, toolbar:$('annotation-tools'), getPage:() => state.mode === 'edit' ? state.selected : null, redraw:paint, status});
PaperShare.mount({
  getProject: () => ({
    name: $('filename').value,
    pages: state.pages.map(page => ({name:page.name, render:()=>rendered(page), annotations:page.annotations}))
  }),
  onOpen: ({name, pages}) => {
    const imported = pages.map(({image, name, annotations}) => {
      const page = pageFromImage(image, name);
      page.digital = true;
      page.filter = 'color';
      page.annotations = annotations;
      return page;
    });
    if (!state.pages.length) $('filename').value = name;
    state.mode = 'edit';
    append(imported);
    status('Editable copy opened. Select a field or add your own marks.');
  },
  status
});
PhoneCapture.mount({
  loadImage,
  openCamera: receivePhoto => camera(receivePhoto,'phone-native'),
  receive: async pages => {
    state.mode = 'scan';
    const batch = [];
    for (const {image,name} of pages) batch.push(await newPage(image,name));
    append(batch);
    status(pages.length+' '+(pages.length===1?'phone photo added.':'phone photos added.'));
  }
});
$('live-camera').hidden = !$('phone-camera').hidden;
