/* ─── QRCode API Shim ────────────────────────────────────────────────────────
   qrcodejs2 exposes:  new QRCode(element, options)
   app.js expects  :  QRCode.toCanvas(canvas, url, opts) → Promise
                      QRCode.toDataURL(url, opts)         → Promise<dataURL>
   This shim adds those two static methods on top of qrcodejs2.
   ─────────────────────────────────────────────────────────────────────────── */

(function () {
  const _CorrectLevel = { L: 1, M: 0, Q: 3, H: 2 };

  function ecLevel(str) {
    return _CorrectLevel[str] ?? _CorrectLevel['M'];
  }

  /* QRCode.toCanvas(canvasEl, text, opts) → Promise<void> */
  QRCode.toCanvas = function (canvas, text, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        canvas.width  = opts.width  || 256;
        canvas.height = opts.width  || 256;

        // Clear old QR instance attached to canvas
        if (canvas._qrInstance) {
          canvas._qrInstance.clear();
          canvas._qrInstance.makeCode(text);
          resolve();
          return;
        }

        const instance = new QRCode(canvas, {
          text,
          width:         opts.width  || 256,
          height:        opts.width  || 256,
          colorDark:     opts.color?.dark  || '#000000',
          colorLight:    opts.color?.light || '#ffffff',
          correctLevel:  ecLevel(opts.errorCorrectionLevel),
        });

        canvas._qrInstance = instance;

        // Give it a tick to render
        setTimeout(resolve, 50);
      } catch (e) {
        reject(e);
      }
    });
  };

  /* QRCode.toDataURL(text, opts) → Promise<string> */
  QRCode.toDataURL = function (text, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        const container = document.createElement('div');
        container.style.cssText = 'position:absolute;left:-9999px;top:-9999px;';
        document.body.appendChild(container);

        const size = opts.width || 256;

        const instance = new QRCode(container, {
          text,
          width:        size,
          height:       size,
          colorDark:    opts.color?.dark  || '#000000',
          colorLight:   opts.color?.light || '#ffffff',
          correctLevel: ecLevel(opts.errorCorrectionLevel),
        });

        // qrcodejs2 renders async via image; grab the canvas it creates
        setTimeout(() => {
          try {
            const cvs = container.querySelector('canvas');
            if (cvs) {
              resolve(cvs.toDataURL('image/png'));
            } else {
              // fallback: grab img src it generated
              const img = container.querySelector('img');
              resolve(img ? img.src : '');
            }
          } catch (e) {
            reject(e);
          } finally {
            document.body.removeChild(container);
          }
        }, 100);
      } catch (e) {
        reject(e);
      }
    });
  };
})();
