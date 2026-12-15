# Paperlift

[Open Paperlift](https://nxven-gg.github.io/paperlift/) to scan, edit and organize documents. The scanner and PDF tools run locally in the browser. Install the app from the header or use the site directly.

## Capture a page

1. Choose **Use camera**, **Upload files**, or drag files onto the scanner. Leave visible space around all four edges of the sheet. **Try a sample** opens a practice page.
2. A live outline shows the estimated paper boundary on supported browsers. **Take photo** saves the frame at the moment you tap. On supported cameras **HD** also requests a still photo and uses it if the scene matches and the quality checks pass. Turn HD off to skip the wait. For small print you can also choose **Device camera** or upload an original. Optional **Auto snap** waits for a steady outline and two clear focus readings.
3. Review the result with **Original** and **Zoom**. If a fold or similar-colored surface confused detection, use **Adjust edges**. Drag the corners and the square handles at the curved edges. Moved squares stay pinned. **Full photo** restores all of the source. When the crop is uncertain, confirm it before exporting. A small crop shows the number of pixels captured before enlargement. Use **Retake** on mobile or **Replace photo** on desktop to substitute a higher-resolution original. You can undo the last replacement before adding marks.
4. **Sharp** is the default for photos of documents. It boosts small print while preserving pen colors. **Clean** gives a softer result. **Receipt** increases contrast on faded thermal print. **Color** preserves the original tones. **Gray** and **B&W** remove color. Change ink strength and fine rotation as needed. Finish geometry changes before placing marks.
5. Add pages and choose one size and orientation for the whole document. **Fit scan** instead gives each page the proportions of its scan. Choose **Export PDF**, then **Download PDF** or **Share PDF**. The share button appears when the browser can share a PDF file.

Image processing uses a background worker with a pixel-buffer path on browsers without worker canvases. Paperlift keeps up to 14 megapixels and a 4,608-pixel long edge per source photo. Detail, editing and export use full processing resolution. **Sharp** and **Clean** remove isolated specks on blank paper. Check tiny, isolated marks using **Original** or switch to **Color** to keep them. **Flatten curves** uses printed borders and table dividers on forms, repeated rules on lined sheets and changing text angles on long receipts. When Paperlift finds a grid, it follows each printed divider separately and shows **Table aligned** under the preview. Turn off **Flatten curves** if the print looks distorted. When the browser supports lossless compression, Receipt, Gray and B&W exports preserve the processed gray pixels without a JPEG pass. Very sharp folds, obscured text, clipped edges, blur and extreme shadows may need a new photo. The app does not invent unreadable text.

The help panel includes English and Bahasa Melayu instructions. [Print the A4 pen test](assets/pen-test.pdf), fill in the 12 rows with made-up data, and check the headings, corners and ink in the exported PDF.

## PDF tools

| Tool | What it does |
| --- | --- |
| Merge PDF | Combine files in a chosen order. |
| Split PDF | Extract ranges or download separate PDFs in a ZIP. |
| Organize pages | Reorder, rotate and remove pages. |
| Compress PDF | Reduce scanned file size with a choice of three qualities. Produces an image-only copy. |
| Images to PDF | Keep full images in original color. Use the scanner for automatic cropping. |
| PDF to images | Save selected pages as JPG or PNG, with a ZIP for multiple images. |
| Edit & sign | Place text, fillable PDF fields, freehand drawings and handwritten signatures. |
| Crop PDF | Adjust a page in the scanner. |
| Searchable PDF | Add an invisible text layer using on-device English or Malay recognition. |
| Page numbers | Add a sequence to selected pages. |
| Watermark | Add a text stamp with adjustable angle and opacity. |
| PDF to text | Save a selectable text layer as a TXT file. Run OCR first for image-only pages. |

Use the menu on a finished PDF to continue directly in another tool. Keep the original document. Page-copy tools preserve printed vectors and text, but can omit navigation, bookmarks, signatures and internal links. Forms may require approval to flatten. Importing a PDF into the **scanner** renders up to 32 pages as images, including any pre-existing fields. Fields added with Paperlift stay fillable on direct scanner export. OCR works best on printed text and may misread names, numbers or handwriting. Check the visible scan.

## Save, share and pair

Scans stay in the tab. Save before leaving. **Share editable copy** offers three options.

- **Save editable file** stores the corrected page images and editable marks in a `.paperlift` file. Choose **Open project** to resume.
- **Embedded link** puts a small document in a URL fragment. Send the entire link.
- **Short link** encrypts a copy locally and uploads it to ntfy.sh when requested. Anyone with the link can open it until expiry. Size limits may require a smaller copy. Each recipient gets a separate revision.

On a computer, choose **Scan with phone**, scan the QR code and keep the pairing dialog open. On the phone, capture or choose several photos, then tap **Send to computer**. Pairing lasts 15 minutes and uses the encrypted temporary relay. Phone pairing and short links require a network connection.

## Install and develop

On iPhone or iPad open the site in Safari and use **Share → Add to Home Screen**. On Android use **Install app** or the Chrome menu. Desktop browsers with installation support offer their own install flow. The app and PDF tools are cached after the first successful online load. Text recognition assets are fetched on first use per language. Offline availability depends on browser storage.

Serve the repository root with `python -m http.server 8000 --bind 127.0.0.1` and open `http://127.0.0.1:8000/`. GitHub Pages publishes from the root of `main`. Camera access and workers need a secure context or localhost for full functionality. Increment the cache version in `sw.js` when changing deployed files.

Run `python tests/smoke.py` and `python tests/camera-focus.py` with Playwright, Chromium, WebKit and pypdf installed. The tests start a loopback server and use synthetic pages. Verify camera permissions and native file sharing on real devices as well.

Third-party code and data include PDF.js, pdf-lib, Tesseract.js and its English and Malay language data, QRCode Generator, Lucide, Inter and Manrope. See the licenses in `pdf-reader/`, `pdf-tools/`, `ocr/`, `assets/` and `qrcode.LICENSE`.
