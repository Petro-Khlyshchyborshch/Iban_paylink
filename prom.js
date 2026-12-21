// Розпізнавання замовлення Prom (PDF або скріншот) прямо в браузері.
// PDF з Prom — це картинка, тому: pdf.js малює сторінку -> tesseract.js розпізнає текст (укр.)
// -> з тексту беремо номер замовлення, товари та суму "Всього".
(function (root) {
  const TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  const PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

  // Символ ₴ tesseract читає як "2", приклеєну до числа: "250 ₴" -> "2502".
  // На зображенні перед ₴ є пробіл, тож якщо остання "цифра" стоїть помітно далі від попередньої — це ₴.
  function fixWord(w) {
    const s = w.symbols || [];
    const t = s.map(x => x.text).join('') || w.text;
    if (s.length >= 3 && /\d{3}$/.test(t)) {
      const a = s[s.length - 3].bbox, b = s[s.length - 2].bbox, c = s[s.length - 1].bbox;
      const h = Math.max(1, c.y1 - c.y0);
      const gapLast = c.x0 - b.x1, gapPrev = b.x0 - a.x1;
      if (gapLast > h * 0.3 && gapLast > gapPrev * 2.5) return t.slice(0, -1) + ' ₴';
    }
    return t;
  }

  function linesFromData(data) {
    const out = [];
    for (const bl of data.blocks || [])
      for (const p of bl.paragraphs || [])
        for (const l of p.lines || [])
          out.push({ w: (l.words || []).map(w => ({ t: fixWord(w), x0: w.bbox ? w.bbox.x0 : 0 })) });
    for (const l of out) l.t = l.w.map(w => w.t).join(' ').replace(/\s+/g, ' ').trim();
    return out.filter(l => l.t);
  }

  const num = s => +String(s).replace(/\s/g, '').replace(',', '.');

  // Розбір тексту замовлення Prom
  function parseOrder(rows) {
    rows = rows.map(l => typeof l === 'string' ? { t: l, w: null } : l);
    const lines = rows.map(l => l.t);
    const r = { order: '', items: [], total: '' };
    const txt = lines.join('\n');
    // номер замовлення: перше число з 6+ цифр після "Замовлення"
    const iz = lines.findIndex(l => /замовлення\s*:/i.test(l) && !/інформац/i.test(l));
    for (let i = Math.max(0, iz); i < Math.min(lines.length, iz + 3); i++) {
      const m = lines[i].match(/(\d{6,12})/);
      if (m) { r.order = m[1]; break; }
    }
    // товари: від "Товари в замовленні" до "Артикул"/"шт." — назва кожного товару
    const it = lines.findIndex(l => /товари\s+в\s+замовлен/i.test(l));
    if (it >= 0) {
      // ліва межа колонки з назвою: там, де починається "Артикул" (зліва — номер і фото товару)
      const ar = rows.findIndex((l, i) => i > it && /артикул/i.test(l.t));
      const left = ar >= 0 && rows[ar].w ? (rows[ar].w.find(w => /артикул/i.test(w.t)) || rows[ar].w[0]).x0 - 20 : null;
      const QTY = /шт\.?\s*[хx×*]|\d\s*шт\b|(^|\s)шт\.?(\s|$)/i;
      const QTYV = /(\d+)\s*шт\.?\s*[хx×*]?\s*(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₴?(?:\s+(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₴?)?/i;
      let name = [];
      const items = [];
      const flush = () => { const n = name.join(' ').replace(/\s+/g, ' ').trim(); if (n.length > 2) items.push({ name: n, qty: '', price: '' }); name = []; };
      for (let i = it + 1; i < lines.length; i++) {
        const orig = lines[i];
        if (/^\d+\s+товар|^всього/i.test(orig)) break;
        if (/артикул/i.test(orig)) { flush(); continue; }
        if (QTY.test(orig) || /₴/.test(orig)) {
          flush();
          const last = items[items.length - 1];
          const q = orig.match(/(\d+)\s*шт/i);
          if (q && last && !last.qty) {
            const qty = +q[1];
            const rest = orig.slice(orig.search(/шт/i) + 2);
            const ns = (rest.match(/\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/g) || []).map(num).filter(n => n > 0);
            let price = ns[0], sum = ns.length > 1 ? ns[ns.length - 1] : NaN;
            // ціну за шт. звіряємо з сумою рядка (₴ іноді читається як зайва цифра "2")
            if (sum && price && Math.abs(price * qty - sum) > 0.01) price = sum / qty;
            if (price) { last.qty = String(qty); last.price = String(Math.round(price * 100) / 100); }
          }
          continue;
        }
        let l = orig;
        if (left !== null && rows[i].w) l = rows[i].w.filter(w => w.x0 >= left).map(w => w.t).join(' ').trim();
        else if (!name.length) l = l.replace(/^\d{1,2}\s+/, '');
        if (!/[A-Za-zА-яІіЇїЄєҐґ]{2}/.test(l)) continue;
        name.push(l);
      }
      flush();
      r.items = items;
    }
    // сума: рядок "Всього"
    const tl = lines.find(l => /^всього/i.test(l));
    const m = tl && tl.match(/(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₴?\s*$/);
    if (m) r.total = String(num(m[1]));
    r.ok = !!(r.total && +r.total > 0);
    r.text = txt;
    return r;
  }

  // ---- лише в браузері ----
  const loaded = {};
  function load(src) {
    return loaded[src] || (loaded[src] = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.onload = res;
      s.onerror = () => { delete loaded[src]; rej(new Error('Не вдалося завантажити ' + src.split('/')[4] + '. Потрібен інтернет при першому використанні.')); };
      document.head.append(s);
    }));
  }

  // Сіре зображення; темний фон (як у Prom) інвертуємо в чорне на білому
  function prepare(src, w, h) {
    const W = 1080, k = W / w, c = document.createElement('canvas');
    c.width = W; c.height = Math.round(h * k);
    const g = c.getContext('2d'); g.drawImage(src, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height), p = d.data;
    let sum = 0;
    for (let i = 0; i < p.length; i += 4) { const y = (p[i] * 299 + p[i + 1] * 587 + p[i + 2] * 114) / 1000; p[i] = p[i + 1] = p[i + 2] = y; sum += y; }
    if (sum / (p.length / 4) < 110) for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = 255 - p[i];
    g.putImageData(d, 0, 0);
    return c;
  }

  async function pagesOf(file) {
    if (/pdf/i.test(file.type) || /\.pdf$/i.test(file.name || '')) {
      await load(PDFJS);
      root.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
      const pdf = await root.pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
      const out = [];
      for (let n = 1; n <= Math.min(pdf.numPages, 3); n++) {
        const page = await pdf.getPage(n), vp0 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 1080 / vp0.width });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        out.push(prepare(c, c.width, c.height));
      }
      return out;
    }
    const bmp = await createImageBitmap(file);
    return [prepare(bmp, bmp.width, bmp.height)];
  }

  let worker = null;
  async function recognizeFile(file, onStep) {
    onStep && onStep('Готую файл…');
    const pages = await pagesOf(file);
    await load(TESS);
    if (!worker) {
      onStep && onStep('Завантажую розпізнавання (перший раз — кілька МБ)…');
      worker = await root.Tesseract.createWorker('ukr', 1, {
        logger: m => { if (m.status === 'recognizing text' && onStep) onStep('Розпізнаю текст… ' + Math.round(m.progress * 100) + '%'); }
      });
      await worker.setParameters({ tessedit_pageseg_mode: '4' });
    }
    let lines = [];
    for (const c of pages) {
      const { data } = await worker.recognize(c, {}, { blocks: true });
      lines = lines.concat(linesFromData(data));
    }
    return parseOrder(lines);
  }

  root.PromOrder = { fixWord, linesFromData, parseOrder, recognizeFile };
})(typeof window !== 'undefined' ? window : globalThis);
