// Browser-only PDF tools. The reader and writer are loaded on first use.
(() => {
  'use strict';
  const tools = {
    merge: ['Merge PDFs', 'Combine files in the order shown. Move a file up or down to change the order.', 'Merge PDFs'],
    split: ['Split & extract', 'Keep selected pages together or save separate PDFs.', 'Create files'],
    organize: ['Organize pages', 'Move, rotate or remove pages. The numbers refer to the original PDF.', 'Save changes'],
    compress: ['Compress PDF', 'Reduce the size of a scan. This creates an image-only copy without selectable text, links or interactive fields.', 'Compress PDF'],
    images: ['PDF to images', 'Get a JPG or PNG for each page. Multiple images arrive in one ZIP file.', 'Create images'],
    numbers: ['Page numbers', 'Add a sequence to the top or bottom of the pages you choose.', 'Add numbers'],
    watermark: ['Watermark', 'Stamp a translucent label across the middle of each selected page.', 'Add watermark'],
    text: ['PDF to text', 'Extract selectable text into a TXT file. For photos, use the scanner’s searchable PDF option first.', 'Extract text'],
  };
  const paths = {
    upload: 'M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
    down: 'M12 4v16m-7-7 7 7 7-7',
    up: 'M12 20V4m-7 7 7-7 7 7',
    close: 'M6 6l12 12M6 18 18 6',
    remove: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
    rotate: 'M21 11a9 9 0 1 1-3-6.7L20 6M20 2v5h-5',
    file: 'M14 2H5v20h14V7l-5-5Zm0 0v6h5M8 12h8M8 16h5',
    previous: 'm14 6-6 6 6 6',
    next: 'm10 6 6 6-6 6',
    download: 'M12 3v13m5-5-5 5-5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
    lock: 'M7 10V7a5 5 0 0 1 10 0v3M5 10h14v11H5zm7 4v3',
  };
  const icon = key => `<svg width="20" height="20" aria-hidden="true" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
  const sizes = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  const pagesLabel = n => n + (n === 1 ? ' page' : ' pages');
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));
  const fault = message => Object.assign(new Error(message), { userMessage: message });
  let writer, active;

  function loadWriter() {
    if (globalThis.PDFLib) return Promise.resolve(globalThis.PDFLib);
    if (!writer) writer = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = './pdf-tools/pdf-lib.min.js';
      script.onload = () => resolve(globalThis.PDFLib);
      script.onerror = () => {
        script.remove();
        writer = null;
        reject(fault('The PDF tools could not load. Reconnect and try again.'));
      };
      document.head.append(script);
    });
    return writer;
  }

  async function openReader(file, session) {
    const reader = await import('./pdf-reader/pdf.mjs');
    reader.GlobalWorkerOptions.workerSrc = new URL('pdf-reader/pdf.worker.mjs', document.baseURI).href;
    const data = new Uint8Array(await file.arrayBuffer());
    session.check();
    const task = reader.getDocument({ data, isEvalSupported: false, enableXfa: false });
    session.tasks.add(task);
    try {
      return { pdf: await task.promise, task };
    } catch (error) {
      destroy(session, task);
      throw error;
    }
  }

  function destroy(session, task) {
    if (task && session.tasks.delete(task)) task.destroy().catch(() => {});
  }

  // Keep each comma-delimited range as its own group for split-by-range.
  function ranges(value, count) {
    const used = new Set();
    return (value.trim() || `1-${count}`).split(',').map(token => {
      const match = /^\s*(\d+)\s*(?:[-–]\s*(\d+))?\s*$/.exec(token);
      if (!match) throw fault('Enter page numbers or ranges, such as 1, 3-5.');
      const first = Number(match[1]), last = Number(match[2] || first);
      if (first < 1 || last < first || last > count) throw fault(`Choose pages from 1 to ${count}, in ascending ranges.`);
      const group = [];
      for (let page = first; page <= last; page++) {
        if (used.has(page)) throw fault(`Page ${page} appears more than once. Choose each page once.`);
        used.add(page);
        group.push(page - 1);
      }
      return group;
    });
  }

  function options(mode) {
    const controls = {
      split: `<label>Save as<select name="split">
        <option value="extract">One PDF with the selected pages</option>
        <option value="each">One PDF per page</option>
        <option value="groups">One PDF per range</option>
        </select></label><p>Multiple files download together as a ZIP.</p>`,
      organize: `<div class="pt-line"><strong data-el="remaining"></strong><button type="button" data-el="rotateAll">Rotate all</button><button type="button" data-el="reset">Reset</button></div><ol data-el="order" aria-label="Page order"></ol>`,
      compress: `<label>Compression<select name="quality"><option value="balanced">Balanced · 144 dpi</option><option value="small">Smallest file · 96 dpi</option><option value="detail">Fine detail · 200 dpi</option></select></label>`,
      images: `<div class="pt-fields"><label>Image format<select name="image"><option value="jpg">JPG</option><option value="png">PNG</option></select></label>
        <label>Resolution<select name="dpi"><option>150</option><option>200</option><option>300</option></select></label></div>`,
      numbers: `<div class="pt-fields"><label>Position<select name="position">
        <option value="bottom-center">Bottom center</option><option value="bottom-right">Bottom right</option><option value="bottom-left">Bottom left</option>
        <option value="top-center">Top center</option><option value="top-right">Top right</option><option value="top-left">Top left</option>
        </select></label><label>Start at<input type="number" inputmode="numeric" name="start" min="1" max="999999" value="1" required></label></div>`,
      watermark: `<label>Watermark text<input name="stamp" value="DRAFT" maxlength="90" required></label><div class="pt-fields">
        <label>Style<select name="angle"><option value="30">Diagonal</option><option value="0">Horizontal</option></select></label>
        <label>Opacity<select name="opacity"><option value=".15">15%</option><option value=".3" selected>30%</option><option value=".5">50%</option></select></label></div>`
    };
    const range = ['merge', 'organize', 'compress'].includes(mode) ? '' :
      `<label>Pages<input name="range" type="text" placeholder="All pages" autocomplete="off" aria-describedby="pt-range-hint"></label>
      <p id="pt-range-hint">Leave blank for all pages, or enter a list like 1, 3-5.</p>`;
    return range + (controls[mode] || '');
  }

  // ZIP with stored entries. The image and PDF payloads are already compressed.
  const crcTable = Uint32Array.from({ length: 256 }, (_, code) => {
    for (let bit = 0; bit < 8; bit++) code = (code >>> 1) ^ (code & 1 ? 0xedb88320 : 0);
    return code;
  });
  function archive() {
    const files = [], directory = [];
    const now = new Date();
    const date = (now.getFullYear() - 1980) << 9 | (now.getMonth() + 1) << 5 | now.getDate();
    const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
    let offset = 0;
    return {
      add(name, bytes) {
        if (directory.length >= 65535 || offset + bytes.length > 512 * 1024 * 1024)
          throw fault('This ZIP is too large for the browser. Export a smaller page range.');
        let crc = -1;
        for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
        const label = new TextEncoder().encode(name);
        const header = new Uint8Array(30 + label.length), view = new DataView(header.buffer);
        view.setUint32(0, 0x04034b50, true);
        view.setUint16(4, 20, true);
        view.setUint16(6, 0x800, true);
        view.setUint16(10, time, true);
        view.setUint16(12, date, true);
        view.setUint32(14, ~crc, true);
        view.setUint32(18, bytes.length, true);
        view.setUint32(22, bytes.length, true);
        view.setUint16(26, label.length, true);
        header.set(label, 30);
        const record = new Uint8Array(46 + label.length), meta = new DataView(record.buffer);
        meta.setUint32(0, 0x02014b50, true);
        meta.setUint16(4, 20, true);
        record.set(header.subarray(4, 30), 6);
        meta.setUint32(42, offset, true);
        record.set(label, 46);
        directory.push(record);
        files.push(header, new Blob([bytes]));
        offset += header.length + bytes.length;
      },
      save() {
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, directory.length, true);
        end.setUint16(10, directory.length, true);
        end.setUint32(12, directory.reduce((sum, entry) => sum + entry.length, 0), true);
        end.setUint32(16, offset, true);
        return new Blob([...files, ...directory, end], { type: 'application/zip' });
      }
    };
  }

  async function paintPage(page, canvas, dpi, maxSide = 4608) {
    const { width, height } = page.getViewport({ scale: 1 });
    const scale = Math.min(dpi / 72, maxSide / Math.max(width, height), Math.sqrt(12_000_000 / (width * height)));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport, background: '#fff' }).promise;
    return { width, height };
  }
  async function encode(canvas, type, quality) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, type, quality));
    if (!blob) throw fault('This image is too large to save. Try a lower resolution.');
    return new Uint8Array(await blob.arrayBuffer());
  }

  async function convert(session, source, indices, values) {
    const { mode, progress, check } = session;
    const output = mode === 'compress' ? await (await loadWriter()).PDFDocument.create() : null;
    const [dpi, quality] = { small: [96, .62], balanced: [144, .78], detail: [200, .87] }[values.quality] || [Number(values.dpi), .93];
    const png = values.image === 'png';
    const type = png ? 'image/png' : 'image/jpeg';
    const extension = png ? 'png' : 'jpg';
    const canvas = document.createElement('canvas');
    const chunks = [], zip = archive();
    let empty = 0;
    try {
      for (let i = 0; i < indices.length; i++) {
        const index = indices[i];
        progress(`Reading page ${i + 1} of ${indices.length}…`);
        const page = await source.pdf.getPage(index + 1);
        try {
          if (mode === 'text') {
            const { items } = await page.getTextContent();
            const content = items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim();
            if (!content) empty++;
            chunks.push(content);
          } else {
            const { width, height } = await paintPage(page, canvas, dpi);
            const bytes = await encode(canvas, type, quality);
            check();
            if (output) {
              const image = await output.embedJpg(bytes);
              output.addPage([width, height]).drawImage(image, { width, height });
            } else if (indices.length === 1) {
              return { blob: new Blob([bytes], { type }), extension };
            } else zip.add(`page-${String(index + 1).padStart(4, '0')}.${extension}`, bytes);
          }
        } finally {
          page.cleanup();
        }
        await tick();
      }
    } finally {
      canvas.width = canvas.height = 1;
    }
    check();
    if (mode === 'text') {
      if (empty === indices.length) throw fault('No selectable text found. Open the PDF in the scanner and rebuild it with OCR first.');
      return { blob: new Blob([chunks.join('\n\n\f\n\n')], { type: 'text/plain' }), extension: 'txt',
        note: empty ? `${pagesLabel(empty)} contained no selectable text.` : '' };
    }
    if (!output) return { blob: zip.save(), extension: 'zip' };
    progress('Comparing file sizes…');
    const bytes = await output.save();
    const size = source.file.size;
    if (bytes.length >= size) throw fault('The new copy would be larger. Keep your original or try stronger compression.');
    return { blob: pdfBlob(bytes), note: `${sizes(size)} → ${sizes(bytes.length)} · ${Math.round(100 * (1 - bytes.length / size))}% smaller` };
  }

  const pdfBlob = bytes => new Blob([bytes], { type: 'application/pdf' });
  const loadPDF = async file => (await loadWriter()).PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });

  async function copySelection(doc, indices, angle = []) {
    const output = await PDFLib.PDFDocument.create();
    const pages = await output.copyPages(doc, indices);
    pages.forEach((page, i) => {
      if (angle[i]) page.setRotation(PDFLib.degrees((page.getRotation().angle + angle[i]) % 360));
      output.addPage(page);
    });
    return output.save();
  }

  // Work in upright, visible coordinates even on rotated scans with a crop box.
  function visiblePage(page) {
    const box = page.getCropBox();
    const rotation = (page.getRotation().angle % 360 + 360) % 360;
    const width = rotation % 180 ? box.height : box.width;
    const height = rotation % 180 ? box.width : box.height;
    function at(u, v, angle = 0) {
      let x = u, y = v;
      if (rotation === 90) { x = box.width - v; y = u; }
      if (rotation === 180) { x = box.width - u; y = box.height - v; }
      if (rotation === 270) { x = v; y = box.height - u; }
      return { x: box.x + x, y: box.y + y, rotate: PDFLib.degrees(rotation + angle) };
    }
    return { width, height, at };
  }

  async function makeStamp(doc, value) {
    const label = value.trim();
    if (!label) throw fault('Enter text for the watermark.');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    ctx.font = 'bold 100px sans-serif';
    const width = Math.max(100, ctx.measureText(label).width + 24);
    const scale = Math.min(2.5, 3600 / width);
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(150 * scale);
    ctx.scale(scale, scale);
    ctx.font = 'bold 100px sans-serif';
    ctx.fillStyle = '#25324d';
    ctx.textAlign = 'center';
    ctx.fillText(label, width / 2, 110);
    return doc.embedPng(await encode(canvas, 'image/png'));
  }

  async function markPages(session, doc, indices, values) {
    const stamp = session.mode === 'watermark' ? await makeStamp(doc, values.stamp) : null;
    const font = stamp ? null : await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    for (let i = 0; i < indices.length; i++) {
      if (i % 20 === 0) { session.progress(`Marking page ${i + 1} of ${indices.length}…`); await tick(); }
      const page = doc.getPage(indices[i]);
      const { width: w, height: h, at } = visiblePage(page);
      if (stamp) {
        const angle = Number(values.angle), radians = angle * Math.PI / 180;
        const c = Math.cos(radians), s = Math.sin(radians);
        const scale = Math.min(w * .78 / (stamp.width * c + stamp.height * s), h * .78 / (stamp.width * s + stamp.height * c), Math.min(w,h) * .23 / stamp.height);
        const width = stamp.width * scale, height = stamp.height * scale;
        page.drawImage(stamp, { ...at((w - width*c + height*s) / 2, (h - height*c - width*s) / 2, angle), width, height, opacity: Number(values.opacity) });
      } else {
        const [vertical, horizontal] = values.position.split('-');
        const label = String(Number(values.start) + i);
        const size = Math.min(11, w * .04, h * .04), margin = size * 1.7;
        const width = font.widthOfTextAtSize(label, size);
        const x = { left: margin, center: (w - width) / 2, right: w - margin - width }[horizontal];
        const y = vertical === 'top' ? h - margin - size : margin;
        page.drawText(label, { ...at(x, y), size, font });
      }
    }
    return { blob: pdfBlob(await doc.save({ updateFieldAppearances: false })) };
  }

  async function build(session, values) {
    const { sources, mode, order, progress, check } = session;
    const source = sources[0];
    const groups = ranges(values.range || '', source.count);
    const indices = groups.flat();
    if (source.pdf) return convert(session, source, indices, values);
    if (mode === 'numbers' || mode === 'watermark') {
      // Reload so a second export with new settings does not compound overlays.
      return markPages(session, await loadPDF(source.file), indices, values);
    }
    if (mode === 'merge') {
      const output = await PDFLib.PDFDocument.create();
      for (let i = 0; i < sources.length; i++) {
        progress(`Adding file ${i + 1} of ${sources.length}…`);
        const doc = await prepared(sources[i], values);
        const pages = await output.copyPages(doc, doc.getPageIndices());
        pages.forEach(page => output.addPage(page));
        await tick();
      }
      check();
      return { blob: pdfBlob(await output.save()) };
    }
    const doc = await prepared(source, values);
    if (mode === 'organize') return { blob: pdfBlob(await copySelection(doc, order.map(row => row.index), order.map(row => row.rotation))) };
    const selections = values.split === 'each' ? indices.map(index => [index]) : values.split === 'groups' ? groups : [indices];
    if (selections.length === 1) return { blob: pdfBlob(await copySelection(doc, selections[0])) };
    const zip = archive();
    for (let i = 0; i < selections.length; i++) {
      progress(`Creating PDF ${i + 1} of ${selections.length}…`);
      const group = selections[i];
      const suffix = group.length > 1 ? '-' + (group[group.length - 1] + 1) : '';
      zip.add(`pages-${String(group[0] + 1).padStart(4, '0')}${suffix}.pdf`, await copySelection(doc, group));
      await tick();
    }
    return { blob: zip.save(), extension: 'zip' };
  }

  async function prepared(source, values) {
    const doc = await loadPDF(source.file);
    if (source.hasForm) {
      if (!values.flatten) throw fault('Choose whether to make form fields read-only before continuing.');
      try {
        if (doc.catalog.getAcroForm().dict.has(PDFLib.PDFName.of('XFA'))) throw new Error();
        doc.getForm().flatten({ updateFieldAppearances: false });
      }
      catch { throw fault('This form could not be safely converted. Save a printable copy first.'); }
    }
    // pdf-lib can leave dangling widget references after flattening. Page
    // destinations can also pull omitted pages into a new document.
    const name = PDFLib.PDFName.of;
    for (const page of doc.getPages()) {
      page.node.delete(name('B'));
      const annotations = page.node.Annots();
      for (let i = (annotations?.size() || 0) - 1; i >= 0; i--) {
        const annotation = annotations.lookup(i);
        if (!(annotation instanceof PDFLib.PDFDict)) { annotations.remove(i); continue; }
        const action = annotation.lookup(name('A'));
        if (annotation.has(name('Dest')) || (action instanceof PDFLib.PDFDict && action.get(name('S')) === name('GoTo'))) {
          annotations.remove(i);
        } else annotation.delete(name('P'));
      }
    }
    return doc;
  }

  // Pass a PDF directly between tools without downloading and reopening it.
  function next(container, getFile) {
    const select = document.createElement('select');
    select.className = 'pt-continue';
    select.setAttribute('aria-label', 'Use this PDF in another tool');
    select.add(new Option('Use this PDF in another tool…', ''));
    for (const [key, [title]] of Object.entries(tools)) select.add(new Option(title, key));
    select.onchange = () => {
      const choice = select.value;
      const file = getFile();
      select.value = '';
      if (!choice || !file) return;
      container.closest('dialog')?.close();
      open(choice, [file]);
    };
    container.append(select);
    return select;
  }

  function open(mode, initialFiles = []) {
    if (!Object.hasOwn(tools, mode)) throw new Error('Unknown PDF tool');
    if (active?.open) active.close();
    const [title, hint, action] = tools[mode];
    const merge = mode === 'merge', organize = mode === 'organize';
    const dialog = active = document.createElement('dialog');
    dialog.className = 'pt-dialog';
    dialog.setAttribute('aria-labelledby', 'pt-title');
    dialog.setAttribute('aria-describedby', 'pt-hint');
    dialog.innerHTML = `
      <form>
        <div class="pt-head">
          <h2 id="pt-title">${title}</h2>
          <button type="button" data-el="close" aria-label="Close">${icon('close')}</button>
        </div>
        <div class="pt-scroll"><fieldset>
          <p id="pt-hint">${hint}</p>
          <input type="file" data-el="picker" accept=".pdf,application/pdf" ${merge ? 'multiple' : ''} hidden>
          <button type="button" data-el="browse" autofocus>${icon('upload')}<span>${merge ? 'Choose PDFs' : 'Choose PDF'}</span><small>or drop ${merge ? 'files' : 'a file'} here</small></button>
          <ol data-el="files" aria-label="Selected files"></ol>
          <div data-el="options" hidden>${options(mode)}</div>
          <label class="pt-check" hidden data-el="flatten"><input type="checkbox" name="flatten">Make form fields read-only in the new PDF. The original stays editable.</label>
          <p data-el="copyNote" hidden>Bookmarks, internal links and digital signatures won’t carry over.</p>
        </fieldset></div>
        <section data-el="preview" aria-label="Output preview" hidden>
          <div class="pt-line">
            <button type="button" data-el="back">Back<span>to settings</span></button>
            <button type="button" data-el="previous" aria-label="Previous page">${icon('previous')}</button>
            <span data-el="counter" aria-live="polite"></span>
            <button type="button" data-el="next" aria-label="Next page">${icon('next')}</button>
          </div>
          <div class="pt-page"><canvas data-el="sheet" aria-label="File preview"></canvas></div>
        </section>
        <div class="pt-foot">
          <p data-el="message" role="status" aria-live="polite"></p>
          <div class="pt-line">
            <small data-el="local">${icon('lock')} On this device</small>
            <button type="submit" class="pt-action" data-el="submit" disabled>${action}</button>
            <button type="button" data-el="review" hidden>Preview</button>
            <button type="button" data-el="share" hidden>Share</button>
            <a data-el="download" class="pt-action" hidden>${icon('download')}<span>Download</span></a>
          </div>
        </div>
      </form>`;
    const el = Object.fromEntries([...dialog.querySelectorAll('[data-el]')].map(element => [element.dataset.el, element]));
    const form = dialog.querySelector('form'), body = dialog.querySelector('fieldset');
    let busy = false, result = null, fileURL = '', thumbnailObserver, thumbnails;
    const followup = next(dialog.querySelector('.pt-foot'), () => result);
    followup.hidden = true;
    let review = null, reviewing = 1;
    const sources = [], order = [];
    const session = { mode, sources, order, tasks: new Set(), check, progress };

    function check() {
      if (!dialog.open || active !== dialog) throw new DOMException('Closed', 'AbortError');
    }
    function progress(message, error = false) {
      check();
      el.message.classList.toggle('pt-error', error);
      el.message.textContent = message;
    }
    function invalidate() {
      closeReview();
      if (fileURL) {
        const old = fileURL;
        setTimeout(() => URL.revokeObjectURL(old), 60000);
      }
      result = null;
      fileURL = '';
      el.download.removeAttribute('href');
      el.download.hidden = el.share.hidden = el.review.hidden = followup.hidden = true;
      el.submit.hidden = el.local.hidden = false;
      el.message.textContent = '';
    }
    function setBusy(flag) {
      busy = body.disabled = flag;
      el.submit.disabled = flag || sources.length < (merge ? 2 : 1);
      form.setAttribute('aria-busy', String(flag));
    }
    function errorMessage(error, loading = false) {
      if (!dialog.open) return;
      if (error.userMessage) progress(error.userMessage, true);
      else if (/password|encrypt/i.test(error.name + error.message)) progress('This PDF is locked. Choose an unlocked copy.', true);
      else progress(loading ? 'Could not read this file. Choose a valid PDF.' : 'Could not create the file. Try a smaller PDF or choose a different copy.', true);
    }

    // Generate just the thumbnails near the viewport, one canvas at a time.
    function stopThumbnails() {
      thumbnailObserver?.disconnect();
      destroy(session, thumbnails?.task);
      thumbnails = null;
    }
    async function preview(source) {
      const data = await openReader(source.file, session);
      if (sources[0] !== source || !dialog.open) return destroy(session, data.task);
      thumbnails = data;
      const queue = new Set();
      let drawing = false;
      async function draw() {
        if (drawing) return;
        drawing = true;
        while (queue.size && thumbnails === data) {
          const canvas = queue.values().next().value;
          queue.delete(canvas);
          if (!canvas.isConnected) continue;
          thumbnailObserver.unobserve(canvas);
          try {
            const page = await data.pdf.getPage(Number(canvas.dataset.page));
            await paintPage(page, canvas, 72, 112);
            page.cleanup();
          } catch { canvas.hidden = true; }
        }
        drawing = false;
      }
      thumbnailObserver = new IntersectionObserver(entries => {
        entries.forEach(entry => entry.isIntersecting ? queue.add(entry.target) : queue.delete(entry.target));
        draw();
      }, { root: body.parentElement, rootMargin: '120px' });
      order.forEach(row => thumbnailObserver.observe(row.canvas));
    }

    function refresh() {
      invalidate();
      const any = sources.length > 0;
      el.options.hidden = !any;
      el.copyNote.hidden = !any || !(merge || organize || mode === 'split');
      el.browse.classList.toggle('pt-small', any);
      el.browse.querySelector('span').textContent = any ? (merge ? 'Add more PDFs' : 'Change PDF') : merge ? 'Choose PDFs' : 'Choose PDF';
      el.flatten.hidden = !sources.some(source => source.hasForm);
      form.elements.flatten.required = !el.flatten.hidden;
      el.files.replaceChildren(...sources.map((source, i) => row(source, i, false)));
      if (organize) {
        el.remaining.textContent = pagesLabel(order.length);
        el.order.replaceChildren(...order.map((item, i) => row(item, i, true)));
      }
      if (merge && any) progress(sources.length === 1 ? 'Add another PDF to merge.' : `${sources.length} files · ${pagesLabel(sources.reduce((n, file) => n + file.count, 0))}`);
      setBusy(busy);
    }

    function row(item, i, page) {
      const list = page ? order : sources;
      const li = document.createElement('li');
      const label = page ? 'Page ' + (item.index + 1) : item.file.name;
      const rotation = item.rotation || 0;
      li.innerHTML = `<div class="pt-preview" aria-hidden="true">${page ? '' : icon('file')}</div><div class="pt-name"><strong></strong><small></small></div><div class="pt-actions"></div>`;
      li.querySelector('strong').textContent = label;
      li.querySelector('small').textContent = page ? (rotation ? rotation + '°' : '') : pagesLabel(item.count) + ' · ' + sizes(item.file.size);
      if (page) {
        item.canvas.style.transform = `rotate(${rotation}deg)`;
        li.firstChild.append(item.canvas);
      }
      function control(key, description, callback, disabled = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pt-' + key;
        button.title = description;
        button.setAttribute('aria-label', description + ' · ' + label);
        button.innerHTML = icon(key);
        button.disabled = disabled;
        button.onclick = callback;
        li.lastChild.append(button);
      }
      function focus(position, key) {
        const target = (page ? el.order : el.files).children[position];
        const button = target?.querySelector('.pt-' + key + ':enabled') || target?.querySelector('button:enabled') || el.browse;
        button.focus({ preventScroll: true });
        button.scrollIntoView({ block: 'nearest' });
      }
      function move(n, key) {
        list.splice(i, 1);
        list.splice(i + n, 0, item);
        refresh();
        focus(i + n, key);
        progress(`${label} moved to position ${i + n + 1}.`);
      }
      if (page || merge) {
        control('up', 'Move up', () => move(-1, 'up'), i === 0);
        control('down', 'Move down', () => move(1, 'down'), i === list.length - 1);
      }
      if (page) control('rotate', 'Rotate clockwise', () => {
        item.rotation = (rotation + 90) % 360;
        refresh();
        focus(i, 'rotate');
      });
      control('remove', 'Remove', () => {
        list.splice(i, 1);
        if (!page) {
          destroy(session, item.task);
          if (organize) { stopThumbnails(); order.length = 0; }
        }
        refresh();
        focus(Math.min(i, list.length - 1), 'remove');
      }, page && list.length === 1);
      return li;
    }

    function resetOrder() {
      stopThumbnails();
      order.length = 0;
      const source = sources[0];
      for (let index = 0; index < source.count; index++) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        canvas.dataset.page = index + 1;
        order.push({ index, canvas, rotation: 0 });
      }
      preview(source).catch(() => { /* Page controls work without thumbnails. */ });
    }
    async function add(files) {
      if (busy || !files.length) return;
      if (!merge && files.length > 1) return progress('Choose a single PDF for this tool.', true);
      invalidate();
      setBusy(true);
      try {
        const failed = [];
        for (const file of files) {
          try {
            if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') throw fault('Choose a PDF file.');
            progress('Opening ' + file.name + '…');
            const source = { file };
            if (['images', 'compress', 'text'].includes(mode)) {
              Object.assign(source, await openReader(file, session));
              source.count = source.pdf.numPages;
            } else {
              const doc = await loadPDF(file);
              source.count = doc.getPageCount();
              if (merge || organize || mode === 'split') {
                const form = doc.catalog.getAcroForm();
                source.hasForm = Boolean(form && form.getFields().length);
              }
            }
            check();
            if (!source.count) throw fault('This PDF has no pages.');
            if (!merge) {
              destroy(session, sources[0]?.task);
              sources.length = 0;
              if (form.elements.range) form.elements.range.value = '';
            }
            sources.push(source);
            form.elements.flatten.checked = false;
            if (organize) resetOrder();
          } catch (error) {
            if (!merge || !dialog.open) throw error;
            failed.push(file.name);
          }
        }
        refresh();
        if (failed.length) progress('Skipped unreadable files. Check the list before merging. ' + failed.join(', '), true);
      } catch (error) {
        if (dialog.open) { refresh(); errorMessage(error, true); }
      } finally {
        setBusy(false);
      }
    }
    function showResult({ blob, extension = 'pdf', note = '' }) {
      const stem = merge ? 'Merged' : sources[0].file.name.replace(/\.pdf$/i, '').slice(0, 100) + '-' + mode;
      result = new File([blob], stem + '.' + extension, { type: blob.type });
      fileURL = URL.createObjectURL(result);
      el.download.href = fileURL;
      el.download.download = result.name;
      el.download.querySelector('span').textContent = 'Download ' + extension.toUpperCase();
      el.submit.hidden = el.local.hidden = true;
      el.download.hidden = false;
      el.review.hidden = followup.hidden = extension !== 'pdf';
      el.share.hidden = !(navigator.share && navigator.canShare?.({ files: [result] }));
      progress(result.name + ' · ' + (note || sizes(blob.size)));
      el.download.focus({ preventScroll: true });
    }

    // Open a reader only if the user requests a preview. Never navigate to
    // the blob URL, so the PWA remains open and the file actions stay visible.
    function closeReview() {
      destroy(session, review?.task);
      review = null;
      body.parentElement.hidden = false;
      el.preview.hidden = true;
      el.sheet.width = el.sheet.height = 1;
    }
    async function reviewPage(number) {
      const current = review;
      el.previous.disabled = el.next.disabled = true;
      el.counter.textContent = number + ' / ' + current.pdf.numPages;
      try {
        const page = await current.pdf.getPage(number);
        if (current !== review) return;
        await paintPage(page, el.sheet, 180, 1600);
        page.cleanup();
        if (current !== review) return;
        reviewing = number;
        el.previous.disabled = number === 1;
        el.next.disabled = number === current.pdf.numPages;
      } catch {
        if (current === review && dialog.open) {
          el.back.click();
          progress('Preview unavailable. You can still download your file.', true);
        }
      }
    }
    el.review.onclick = async () => {
      const target = result;
      el.review.disabled = true;
      try {
        const data = await openReader(target, session);
        if (target !== result || !dialog.open) return destroy(session, data.task);
        review = data;
        el.review.hidden = body.parentElement.hidden = true;
        el.preview.hidden = false;
        el.back.focus();
        await reviewPage(1);
      } catch {
        if (dialog.open && result === target) progress('Preview unavailable. You can still download your file.', true);
      } finally { el.review.disabled = false; }
    };
    el.back.onclick = () => {
      closeReview();
      el.review.hidden = false;
      el.review.focus();
    };
    el.next.onclick = () => reviewPage(reviewing + 1);
    el.previous.onclick = () => reviewPage(reviewing - 1);
    el.share.onclick = async () => {
      if (!result) return;
      try { await navigator.share({ files: [result] }); }
      catch (error) {
        if (error.name !== 'AbortError' && dialog.open) progress('Sharing unavailable. Download the file and attach it in your app.', true);
      }
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (busy || el.submit.disabled || result) return;
      const values = Object.fromEntries(new FormData(form));
      setBusy(true);
      progress('Preparing your file…');
      try {
        await tick();
        const output = await build(session, values);
        check();
        showResult(output);
      } catch (error) { errorMessage(error); }
      finally { setBusy(false); }
    };
    body.oninput = invalidate;
    el.browse.onclick = () => el.picker.click();
    el.picker.onchange = () => { add([...el.picker.files]); el.picker.value = ''; };
    el.close.onclick = () => dialog.close();
    if (organize) {
      el.reset.onclick = () => { resetOrder(); refresh(); };
      el.rotateAll.onclick = () => { order.forEach(row => row.rotation = (row.rotation + 90) % 360); refresh(); };
    }
    dialog.ondragover = event => { event.preventDefault(); el.browse.classList.add('pt-over'); };
    dialog.ondragleave = () => el.browse.classList.remove('pt-over');
    dialog.ondrop = event => {
      event.preventDefault();
      event.stopPropagation();
      el.browse.classList.remove('pt-over');
      add([...event.dataTransfer.files]);
    };
    dialog.onclose = () => {
      invalidate();
      stopThumbnails();
      session.tasks.forEach(task => destroy(session, task));
      if (active === dialog) active = null;
      dialog.remove();
    };
    document.body.append(dialog);
    dialog.showModal();
    if (initialFiles?.length) add([...initialFiles]);
  }
  globalThis.PdfTools = {open, next};
})();
