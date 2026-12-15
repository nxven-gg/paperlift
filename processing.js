// Shared by the worker and the synchronous fallback for older browsers.
const Processing = (() => {
  // Source canvases are immutable after import. Keep at most one small
  // aligned preview in the worker while the user compares ink settings.
  const previewLimit = 1920;
  const imageIds = new WeakMap();
  let nextImageId = 0, lastSheet, expiry;
  function run(source, options) {
    if (options.detect) {
      const points = Scan.detect(source);
      return points && {points, mids:Scan.trace(source,points), receipt:Scan.isReceipt(source,points),
        review:Scan.needsCropReview(source,points)};
    }
    const {points,mids,automatic,receipt,angle,filter,rotation,strength,digital} = options;
    const flatten = !digital && (options.flatten ?? automatic);
    const key = options.imageId && JSON.stringify([options.imageId,points,mids,angle,automatic,receipt,flatten,digital,options.photo]);
    let aligned = key && key === lastSheet?.key ? lastSheet.image : null;
    let tableAligned = !!aligned && lastSheet.tableAligned;
    clearTimeout(expiry);
    lastSheet = null;
    if (!aligned) {
      const model = flatten ? Flatten.analyze(source,points,mids,receipt) : null;
      tableAligned = model?.kind === 'grid';
      const sheet = Scan.straighten(source,points,mids,automatic && !receipt ? .004 : 0,
        flatten && automatic && !receipt,model,!digital && (automatic || options.photo));
      // The internal frame or baselines already establish the orientation.
      aligned = Scan.deskew(sheet,angle,!digital && !model);
    }
    const result = Scan.finish(aligned,filter,rotation,strength,!digital && Math.max(source.width,source.height)<1550);
    // The result itself transfers ownership to the browser and detaches.
    if (key && aligned !== result && aligned.width*aligned.height <= 2800000) {
      lastSheet = {key,image:aligned,tableAligned};
      expiry = setTimeout(()=>{ lastSheet = null; },15000);
    }
    if (result !== source) result.tableAligned = tableAligned;
    return result;
  }

  let thread, serial = 0, workerBitmaps = false;
  const pending = new Map();
  const supported = typeof Worker !== 'undefined' && location.protocol !== 'file:';
  const bitmaps = typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';
  function stop() {
    thread?.terminate();
    thread = null;
    for (const {reject} of pending.values()) reject(new Error('Scan worker unavailable'));
    pending.clear();
  }

  async function process(source,options) {
    if (supported && thread !== null) {
      try {
        if (!thread) {
          thread = new Worker('scan-worker.js');
          thread.onerror = stop;
          thread.onmessageerror = stop;
          thread.onmessage = ({data}) => {
            if (data.ready) {
              workerBitmaps = data.bitmaps;
              return;
            }
            const entry = pending.get(data.id);
            pending.delete(data.id);
            if (data.error) entry?.reject(new Error(data.error));
            else entry?.resolve(data);
          };
        }
        const id = ++serial;
        const {width,height} = source;
        const bitmap = workerBitmaps && bitmaps && await createImageBitmap(source);
        if (!thread) { bitmap?.close(); throw new Error('Worker stopped'); }
        const bytes = bitmap ? null : Scan.pixels(source).getImageData(0,0,width,height).data;
        const {result,tableAligned} = await new Promise((resolve,reject) => {
          pending.set(id,{resolve,reject});
          const preview = !options.detect && Math.max(width,height) <= previewLimit;
          if (preview && !imageIds.has(source)) imageIds.set(source,++nextImageId);
          const job = preview ? {...options,imageId:imageIds.get(source)} : options;
          thread.postMessage({id,bitmap,bytes,width,height,options:job},[bitmap || bytes.buffer]);
        });
        if (options.detect) return result;
        const canvas = Scan.canvas(result.width,result.height);
        canvas.tableAligned = !!tableAligned;
        if (result.bytes) Scan.pixels(canvas).putImageData(new ImageData(result.bytes,result.width,result.height),0,0);
        else {
          Scan.pixels(canvas).drawImage(result,0,0);
          result.close();
        }
        return canvas;
      } catch {
        stop();
      }
    }
    await new Promise(resolve => setTimeout(resolve,0));
    return run(source,options);
  }
  return {run,process,previewLimit, get supported() { return supported && thread !== null; }};
})();
