const $ = (id) => document.getElementById(id);
const state = {pages: [], selected: null, busy: false, stream: null, cameraAttempt: 0};
const view = $('view');
const context = view.getContext('2d');
const status = (message = '') => { $('status').textContent = message; };
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const labels = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];

function newPage(source, name) {
  const detected = Scan.detect(source);
  return {source, name, points: detected ?? Scan.box(), cropping: true, filter: 'clean', rotation: 0, straight: null, finished: null};
}

function rendered(page) {
  page.straight ??= Scan.straighten(page.source, page.points);
  page.finished ??= Scan.finish(page.straight, page.filter, page.rotation);
  return page.finished;
}

function setBusy(busy) {
  state.busy = busy;
  for (const id of ['upload','camera','demo','add','more-camera']) $(id).disabled = busy;
  $('download').disabled = busy || state.pages.length === 0;
  $('drop').setAttribute('aria-busy', String(busy));
}

function showPage(page) {
  state.selected = page;
  $('empty').hidden = Boolean(page);
  $('editor').hidden = $('edit-controls').hidden = !page;
  $('workspace-title').textContent = page ? `Page ${state.pages.indexOf(page) + 1}` : 'Workspace';
  $('workspace-detail').textContent = !page ? 'Ready to scan' : page.cropping ? 'Drag the four corners' : 'Scan preview';
  $('crop-controls').hidden = !page?.cropping;
  $('scan-controls').hidden = !page || page.cropping;
  $('handles').hidden = !page?.cropping;
  if (page) {
    for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed', String(button.dataset.filter === page.filter));
    paint();
  }
  updatePages();
}

function paint() {
  const page = state.selected;
  if (!page) return;
  const image = page.cropping ? page.source : rendered(page);
  const maxHeight = Math.max(280, Math.min(540, window.innerHeight * .65));
  const fit = Math.min(1, maxHeight / image.height, $('editor').clientWidth > 24 ? ($('editor').clientWidth - 24) / image.width : 1);
  const width = Math.max(1, Math.round(image.width * fit)), height = Math.max(1, Math.round(image.height * fit));
  if (view.width !== width || view.height !== height) { view.width = width; view.height = height; }
  context.drawImage(image, 0, 0, width, height);
  if (!page.cropping) return;
  context.beginPath();
  context.rect(0, 0, width, height);
  page.points.forEach(([x,y], index) => index ? context.lineTo(x*width,y*height) : context.moveTo(x*width,y*height));
  context.closePath();
  context.fillStyle = '#111d18a0';
  context.fill('evenodd');
  context.beginPath();
  page.points.forEach(([x,y], index) => index ? context.lineTo(x*width,y*height) : context.moveTo(x*width,y*height));
  context.closePath();
  context.lineWidth = 2;
  context.strokeStyle = '#d9ff87';
  context.stroke();
  page.points.forEach(([x,y], index) => {
    const handle = $('handles').children[index];
    handle.style.left = `${x*100}%`;
    handle.style.top = `${y*100}%`;
  });
}

function updatePages() {
  const list = $('pages');
  list.replaceChildren();
  $('count').textContent = state.pages.length;
  $('no-pages').hidden = state.pages.length > 0;
  $('add-controls').hidden = state.pages.length === 0;
  $('download').disabled = state.busy || state.pages.length === 0;
  state.pages.forEach((page, index) => {
    const row = document.createElement('li');
    row.className = `page-row${page === state.selected ? ' selected' : ''}`;
    const button = (text, label, className, handler) => {
      const control = document.createElement('button');
      control.className = className;
      control.textContent = text;
      if (label) control.setAttribute('aria-label', label);
      control.addEventListener('click', handler);
      row.append(control);
      return control;
    };
    const select = button(`${index + 1}. ${page.name}`, null, 'page-select', () => {
      showPage(page);
      list.children[index]?.firstElementChild.focus();
    });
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
      showPage(page === state.selected ? state.pages[Math.min(index,state.pages.length - 1)] ?? null : state.selected);
      (list.children[Math.min(index,state.pages.length - 1)]?.firstElementChild ?? $('upload')).focus();
    });
    list.append(row);
  });
}

function copyImage(image, width, height) {
  if (!width || !height) throw new Error('The image is empty.');
  const scale = Math.min(1, 2400 / Math.max(width,height));
  const surface = Scan.canvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
  const ctx = Scan.pixels(surface);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0,0,surface.width,surface.height);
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

async function importFiles(files) {
  if (!files.length || state.busy) return;
  setBusy(true);
  status('Opening images…');
  const added = [], rejected = [];
  try {
    for (const file of files) {
      try { added.push(newPage(await loadImage(file), file.name.replace(/\.[^.]+$/, '') || file.name)); }
      catch { rejected.push(file.name); }
    }
    append(added);
    const summary = added.length ? `Added ${added.length} ${added.length === 1 ? 'page' : 'pages'}.` : '';
    status([summary, rejected.length ? `Could not open ${rejected.join(', ')}.` : ''].filter(Boolean).join(' '));
  } finally { setBusy(false); }
}

function setPoints(page, points) {
  if (!Scan.valid(points)) return;
  page.points = points;
  page.straight = page.finished = null;
  paint();
}

labels.forEach((label, index) => {
  const handle = document.createElement('button');
  handle.className = 'handle';
  handle.setAttribute('aria-label', `${label} crop corner. Use arrow keys to move.`);
  $('handles').append(handle);
  let drag = null;
  function move(x, y) {
    const page = state.selected;
    if (!page?.cropping) return;
    const points = page.points.slice();
    points[index] = [Scan.clamp(x,0,1),Scan.clamp(y,0,1)];
    setPoints(page, points);
  }
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag !== null) return;
    drag = event.pointerId;
    handle.setPointerCapture(drag);
  });
  handle.addEventListener('pointermove', event => {
    if (event.pointerId !== drag) return;
    const rect = view.getBoundingClientRect();
    move((event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height);
  });
  handle.addEventListener('lostpointercapture', () => { drag = null; });
  handle.addEventListener('keydown', event => {
    const steps = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
    const offset = steps[event.key];
    if (!offset || !state.selected) return;
    event.preventDefault();
    const [x,y] = state.selected.points[index], step = event.shiftKey ? .03 : .008;
    move(x+offset[0]*step,y+offset[1]*step);
  });
});

for (const id of ['upload','add']) $(id).addEventListener('click', () => $('files').click());
for (const id of ['files','capture']) $(id).addEventListener('change', event => {
  const files = Array.from(event.target.files);
  event.target.value = '';
  importFiles(files);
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

const sample = Scan.sample();
const thumb = $('sample');
thumb.width = sample.width;
thumb.height = sample.height;
thumb.getContext('2d').drawImage(sample,0,0);
$('demo').addEventListener('click', () => { append([newPage(sample,'Field Notes')]); status('Sample photo added.'); });
$('detect').addEventListener('click', () => {
  const page = state.selected;
  const points = Scan.detect(page.source);
  if (points) { setPoints(page,points); status('Page edges detected.'); }
  else status('Automatic detection could not find the page. Drag the four corners to adjust the crop.');
});
$('full').addEventListener('click', () => { setPoints(state.selected,Scan.box()); status('Using the full image.'); });
$('apply').addEventListener('click', () => {
  state.selected.cropping = false;
  showPage(state.selected);
  status('Crop applied.');
  $('recrop').focus();
});
$('recrop').addEventListener('click', () => {
  state.selected.cropping = true;
  showPage(state.selected);
  $('handles').firstElementChild.focus();
});
for (const button of document.querySelectorAll('[data-filter]')) button.addEventListener('click', () => {
  state.selected.filter = button.dataset.filter;
  state.selected.finished = null;
  showPage(state.selected);
});
$('rotate').addEventListener('click', () => {
  state.selected.rotation = (state.selected.rotation + 90) % 360;
  state.selected.finished = null;
  paint();
});
window.addEventListener('resize',paint);

const dialog = $('camera-dialog'), video = $('video');
function releaseCamera() {
  state.cameraAttempt++;
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = video.srcObject = null;
  $('take').disabled = true;
}
async function camera() {
  if (!navigator.mediaDevices?.getUserMedia) { $('capture').click(); return; }
  const attempt = ++state.cameraAttempt;
  dialog.showModal();
  $('camera-status').textContent = 'Waiting for camera access…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1440}},audio:false});
    if (attempt !== state.cameraAttempt || !dialog.open) { stream.getTracks().forEach(track => track.stop()); return; }
    state.stream = video.srcObject = stream;
    await video.play();
    if (attempt !== state.cameraAttempt || !dialog.open) return;
    $('take').disabled = false;
    $('camera-status').textContent = 'Fit the full page in the frame.';
  } catch {
    if (attempt === state.cameraAttempt && dialog.open) {
      releaseCamera();
      $('camera-status').textContent = 'Camera unavailable. Choose a photo with your device instead.';
    }
  }
}
for (const id of ['camera','more-camera']) $(id).addEventListener('click',camera);
function closeCamera() {
  releaseCamera();
  dialog.close();
}
dialog.addEventListener('cancel',releaseCamera);
$('close-camera').addEventListener('click',closeCamera);
$('native-camera').addEventListener('click',() => { closeCamera(); $('capture').click(); });
$('take').addEventListener('click',() => {
  if (!video.videoWidth) return;
  const page = newPage(copyImage(video,video.videoWidth,video.videoHeight),'Camera photo');
  closeCamera();
  append([page]);
  status('Camera photo added.');
});

$('download').addEventListener('click',async () => {
  if (!state.pages.length || state.busy) return;
  const pages = state.pages.slice();
  const name = $('filename').value.trim().replace(/\.pdf$/i,'').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-') || 'paperlift-scan';
  setBusy(true);
  status('Building PDF…');
  try {
    await nextFrame();
    const blob = await Scan.pdf(pages.map(rendered));
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name}.pdf`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url),30000);
    status(`PDF ready with ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}.`);
  } catch {
    status('Could not create the PDF. Try again.');
  } finally { setBusy(false); }
});
