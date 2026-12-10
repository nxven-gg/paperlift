# Paperlift

[Open Scan studio](https://nxven-gg.github.io/paperlift/)

Capture a document with the rear camera or add photos. Paperlift looks for the paper outline, corrects perspective, and follows bowed edges. When a ruled notebook spread has a clear gutter and one page dominates the frame, Paperlift can exclude the facing page. Choose **Adjust edges** to drag a corner with a magnified view. Use **Curved edges** to show the extra edge handles, or **Undo** to revert a move. **Inspect detail** shows the full-resolution scan.

## Capture and export

Choose one paper size and orientation for the entire export. Paperlift centers pages at their original proportions. You can also import an existing PDF as scanned pages. In **Edit & sign**, choose **Rebuild searchable PDF** to retain the visible page and add selectable text with local OCR. OCR uses the English model and works best with clear Latin-script text. Imported PDF forms and existing text become part of the page image. Fields added in Paperlift remain fillable.

Choose **Scan with phone** on the computer and scan the QR with your phone camera. Open the link, capture or choose several photos, then choose **Send to computer**. The QR capture screen uses the same tap-to-capture camera as the main workspace. Keep the pairing window open while the photos arrive. Pairing lasts 15 minutes. Paperlift uses the same temporary encrypted relay as short links and applies scan cleanup after the photos reach the computer.

Paperlift captures the displayed camera frame as soon as you tap **Take photo**, then straightens it. The focus guide samples detail in the live preview. For a full-resolution still, open the device camera or import its original photo. Processing retains up to 14 megapixels and a 4,608-pixel long edge per page. Clean, grayscale, and black-and-white modes help with different originals.

Choose **Edit & sign** to add text, interactive form fields, drawings, or a handwritten signature. Place marks on the page, select them to edit or move them, and use **Undo edit** to reverse a change. Reorder pages and choose **Download PDF**. PDF readers with form support can fill the exported fields. Browser tabs hold scans in memory. Save an editable file to keep working after you close the tab.

## Share a copy

Choose **Share editable copy**. The recipient can fill fields, draw, sign, and download their copy or share a new revision.

- **Short link** encrypts the project in the browser and sends the ciphertext to ntfy.sh when you choose the upload action. The link contains the decryption key. Anyone who receives it can open the copy until the displayed expiry. The temporary service has size and availability limits. When needed, Paperlift offers a smaller sharing copy.
- **Embedded link** carries a smaller project in the URL fragment. Send the complete link to the recipient.
- **Save editable file** keeps the full-resolution corrected pages and their editable marks together in a `.paperlift` file. Open it with **Open project**.

## Run or publish

In Chrome on desktop, choose **Install** on Paperlift or use the install icon in the address bar. On Android, open Chrome's menu and choose **Add to Home screen** to install Paperlift. The app opens in its own window.

Serve the repository root on localhost, open `index.html` directly, or publish it with GitHub Pages from `main` and `/(root)`. Live camera access requires a compatible browser and camera permission. All application assets are served with the site.
