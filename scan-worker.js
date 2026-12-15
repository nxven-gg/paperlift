const nativeCanvas = typeof OffscreenCanvas !== 'undefined';
if (!nativeCanvas) importScripts('pixel-surface.js');
importScripts('clarity.js','scan.js','flatten.js','processing.js');
self.postMessage({ready:true, bitmaps:nativeCanvas && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function'});
self.onmessage = ({data:{id,bitmap,bytes,width,height,options}}) => {
  try {
    let source;
    if (!nativeCanvas) source = new PixelSurface(width,height,bytes);
    else {
      source = Scan.canvas(width,height);
      if (bitmap) {
        Scan.pixels(source).drawImage(bitmap,0,0);
        bitmap.close();
      } else Scan.pixels(source).putImageData(new ImageData(bytes,width,height),0,0);
    }
    const output = Processing.run(source,options);
    if (options.detect) self.postMessage({id,result:output});
    else if (nativeCanvas && bitmap) {
      const result = output.transferToImageBitmap();
      self.postMessage({id,tableAligned:output.tableAligned,result},[result]);
    } else {
      const bytes = nativeCanvas ? Scan.pixels(output).getImageData(0,0,output.width,output.height).data : output.bytes;
      self.postMessage({id,tableAligned:output.tableAligned,result:{width:output.width,height:output.height,bytes}},[bytes.buffer]);
    }
  } catch (error) {
    self.postMessage({id,error:error.message});
  }
};
