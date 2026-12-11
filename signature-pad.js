// Unterschrift mit Finger, Stift oder Maus in ein <canvas>. Wird vom Aufnahmeantrag
// (antrag.js) und von der Gegenzeichnung im Adminbereich (admin.js) benutzt.
//
//   const pad = new SignaturePad(canvas, { onChange: (empty) => … });
//   pad.isEmpty(), pad.clear(), pad.toDataUrl()
//
// Gespeichert werden die Striche, nicht die Pixel: So bleibt die Unterschrift beim Drehen
// des Handys erhalten, und toDataUrl() liefert ein eng zugeschnittenes PNG mit
// durchsichtigem Hintergrund, das im PDF direkt auf der Linie sitzt.
(() => {
  const INK = "#14215a";
  const LINE_WIDTH = 2.6;
  const EXPORT_MAX_WIDTH = 640;
  const EXPORT_PADDING = 6;

  class SignaturePad {
    constructor(canvas, { onChange } = {}) {
      this.canvas = canvas;
      this.context = canvas.getContext("2d");
      this.strokes = [];
      this.current = null;
      this.onChange = onChange || (() => {});

      canvas.addEventListener("pointerdown", (event) => this.start(event));
      canvas.addEventListener("pointermove", (event) => this.move(event));
      ["pointerup", "pointercancel", "pointerleave"].forEach((type) => canvas.addEventListener(type, () => this.end()));

      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
      this.resize();
    }

    point(event) {
      const box = this.canvas.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    }

    start(event) {
      if (event.button > 0) return;
      event.preventDefault();
      this.canvas.setPointerCapture?.(event.pointerId);
      this.current = [this.point(event)];
      this.strokes.push(this.current);
      this.draw();
    }

    move(event) {
      if (!this.current) return;
      event.preventDefault();
      // Bei schnellen Bewegungen liefern manche Geräte mehrere Punkte pro Ereignis.
      const events = event.getCoalescedEvents?.() || [event];
      events.forEach((item) => this.current.push(this.point(item)));
      this.draw();
    }

    end() {
      if (!this.current) return;
      this.current = null;
      this.onChange(this.isEmpty());
    }

    resize() {
      const ratio = window.devicePixelRatio || 1;
      const { width, height } = this.canvas.getBoundingClientRect();
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.draw();
    }

    paint(context, offsetX = 0, offsetY = 0, scale = 1) {
      context.lineCap = "round";
      context.lineJoin = "round";
      context.strokeStyle = INK;
      context.fillStyle = INK;
      context.lineWidth = LINE_WIDTH * scale;

      this.strokes.forEach((stroke) => {
        const at = (p) => [(p.x - offsetX) * scale, (p.y - offsetY) * scale];

        if (stroke.length === 1) {
          const [x, y] = at(stroke[0]);
          context.beginPath();
          context.arc(x, y, (LINE_WIDTH * scale) / 2, 0, Math.PI * 2);
          context.fill();
          return;
        }

        // Weiche Linie: jeweils zur Mitte zwischen zwei Punkten kurven.
        context.beginPath();
        context.moveTo(...at(stroke[0]));
        for (let i = 1; i < stroke.length - 1; i += 1) {
          const [x1, y1] = at(stroke[i]);
          const [x2, y2] = at(stroke[i + 1]);
          context.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
        }
        context.lineTo(...at(stroke[stroke.length - 1]));
        context.stroke();
      });
    }

    draw() {
      const { width, height } = this.canvas.getBoundingClientRect();
      this.context.clearRect(0, 0, width, height);
      this.paint(this.context);
    }

    // Leer gilt auch ein einzelner Tipp oder ein winziger Strich.
    isEmpty() {
      const points = this.strokes.flat();
      if (points.length < 6) return true;
      const xs = points.map((p) => p.x);
      const ys = points.map((p) => p.y);
      return Math.max(...xs) - Math.min(...xs) < 24 && Math.max(...ys) - Math.min(...ys) < 12;
    }

    clear() {
      this.strokes = [];
      this.current = null;
      this.draw();
      this.onChange(true);
    }

    toDataUrl() {
      if (this.isEmpty()) return "";
      const points = this.strokes.flat();
      const pad = LINE_WIDTH + EXPORT_PADDING;
      const left = Math.min(...points.map((p) => p.x)) - pad;
      const top = Math.min(...points.map((p) => p.y)) - pad;
      const width = Math.max(...points.map((p) => p.x)) + pad - left;
      const height = Math.max(...points.map((p) => p.y)) + pad - top;
      const scale = Math.min(2, EXPORT_MAX_WIDTH / width);

      const output = document.createElement("canvas");
      output.width = Math.ceil(width * scale);
      output.height = Math.ceil(height * scale);
      this.paint(output.getContext("2d"), left, top, scale);
      return output.toDataURL("image/png");
    }
  }

  window.SignaturePad = SignaturePad;
})();
