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
    const raw = [];
    for (const bl of data.blocks || [])
      for (const p of bl.paragraphs || [])
        for (const l of p.lines || []) {
          const w = (l.words || []).map(w => ({ t: fixWord(w), x0: w.bbox ? w.bbox.x0 : 0 }));
          const b = l.bbox || { y0: 0, y1: 0 };
          if (w.length) raw.push({ w, y0: b.y0, y1: b.y1 });
        }
    // упорядковуємо за висотою на сторінці і зливаємо фрагменти одного рядка (ліва й права колонки)
    raw.sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1));
    const out = [];
    for (const l of raw) {
      const prev = out[out.length - 1], c = (l.y0 + l.y1) / 2;
      const xr = w => [Math.min(...w.map(x => x.x0)), Math.max(...w.map(x => x.x0))];
      const [a0, a1] = prev ? xr(prev.w) : [0, 0], [b0, b1] = xr(l.w);
      const sideBySide = prev && (b0 > a1 || a0 > b1);
      if (prev && sideBySide && c > prev.y0 && c < prev.y1 && (prev.y0 + prev.y1) / 2 > l.y0 && (prev.y0 + prev.y1) / 2 < l.y1) {
        prev.w = prev.w.concat(l.w); prev.y0 = Math.min(prev.y0, l.y0); prev.y1 = Math.max(prev.y1, l.y1);
      } else out.push({ w: l.w.slice(), y0: l.y0, y1: l.y1 });
    }
    for (const l of out) { l.w.sort((a, b) => a.x0 - b.x0); l.t = l.w.map(w => w.t).join(' ').replace(/\s+/g, ' ').trim(); }
    return out.filter(l => l.t);
  }

  // Ціна за шт. і сума рядка: шукаємо пару чисел, де ціна × кількість = сума
  // (₴ іноді читається як зайва "2" або окрема "2"/"г"/"е", тисячі можуть бути через пробіл)
  function priceFrom(rest, qty) {
    const tk = (rest.match(/\d+/g) || []);
    const cand = [];
    for (let i = 0; i < tk.length; i++) {
      let v = '';
      for (let j = i; j < tk.length; j++) {
        if (j > i && tk[j].length !== 3) break;
        v += tk[j];
        cand.push({ i, j, v: +v });
        if (/2$/.test(v) && v.length > 1) cand.push({ i, j, v: +v.slice(0, -1) });
      }
    }
    let best = null;
    for (const a of cand) for (const b of cand)
      if (b.i > a.j && a.v > 0 && Math.abs(a.v * qty - b.v) < 0.01 && (!best || b.v > best.s)) best = { p: a.v, s: b.v };
    if (best) return best.p;
    return tk.length ? +tk[0] : NaN;
  }

  // латинські двійники -> кирилиця (лише для пошуку ключових слів; довжина рядка не змінюється)
  const LAT = { a: 'а', b: 'в', c: 'с', e: 'е', h: 'н', i: 'і', k: 'к', m: 'м', o: 'о', p: 'р', t: 'т', u: 'и', w: 'ш', x: 'х', y: 'у', r: 'г' };
  const K = l => l.toLowerCase().replace(/[a-z]/g, c => LAT[c] || c);
  const num = s => +String(s).replace(/\s/g, '').replace(',', '.');

  // Розбір тексту замовлення Prom
  function parseOrder(rows) {
    rows = rows.map(l => typeof l === 'string' ? { t: l, w: null } : l);
    const lines = rows.map(l => l.t);
    const r = { order: '', items: [], total: '', phone: '' };
    const txt = lines.join('\n');
    // номер замовлення: перше число з 6+ цифр після "Замовлення"
    const iz = lines.findIndex(l => /замовлення\s*:/.test(K(l)) && !/інформац/.test(K(l)));
    for (let i = Math.max(0, iz); i < Math.min(lines.length, iz + 3); i++) {
      const m = lines[i].match(/(\d{6,12})/);
      if (m) { r.order = m[1]; break; }
    }
    // товари: від "Товари в замовленні" до "Артикул"/"шт." — назва кожного товару
    const it = lines.findIndex(l => /товари\s+в\s+замовлен/.test(K(l)));
    if (it >= 0) {
      // ліва межа колонки з назвою: там, де починається "Артикул" (зліва — номер і фото товару)
      const ar = rows.findIndex((l, i) => i > it && /ртикул/.test(K(l.t)));
      const left = ar >= 0 && rows[ar].w ? (rows[ar].w.find(w => /ртикул/.test(K(w.t))) || rows[ar].w[0]).x0 - 20 : null;
      const QTY = /\d[\s,.]*ш[тг]|ш[тг]\.?\s*[хx×*]/;
      const QTYV = /(\d+)\s*шт\.?\s*[хx×*]?\s*(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₴?(?:\s+(\d[\d\s]*(?:[.,]\d{1,2})?)\s*₴?)?/i;
      let name = [];
      const items = [];
      const flush = () => { const n = name.join(' ').replace(/\s+/g, ' ').trim(); if (n.length > 2) items.push({ name: n, qty: '', price: '' }); name = []; };
      for (let i = it + 1; i < lines.length; i++) {
        const orig = lines[i], ko = K(orig);
        if (/^\d+\s+товар|^\S*сього|^доставка/.test(ko)) break;
        if (/ртикул/.test(ko)) { flush(); continue; }
        if (QTY.test(ko) || /₴/.test(orig)) {
          flush();
          const last = items[items.length - 1];
          const q = ko.match(/(\d+)[\s,.]*ш[тг]/);
          if (q && last && !last.qty) {
            const qty = +q[1];
            const price = priceFrom(orig.slice(ko.search(/ш[тг]/) + 2), qty);
            if (price > 0) { last.qty = String(qty); last.price = String(Math.round(price * 100) / 100); }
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
    // сума: рядок "Всього"; жирні цифри OCR часом читає як літери (з=3, в=8, о=0, б=6)
    const amt = l => {
      const t = l.replace(/^\S+/, '').replace(/[зЗ]/g, '3').replace(/[вВ]/g, '8').replace(/[оОoO]/g, '0').replace(/[бБ]/g, '6').replace(/[lІі|]/g, '1');
      const m = t.match(/(\d[\d\s]*\d|\d)\s*(?:[₴еєгЕ2]|грн)?\s*$/);
      if (!m) return 0;
      let d = m[1].replace(/\s/g, '');
      if (!/₴|грн/.test(t) && /2$/.test(d) && d.length > 1 && /[еєгЕ]?$/.test(t)) { /* ₴ міг стати "2" */ }
      return +d;
    };
    const itemsSum = r.items.reduce((a, i) => a + (i.qty ? +i.qty * +i.price : 0), 0);
    const goodsLine = lines.find(l => /^\d+\s+товар/.test(K(l)));
    const totalLine = lines.find(l => /^\S*сього/.test(K(l)));
    const delivLine = lines.find(l => /^доставка/.test(K(l)));
    const goods = goodsLine ? amt(goodsLine) : 0, deliv = delivLine ? amt(delivLine) : 0;
    const known = [itemsSum, goods, itemsSum + deliv, goods + deliv].filter(v => v > 0);
    const eq = v => known.some(k => Math.abs(k - v) < 0.01);
    let total = totalLine ? amt(totalLine) : 0;
    // "Всього" головне; якщо воно не сходиться ні з чим — пробуємо прибрати зайву "2" від ₴
    if (total && !eq(total) && /2$/.test(String(total)) && eq(+String(total).slice(0, -1))) total = +String(total).slice(0, -1);
    if (!total) total = goods || itemsSum || 0;
    if (total) r.total = String(total);
    // телефон покупця: перший український номер після "Покупець"
    const ib = lines.findIndex(l => /покупець/.test(K(l)));
    for (let i = Math.max(0, ib); i < Math.min(lines.length, ib < 0 ? lines.length : ib + 4); i++) {
      const seq = lines[i].replace(/[оОoO]/g, '0').match(/[+\d][\d\s()\-]{8,}\d/g) || [];
      const hit = seq.map(x => x.replace(/\D/g, '').match(/^(?:38)?(0\d{9})$/)).find(Boolean);
      if (hit) { r.phone = '38' + hit[1]; break; }
    }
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
      let photo = null;
      for (let n = 1; n <= Math.min(pdf.numPages, 3); n++) {
        const page = await pdf.getPage(n), vp0 = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 1080 / vp0.width });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        if (!photo) photo = c; // кольорова перша сторінка — для картинки замовлення
        out.push(prepare(c, c.width, c.height));
      }
      return { pages: out, photo };
    }
    const bmp = await createImageBitmap(file);
    const c = document.createElement('canvas'), k = Math.min(1, 1600 / bmp.width);
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return { pages: [prepare(bmp, bmp.width, bmp.height)], photo: c };
  }

  let worker = null;
  async function recognizeFile(file, onStep) {
    onStep && onStep('Готую файл…');
    const { pages, photo } = await pagesOf(file);
    await load(TESS);
    if (!worker) {
      onStep && onStep('Завантажую розпізнавання (перший раз — кілька МБ)…');
      worker = await root.Tesseract.createWorker(['ukr', 'eng'], 1, {
        logger: m => { if (m.status === 'recognizing text' && onStep) onStep('Розпізнаю текст… ' + Math.round(m.progress * 100) + '%'); }
      });
      await worker.setParameters({ tessedit_pageseg_mode: '4' });
    }
    let lines = [];
    for (const c of pages) {
      const { data } = await worker.recognize(c, {}, { blocks: true });
      lines = lines.concat(linesFromData(data));
    }
    const r = parseOrder(lines);
    r.image = photo ? await new Promise(res => photo.toBlob(res, 'image/jpeg', 0.85)) : null;
    return r;
  }

  root.PromOrder = { fixWord, linesFromData, parseOrder, recognizeFile };
})(typeof window !== 'undefined' ? window : globalThis);
