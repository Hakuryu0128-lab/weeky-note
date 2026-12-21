/* ink.js — WEEKY 手書きエンジン（線データ方式）
 *
 * 線 = { p:[x,y,x,y,...]（世界座標・小数1桁）, c:色, w:太さ（世界座標）, t:'pen'|'hl' }
 * ノート = { kind:'page'|'inf', pw, ph, pages:[[線...]] }   無限は pages[0] だけを使う
 *
 * 下の層（base）  … 確定した線。視点が変わったときだけ描き直す
 * 上の層（live）  … 書いている途中の線＋ペン先の予測。毎回消して描く
 *
 * WEEKY 本体へ移すことを前提に、DOMはホスト要素1つだけに閉じている。
 */
(function (global) {
  'use strict';

  const HL_ALPHA = 0.35;
  const PALM_AFTER_PEN = 400;  // ペンを離してからこの時間内に置かれた指は手のひら（ms）
  const PAN_HOLD = 90;         // 指1本の移動を始めるまで待つ時間（ms）
  const PAN_SLOP = 10;         // 指1本の移動を始めるのに必要な動き（px）
  const TXT_FONT = '-apple-system, "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Noto Sans JP", sans-serif';
  const TXT_LH = 1.3;                              // 行の高さ（文字の大きさに対する倍率）
  const TXT_PX = { 2: 16, 3: 22, 6: 32 };          // 太さボタン → 文字の大きさ（画面上のpx）
  const _mctx = document.createElement('canvas').getContext('2d');
  function measure(text, px) {                     // 各行の幅のうち一番広いもの
    _mctx.font = `${px}px ${TXT_FONT}`; let w = 0;
    for (const l of String(text).split('\n')) w = Math.max(w, _mctx.measureText(l).width);
    return w;
  }
  const PALM_SIZE = 40;        // 接触面がこれより大きい指は手のひら（px。端末が大きさを報告するときだけ効く）

  function coal(e) {
    const l = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
    return l && l.length ? l : [e];
  }
  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    let t = l ? ((px - ax) * dx + (py - ay) * dy) / l : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function boxOf(s) {
    if (s.t === 'text') {
      const n = String(s.tx).split('\n').length;
      s.box = [s.x, s.y, s.x + Math.max(measure(s.tx, s.fs), s.fs * 0.5), s.y + n * s.fs * TXT_LH];
      return s;
    }
    const p = s.p, h = s.w / 2;
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < p.length; i += 2) {
      if (p[i] < a) a = p[i]; if (p[i] > c) c = p[i];
      if (p[i + 1] < b) b = p[i + 1]; if (p[i + 1] > d) d = p[i + 1];
    }
    s.box = [a - h, b - h, c + h, d + h];
    return s;
  }

  /* 線を描く：点の中点を結ぶ二次ベジェ。1本を1つのパスで描くので、蛍光ペンが自分と重なって濃くならない */
  function tracePath(c, p, tail) {
    const n = p.length / 2;
    c.beginPath(); c.moveTo(p[0], p[1]);
    if (n === 1 && !tail) { c.lineTo(p[0] + 0.01, p[1]); return; }
    for (let i = 1; i < n - 1; i++) {
      c.quadraticCurveTo(p[2 * i], p[2 * i + 1], (p[2 * i] + p[2 * i + 2]) / 2, (p[2 * i + 1] + p[2 * i + 3]) / 2);
    }
    if (n > 1) c.lineTo(p[2 * n - 2], p[2 * n - 1]);
    if (tail) for (let i = 0; i < tail.length; i += 2) c.lineTo(tail[i], tail[i + 1]);
  }
  function paintText(c, s) {
    c.fillStyle = s.c; c.font = `${s.fs}px ${TXT_FONT}`; c.textBaseline = 'top';
    const lh = s.fs * TXT_LH, off = (lh - s.fs) / 2;   // 入力欄（line-height 1.3）と同じ位置に字が来るように
    String(s.tx).split('\n').forEach((l, i) => c.fillText(l, s.x, s.y + i * lh + off));
  }
  function paint(c, s, tail) {
    if (s.t === 'text') { paintText(c, s); return; }
    c.lineCap = 'round'; c.lineJoin = 'round';
    c.strokeStyle = s.c; c.lineWidth = s.w;
    c.globalAlpha = s.t === 'hl' ? HL_ALPHA : 1;
    tracePath(c, s.p, tail); c.stroke();
    c.globalAlpha = 1;
  }

  /* サムネイル用：ノートの1ページ目を小さく描く */
  function renderThumb(note, cw, ch) {
    const cv = document.createElement('canvas');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = cw * dpr; cv.height = ch * dpr;
    const c = cv.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    const list = (note.pages && note.pages[0]) || [];
    let bx;
    if (note.kind === 'page') bx = [0, 0, note.pw, note.ph];
    else {
      bx = [Infinity, Infinity, -Infinity, -Infinity];
      for (const s of list) { if (!s.box) boxOf(s); bx[0] = Math.min(bx[0], s.box[0]); bx[1] = Math.min(bx[1], s.box[1]); bx[2] = Math.max(bx[2], s.box[2]); bx[3] = Math.max(bx[3], s.box[3]); }
      if (!list.length) bx = [0, 0, cw, ch];
      const m = 20; bx = [bx[0] - m, bx[1] - m, bx[2] + m, bx[3] + m];
    }
    const s = Math.min(cw / (bx[2] - bx[0]), ch / (bx[3] - bx[1]));
    const ox = (cw - (bx[2] - bx[0]) * s) / 2, oy = (ch - (bx[3] - bx[1]) * s) / 2;
    c.setTransform(dpr * s, 0, 0, dpr * s, (ox - bx[0] * s) * dpr, (oy - bx[1] * s) * dpr);
    for (const st of list) { if (!st.box) boxOf(st); paint(c, st); }
    return cv;
  }

  /* 画像の書き出し用：1ページ分を白い紙として描く。無限ノートは書いたところだけを切り出す
   * o = { scale: 倍率（既定2）, grid: 方眼を入れるか }  返り値は canvas（何も無い無限ノートは null） */
  const MAX_AREA = 16e6, MAX_SIDE = 8000;          // iPadのキャンバスの上限（約1677万画素）より少し内側
  function renderExport(note, pi, o = {}) {
    const list = note.pages[note.kind === 'page' ? pi : 0] || [];
    for (const s of list) if (!s.box) boxOf(s);
    let bx;
    if (note.kind === 'page') bx = [0, 0, note.pw, note.ph];
    else {
      if (!list.length) return null;
      bx = [Infinity, Infinity, -Infinity, -Infinity];
      for (const s of list) { bx[0] = Math.min(bx[0], s.box[0]); bx[1] = Math.min(bx[1], s.box[1]); bx[2] = Math.max(bx[2], s.box[2]); bx[3] = Math.max(bx[3], s.box[3]); }
      const m = 40; bx = [bx[0] - m, bx[1] - m, bx[2] + m, bx[3] + m];
    }
    const w = bx[2] - bx[0], h = bx[3] - bx[1];
    const k = Math.min(o.scale || 2, Math.sqrt(MAX_AREA / (w * h)), MAX_SIDE / Math.max(w, h));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
    const c = cv.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
    c.setTransform(k, 0, 0, k, -bx[0] * k, -bx[1] * k);
    if (o.grid) {
      const g = 24, r = 1.1; c.fillStyle = '#c8ced6';
      for (let x = Math.ceil(bx[0] / g) * g; x < bx[2]; x += g) for (let y = Math.ceil(bx[1] / g) * g; y < bx[3]; y += g) c.fillRect(x - r, y - r, r * 2, r * 2);
    }
    for (const s of list) paint(c, s);
    return cv;
  }

  class Ink {
    /**
     * @param {HTMLElement} host  中身を空にして使う。position:relative にしておくこと
     * @param {object} o  { onChange(note), onState(info) }
     */
    constructor(host, o = {}) {
      this.host = host;
      this.onChange = o.onChange || (() => {});
      this.onState = o.onState || (() => {});
      this.opt = { tool: 'pen', color: '#1a1a1a', size: 3, pred: 16, smooth: 0.2, desync: true, finger: false, oneFingerPan: true };
      this.view = { x: 0, y: 0, s: 1 };
      this.note = null; this.pi = 0;
      this.hist = new Map(); this.redoS = new Map();
      this.cur = null; this.raw = []; this.erasing = null;
      this.touches = new Map(); this.pinch = null; this.pan = null; this.snap = null; this.curId = null;
      this.penDown = false; this.penUpAt = -1e9; this.palmCount = 0; this.lastTouchW = 0;
      this.edit = null; this.txTap = null; this.ta = null; this.fingerTap = null; this.frame = null; this.grab = null;
      this.penSeen = false; this.W = 0; this.H = 0; this.dpr = 1;
      this.desyncOK = false; this._raf = 0;
      this.meter = { n: 0, ev: 0, t0: 0, hz: 0 };
      this._build();
      this._ro = new ResizeObserver(() => this._resize());
      this._ro.observe(host);
      // ソフトキーボードで入力中の文字が隠れたら、隠れないところまで画面をずらす
      if (window.visualViewport) window.visualViewport.addEventListener('resize', () => this._keepEditorVisible());
    }

    /* ── 公開 ── */
    open(note) {
      this.commitText();
      this.note = note; this.pi = 0; this.hist.clear(); this.redoS.clear();
      for (const pg of note.pages) for (const s of pg) boxOf(s);
      this._fitted = false; this._resize(); this._emit();
    }
    set(k, v) {
      if (k === 'penSeen') { this.penSeen = !!v; return; }
      if (k === 'tool' && v !== 'tx') this.commitText();
      this.opt[k] = v;
      if (this.edit && (k === 'color' || k === 'size')) {   // 入力中の文字の色・大きさを変える
        if (k === 'color') this.edit.c = v; else this.edit.fs = (TXT_PX[v] || 22) / this.view.s;
        this._styleEditor(); this.ta.focus();
      }
      if (k === 'desync') this._build();
      if (k === 'tool' || k === 'color') this._emit();
    }
    undo() { this.commitText(); const h = this._stack(this.hist); if (!h.length) return; this._stack(this.redoS).push(this._list()); this._setList(h.pop()); this._changed(true); }
    redo() { this.commitText(); const r = this._stack(this.redoS); if (!r.length) return; this._stack(this.hist).push(this._list()); this._setList(r.pop()); this._changed(true); }
    clearPage() { this.commitText(); if (!this._list().length) return; this._remember(); this._setList([]); this._changed(true); }
    page(d) { this.commitText(); const n = this.pi + d; if (!this.note || n < 0 || n >= this.note.pages.length) return; this.pi = n; this._fit(); this._emit(); }
    addPage() { this.commitText(); if (!this.note || this.note.kind !== 'page') return; this.note.pages.splice(this.pi + 1, 0, []); this.pi++; this._fit(); this.onChange(this.note); this._emit(); }
    deletePage() {
      if (!this.note || this.note.kind !== 'page' || this.note.pages.length < 2) return false;
      this.note.pages.splice(this.pi, 1); this.hist.clear(); this.redoS.clear();
      this.pi = Math.min(this.pi, this.note.pages.length - 1); this._fit(); this.onChange(this.note); this._emit(); return true;
    }
    fit() { this._fit(); }
    get editing() { return !!this.edit; }

    /* ── 文字 ──
     * 文字 = { t:'text', x, y（左上・世界座標）, tx:本文, c:色, fs:文字の大きさ（世界座標） }
     * 入力中は本物の <textarea> を紙の上に重ねる。iPadではキーボードもPencilの手書き入力（スクリブル）も使える。
     * 確定したらキャンバスに描く。編集を始めるときはその文字をいったん一覧から外し、確定で戻す。 */
    _startEdit(item, x, y) {
      const before = this._list();
      const without = item ? before.filter(s => s !== item) : before;
      if (item) this._setList(without);
      this.edit = item
        ? { before, without, orig: item, x: item.x, y: item.y, c: item.c, fs: item.fs }
        : (() => { const fs = (TXT_PX[this.opt.size] || 22) / this.view.s;          // タップした点が1行目の真ん中に来るように
            return { before, without, orig: null, x, y: y - fs * TXT_LH / 2, c: this.opt.color, fs }; })();
      if (!this.ta) {
        const ta = document.createElement('textarea');
        ta.className = 'ink-text'; ta.rows = 1; ta.spellcheck = false;
        ta.setAttribute('autocapitalize', 'off'); ta.setAttribute('aria-label', '文字の入力');
        ta.addEventListener('input', () => this._styleEditor());
        ta.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); this.commitText(); } });
        this.host.appendChild(ta); this.ta = ta;
        this._buildFrame();
      }
      this.ta.value = item ? item.tx : '';
      this.ta.hidden = false; this.frame.hidden = false;
      if (item) this._redraw(); else this._styleEditor();
      this.ta.focus({ preventScroll: true });
      const end = this.ta.value.length; this.ta.setSelectionRange(end, end);
      this._keepEditorVisible(); this._emit();
    }
    commitText() {
      const ed = this.edit; if (!ed) return;
      this.edit = null;
      const tx = this.ta.value.replace(/\s+$/, '');      // 末尾の改行・空白は落とす
      this.ta.blur(); this.ta.hidden = true; this.ta.value = ''; this.frame.hidden = true; this.grab = null;
      if (!tx.trim()) {                                   // 空なら：新規は何もしない／既存は削除
        if (ed.orig) { this._stack(this.hist).push(ed.before); this._stack(this.redoS).length = 0; this._setList(ed.without); }
        this._changed(true); return;
      }
      if (ed.orig && ed.orig.tx === tx && ed.orig.c === ed.c && ed.orig.fs === ed.fs && ed.orig.x === ed.x && ed.orig.y === ed.y) {   // 何も変わっていない
        this._setList(ed.before); this._redraw(); this._emit(); return;
      }
      const item = boxOf({ t: 'text', x: Math.round(ed.x * 10) / 10, y: Math.round(ed.y * 10) / 10, tx, c: ed.c, fs: Math.round(ed.fs * 100) / 100 });
      const h = this._stack(this.hist); h.push(ed.before); if (h.length > 300) h.shift(); this._stack(this.redoS).length = 0;
      this._setList([...ed.without, item]);
      this._changed(true);
    }
    _styleEditor() {
      const ed = this.edit, ta = this.ta; if (!ed || !ta) return;
      const v = this.view, px = ed.fs * v.s, n = ta.value.split('\n').length;
      Object.assign(ta.style, {
        left: (ed.x - v.x) * v.s + 'px', top: (ed.y - v.y) * v.s + 'px',
        fontSize: px + 'px', color: ed.c,
        width: Math.max(measure(ta.value, px) + px * 1.2, px * 4) + 'px',
        height: n * px * TXT_LH + 2 + 'px',
      });
      const f = this.frame;   // 枠は入力欄の外側4pxに合わせる（outline-offset と同じ）
      Object.assign(f.style, { left: ta.style.left, top: ta.style.top, width: ta.style.width, height: ta.style.height });
    }
    /* 入力中の文字の枠：左上のつまみで移動、右下のつまみで大きさを変える（ペンでも指でも） */
    _buildFrame() {
      const f = document.createElement('div'); f.className = 'ink-frame'; f.hidden = true;
      f.innerHTML = '<div class="ink-grip move" aria-label="文字を動かす"><i><svg viewBox="0 0 24 24"><path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/></svg></i></div><div class="ink-grip size" aria-label="文字の大きさを変える"><i><svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 10v7h-7M7 14V7h7"/></svg></i></div>';
      this.host.appendChild(f); this.frame = f;
      for (const el of f.querySelectorAll('.ink-grip')) {
        const mode = el.classList.contains('move') ? 'move' : 'size';
        el.addEventListener('touchstart', e => e.preventDefault(), { passive: false });   // 入力欄からフォーカスを外さない
        el.addEventListener('pointerdown', e => {
          if (!this.edit) return;
          e.preventDefault(); e.stopPropagation(); try { el.setPointerCapture(e.pointerId); } catch (_) {}
          const ed = this.edit, r = this.ta.getBoundingClientRect();
          this.grab = { id: e.pointerId, mode, cx: e.clientX, cy: e.clientY, x: ed.x, y: ed.y, fs: ed.fs, w: r.width, h: r.height };
        });
        el.addEventListener('pointermove', e => {
          const g = this.grab, ed = this.edit; if (!g || !ed || g.id !== e.pointerId) return;
          e.preventDefault();
          const dx = e.clientX - g.cx, dy = e.clientY - g.cy, v = this.view;
          if (g.mode === 'move') { ed.x = g.x + dx / v.s; ed.y = g.y + dy / v.s; }
          else {
            const k = Math.max(0.1, 1 + (dx + dy) / (g.w + g.h));            // 斜めに引いたぶんだけ大きく
            const px = Math.max(8, Math.min(240, g.fs * v.s * k));          // 画面で 8〜240px
            ed.fs = Math.round(px / v.s * 100) / 100;
          }
          this._styleEditor();
        });
        const end = e => {
          const g = this.grab; if (!g || g.id !== e.pointerId) return;
          this.grab = null;
          if (this.edit) { this.edit.x = Math.round(this.edit.x * 10) / 10; this.edit.y = Math.round(this.edit.y * 10) / 10; this.ta.focus({ preventScroll: true }); }
        };
        el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
      }
    }
    _keepEditorVisible() {
      if (!this.edit || !this.ta || !window.visualViewport) return;
      const vv = window.visualViewport, r = this.ta.getBoundingClientRect();
      const bottom = vv.offsetTop + vv.height - 12;
      if (r.bottom > bottom) { this.view.y += (r.bottom - bottom) / this.view.s; this._redraw(); }
    }
    _textAt(x, y) {
      const m = 6 / this.view.s, list = this._list();
      for (let i = list.length - 1; i >= 0; i--) {        // 上に描かれているものから
        const s = list[i];
        if (s.t === 'text' && x >= s.box[0] - m && x <= s.box[2] + m && y >= s.box[1] - m && y <= s.box[3] + m) return s;
      }
      return null;
    }
    info() {
      const n = this.note;
      return {
        page: this.pi + 1, pages: n ? n.pages.length : 0, kind: n ? n.kind : 'page',
        canUndo: this._stack(this.hist).length > 0, canRedo: this._stack(this.redoS).length > 0,
        hz: this.meter.hz, desync: this.desyncOK, penSeen: this.penSeen, palm: this.palmCount, touchW: this.lastTouchW, tool: this.opt.tool, color: this.opt.color,
      };
    }
    destroy() { this._ro.disconnect(); this.host.innerHTML = ''; }

    /* ── 内部：キャンバス ── */
    _build() {
      if (this.base) { this.base.remove(); this.live.remove(); }
      const mk = () => { const c = document.createElement('canvas'); c.className = 'ink-layer'; this.host.appendChild(c); return c; };
      this.base = mk(); this.live = mk();
      this.bctx = this.base.getContext('2d');
      // 低遅延は書き途中の層にだけかける（下の層にかけると端末によって真っ黒になることがあるため）
      this.lctx = this.live.getContext('2d', this.opt.desync ? { desynchronized: true } : undefined);
      const a = this.lctx.getContextAttributes ? this.lctx.getContextAttributes() : null;
      this.desyncOK = !!(a && a.desynchronized);
      this._bind(this.live);
      this.W = 0; this._resize();
    }
    _resize() {
      const r = this.host.getBoundingClientRect();
      const W = Math.round(r.width), H = Math.round(r.height);
      if (W < 20 || H < 20) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      if (W === this.W && H === this.H && dpr === this.dpr && this._fitted) return;
      this.W = W; this.H = H; this.dpr = dpr;
      for (const c of [this.base, this.live]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      if (!this.note) return;
      if (!this._fitted) this._fit(); else this._redraw();
    }
    _fit() {
      if (!this.note || !this.W) return;
      const v = this.view, W = this.W, H = this.H;
      if (this.note.kind === 'page') {
        const pw = this.note.pw, ph = this.note.ph;
        v.s = Math.min(W / pw, H / ph) * 0.96; v.x = pw / 2 - W / 2 / v.s; v.y = ph / 2 - H / 2 / v.s;
      } else {
        const b = this._bounds(this._list());
        if (!b) { v.s = 1; v.x = 0; v.y = 0; }
        else {
          v.s = Math.max(0.2, Math.min(1.5, Math.min(W / (b[2] - b[0] + 120), H / (b[3] - b[1] + 120))));
          v.x = (b[0] + b[2]) / 2 - W / 2 / v.s; v.y = (b[1] + b[3]) / 2 - H / 2 / v.s;
        }
      }
      this._fitted = true; this._redraw();
    }
    _bounds(list) {
      if (!list.length) return null;
      const b = [Infinity, Infinity, -Infinity, -Infinity];
      for (const s of list) { b[0] = Math.min(b[0], s.box[0]); b[1] = Math.min(b[1], s.box[1]); b[2] = Math.max(b[2], s.box[2]); b[3] = Math.max(b[3], s.box[3]); }
      return b;
    }
    _xf(c) { const v = this.view, d = this.dpr; c.setTransform(d * v.s, 0, 0, d * v.s, -v.x * v.s * d, -v.y * v.s * d); }
    _clip(c) { if (this.note.kind === 'page') { c.beginPath(); c.rect(0, 0, this.note.pw, this.note.ph); c.clip(); } }
    _redrawSoon() { if (this._raf) return; this._raf = requestAnimationFrame(() => { this._raf = 0; this._redraw(); }); }
    _redraw() {
      if (!this.note) return;
      const c = this.bctx, v = this.view;
      c.setTransform(1, 0, 0, 1, 0, 0);
      const page = this.note.kind === 'page';
      c.fillStyle = page ? '#d6dad5' : '#ffffff'; c.fillRect(0, 0, this.base.width, this.base.height);
      this._xf(c);
      const x0 = v.x, y0 = v.y, x1 = v.x + this.W / v.s, y1 = v.y + this.H / v.s;
      c.save();
      if (page) {
        c.shadowColor = 'rgba(0,0,0,.22)'; c.shadowBlur = 12; c.shadowOffsetY = 2;
        c.fillStyle = '#fff'; c.fillRect(0, 0, this.note.pw, this.note.ph);
        c.restore(); c.save(); this._clip(c);
      }
      const g = 24;
      if (v.s * g >= 9) {
        c.fillStyle = '#c8ced6'; const r = 1.1 / v.s;
        const gx0 = Math.floor(Math.max(x0, page ? 0 : -1e9) / g) * g, gy0 = Math.floor(Math.max(y0, page ? 0 : -1e9) / g) * g;
        const gx1 = page ? Math.min(x1, this.note.pw) : x1, gy1 = page ? Math.min(y1, this.note.ph) : y1;
        for (let x = gx0; x < gx1; x += g) for (let y = gy0; y < gy1; y += g) c.fillRect(x - r, y - r, r * 2, r * 2);
      }
      for (const s of this._list()) if (s.box[2] >= x0 && s.box[0] <= x1 && s.box[3] >= y0 && s.box[1] <= y1) paint(c, s);
      c.restore();
      this._clearLive();
      if (this.edit) this._styleEditor();
    }
    _clearLive() { this.lctx.setTransform(1, 0, 0, 1, 0, 0); this.lctx.clearRect(0, 0, this.live.width, this.live.height); }

    /* ── 内部：データ ── */
    _list() { return this.note ? this.note.pages[this.note.kind === 'page' ? this.pi : 0] : []; }
    _setList(a) { this.note.pages[this.note.kind === 'page' ? this.pi : 0] = a; }
    _stack(map) { const k = this.note && this.note.kind === 'page' ? this.pi : 0; if (!map.has(k)) map.set(k, []); return map.get(k); }
    _remember() { const h = this._stack(this.hist); h.push(this._list()); if (h.length > 300) h.shift(); this._stack(this.redoS).length = 0; }
    _changed(redraw) { if (redraw) this._redraw(); this.onChange(this.note); this._emit(); }
    _emit() { this.onState(this.info()); }

    _world(cx, cy) { const r = this.live.getBoundingClientRect(), v = this.view; return [(cx - r.left) / v.s + v.x, (cy - r.top) / v.s + v.y]; }

    /* ペン先の予測：8ms 以上前の点からの速度で opt.pred ミリ秒先を推定（画面で最大48px） */
    _predict() {
      const raw = this.raw; if (!this.opt.pred || raw.length < 2) return null;
      const L = raw[raw.length - 1]; let k = raw.length - 2;
      while (k > 0 && L.t - raw[k].t < 8) k--;
      const P = raw[k], dt = L.t - P.t; if (dt <= 0 || dt > 60) return null;
      let dx = (L.x - P.x) / dt * this.opt.pred, dy = (L.y - P.y) / dt * this.opt.pred;
      const len = Math.hypot(dx, dy) * this.view.s; if (len > 48) { dx *= 48 / len; dy *= 48 / len; }
      return [L.x + dx, L.y + dy];
    }
    _drawLive() {
      this._clearLive(); const c = this.lctx; this._xf(c); c.save(); this._clip(c);
      const L = this.raw[this.raw.length - 1], tail = [L.x, L.y], pr = this._predict();
      if (pr) tail.push(pr[0], pr[1]);
      paint(c, this.cur, tail); c.restore();
    }
    _commit() {
      const cur = this.cur, L = this.raw[this.raw.length - 1], p = cur.p;
      if (L && (p[p.length - 2] !== L.x || p[p.length - 1] !== L.y)) p.push(L.x, L.y); // 補正で遅れたぶん、離した位置まで伸ばす
      for (let i = 0; i < p.length; i++) p[i] = Math.round(p[i] * 10) / 10;
      cur.w = Math.round(cur.w * 100) / 100;
      boxOf(cur); this._remember(); this._setList([...this._list(), cur]);
      const c = this.bctx; this._xf(c); c.save(); this._clip(c); paint(c, cur); c.restore();
      this.cur = null; this.raw = []; this._clearLive(); this.onChange(this.note); this._emit();
    }
    _eraseAt(x, y) {
      const r = 10 / this.view.s, keep = []; let hit = false;
      for (const s of this._list()) {
        let gone = false;
        if (x >= s.box[0] - r && x <= s.box[2] + r && y >= s.box[1] - r && y <= s.box[3] + r) {
          if (s.t === 'text') gone = true;                 // 文字は枠に触れたら消す
          else {
            const p = s.p, rr = r + s.w / 2;
            if (p.length === 2) gone = Math.hypot(p[0] - x, p[1] - y) <= rr;
            for (let i = 0; i + 3 < p.length && !gone; i += 2) if (segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= rr) gone = true;
          }
        }
        if (gone) hit = true; else keep.push(s);
      }
      if (hit) { if (!this.erasing.done) { this._remember(); this.erasing.done = true; } this._setList(keep); this._changed(true); }
    }

    /* ── 内部：入力 ── */
    _bind(cv) {
      const pd = e => e.preventDefault();
      cv.addEventListener('touchstart', pd, { passive: false });
      cv.addEventListener('touchmove', pd, { passive: false });
      cv.addEventListener('contextmenu', pd);
      cv.addEventListener('pointerdown', e => this._down(e));
      cv.addEventListener('pointermove', e => this._move(e));
      cv.addEventListener('pointerup', e => this._up(e));
      cv.addEventListener('pointercancel', e => this._up(e));
      cv.addEventListener('wheel', e => this._wheel(e), { passive: false });
    }
    /* 手のひら対策（パームリジェクション）
     * Webには「この接触は手のひら」と教えてくれるAPIが無い。だから疑わしい指は無視し、
     * 手のひらだと分かった時点で、その指がしたことを取り消す。
     *  ① ペンを一度でも使った端末では指で書かない（penSeen は app 側で保存して次回も引き継ぐ）
     *  ② ペンが触れている間と、ペンを離してから PALM_AFTER_PEN ms の間に置かれた指は無視
     *  ③ 指1本の移動は、PAN_HOLD ms たって PAN_SLOP px 動いてから始める（置いただけの手のひらでは動かない）
     *  ④ ペンが降りてきたら、先に置かれていた指はすべて手のひら扱いにして、動いた画面を元に戻す
     *  ⑤ OSが手のひらと判断して pointercancel を送ってきたら、その指がしたことを元に戻す
     *  ⑥ 3本以上の同時接触、接触面が PALM_SIZE px を超える指は手のひら
     */
    _good() { const a = []; for (const t of this.touches.values()) if (!t.bad) a.push(t); return a; }
    _reject() {
      for (const t of this.touches.values()) t.bad = true;
      if (this.snap) { Object.assign(this.view, this.snap); this.snap = null; this._redraw(); }
      this.pinch = null; this.pan = null; this.fingerTap = null;
      if (this.cur && this.cur.src === 'touch') { this.cur = null; this.raw = []; this.curId = null; this._clearLive(); }
      if (this.erasing && this.erasing.src === 'touch') { this.erasing = null; this.curId = null; }
      this.palmCount++; this._emit();
    }
    _down(e) {
      if (!this.note) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault(); try { e.target.setPointerCapture(e.pointerId); } catch (_) {}
      if (e.pointerType === 'touch') { this._touchDown(e); return; }
      if (e.pointerType === 'pen') {
        if (!this.penSeen) { this.penSeen = true; this._emit(); }
        this.penDown = true;
        if (this.touches.size) this._reject();                                   // ④
      }
      this._begin(e);
    }
    _begin(e) {
      if (this.cur || this.erasing || this.txTap) return;
      if (this.edit && this.opt.tool !== 'tx') this.commitText();                                    // 先に始まった線を優先
      const [x, y] = this._world(e.clientX, e.clientY);
      this.curId = e.pointerId;
      if (this.opt.tool === 'er') { this.erasing = { done: false, last: [x, y], src: e.pointerType }; this._eraseAt(x, y); return; }
      if (this.opt.tool === 'tx') {
        this.commitText();                                 // 入力中なら確定してから
        const hitT = this._textAt(x, y);
        this.txTap = { x, y, cx: e.clientX, cy: e.clientY, item: hitT, moved: false, ox: hitT && hitT.x, oy: hitT && hitT.y };
        return;
      }
      const hl = this.opt.tool === 'hl';
      this.cur = { p: [x, y], c: this.opt.color, w: (hl ? this.opt.size * 3.5 : this.opt.size) / this.view.s, t: hl ? 'hl' : 'pen', src: e.pointerType };
      this.raw = [{ x, y, t: e.timeStamp }]; this._drawLive();
    }
    _touchDown(e) {
      const size = Math.max(e.width || 0, e.height || 0); this.lastTouchW = Math.round(size);
      const t = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: e.timeStamp, bad: false };
      this.touches.set(e.pointerId, t);
      if (this.penDown || e.timeStamp - this.penUpAt < PALM_AFTER_PEN || size > PALM_SIZE) {    // ②⑥
        t.bad = true; this.palmCount++; this._emit(); return;
      }
      if (!this.snap) this.snap = { ...this.view };
      const good = this._good();
      if (good.length >= 3) { this._reject(); return; }                          // ⑥
      if (good.length === 2) {
        if (this.cur && this.cur.src === 'touch') { this.cur = null; this.raw = []; this._clearLive(); }
        if (this.erasing && this.erasing.src === 'touch') this.erasing = null;
        this.curId = null; this.pan = null; this.fingerTap = null; this._pinchStart(good); return;
      }
      if (this.opt.tool === 'tx') {                                          // 文字：指でタップしても打ち込める（ドラッグなら移動）
        this.fingerTap = { id: e.pointerId, cx: e.clientX, cy: e.clientY };
        if (this.opt.oneFingerPan) this.pan = { id: e.pointerId, last: null };
        return;
      }
      if (this.opt.finger || !this.penSeen) { this._begin(e); return; }        // ①
      if (this.opt.oneFingerPan) this.pan = { id: e.pointerId, last: null };   // ③ まだ動かさない
    }
    _move(e) {
      if (e.pointerType === 'touch') {
        const t = this.touches.get(e.pointerId);
        if (!t || t.bad) return;
        t.x = e.clientX; t.y = e.clientY;
        if (this.pinch) { const g = this._good(); if (g.length === 2) this._pinchMove(g); return; }
        if (this.pan && this.pan.id === e.pointerId) {
          if (!this.pan.last) {
            if (e.timeStamp - t.t0 < PAN_HOLD || Math.hypot(t.x - t.x0, t.y - t.y0) < PAN_SLOP) return;
            this.pan.last = { x: t.x, y: t.y }; return;
          }
          const v = this.view; v.x -= (t.x - this.pan.last.x) / v.s; v.y -= (t.y - this.pan.last.y) / v.s;
          this.pan.last = { x: t.x, y: t.y }; this._redrawSoon(); return;
        }
      }
      if (e.pointerId !== this.curId) return;
      if (this.txTap) {
        const t = this.txTap, dx = e.clientX - t.cx, dy = e.clientY - t.cy;
        if (!t.item) return;
        if (!t.moved) {
          if (Math.hypot(dx, dy) < 6) return;
          t.moved = true; this._remember();                // 移動の開始：取り消しできるよう、元の一覧を控える
          const copy = { ...t.item }; this._setList(this._list().map(s => s === t.item ? copy : s)); t.item = copy;
        }
        t.item.x = t.ox + dx / this.view.s; t.item.y = t.oy + dy / this.view.s; boxOf(t.item); this._redrawSoon();
        return;
      }
      if (this.erasing) {
        for (const ev of coal(e)) {   // 速く動かしても飛ばさないよう、前の位置との間を刻んで当てる
          const [x, y] = this._world(ev.clientX, ev.clientY), [px, py] = this.erasing.last;
          const n = Math.max(1, Math.ceil(Math.hypot(x - px, y - py) / (5 / this.view.s)));
          for (let i = 1; i <= n && this.erasing; i++) this._eraseAt(px + (x - px) * i / n, py + (y - py) * i / n);
          if (this.erasing) this.erasing.last = [x, y];
        }
        return;
      }
      if (!this.cur) return;
      e.preventDefault();
      const list = coal(e), p = this.cur.p, a = 1 - this.opt.smooth;
      for (const ev of list) {
        const [x, y] = this._world(ev.clientX, ev.clientY); this.raw.push({ x, y, t: ev.timeStamp });
        const lx = p[p.length - 2], ly = p[p.length - 1], sx = lx + (x - lx) * a, sy = ly + (y - ly) * a;
        if (Math.hypot(sx - lx, sy - ly) * this.view.s >= 0.4) p.push(sx, sy);
      }
      if (this.raw.length > 12) this.raw.splice(0, this.raw.length - 12);
      this._drawLive();
      const m = this.meter, t = performance.now(); if (!m.t0) m.t0 = t; m.n += list.length;
      if (t - m.t0 >= 500) { m.hz = Math.round(m.n * 1000 / (t - m.t0)); m.n = 0; m.t0 = t; this._emit(); }
    }
    _up(e) {
      if (e.pointerType === 'touch') {
        const t = this.touches.get(e.pointerId);
        if (e.type === 'pointercancel' && t && !t.bad) this._reject();           // ⑤
        const ft = this.fingerTap;
        if (ft && ft.id === e.pointerId) {
          this.fingerTap = null;
          const panned = this.pan && this.pan.id === e.pointerId && this.pan.last;
          if (e.type === 'pointerup' && t && !t.bad && !panned && Math.hypot(e.clientX - ft.cx, e.clientY - ft.cy) < 10 && this._good().length === 1) {
            this.commitText();
            const [x, y] = this._world(e.clientX, e.clientY);
            this._startEdit(this._textAt(x, y), x, y);
          }
        }
        this.touches.delete(e.pointerId);
        if (this.pinch && this._good().length < 2) this.pinch = null;
        if (this.pan && this.pan.id === e.pointerId) this.pan = null;
        if (!this.touches.size) this.snap = null;
      }
      if (e.pointerType === 'pen') { this.penDown = false; this.penUpAt = e.timeStamp; }
      if (e.pointerId !== this.curId) return;
      this.curId = null; this.erasing = null;
      if (this.txTap) {
        const t = this.txTap; this.txTap = null;
        if (e.type === 'pointercancel') return;
        if (t.moved) { t.item.x = Math.round(t.item.x * 10) / 10; t.item.y = Math.round(t.item.y * 10) / 10; boxOf(t.item); this._changed(true); return; }
        this._startEdit(t.item, t.x, t.y);                 // ペンを離したところで入力欄を出す（iPadでキーボードを出すため）
        return;
      }
      if (this.cur) this._commit();
    }
    _pinchStart(g) {
      const [a, b] = g;
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, s: this.view.s, w: this._world((a.x + b.x) / 2, (a.y + b.y) / 2) };
    }
    _pinchMove(g) {
      const [a, b] = g, r = this.live.getBoundingClientRect(), v = this.view;
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      v.s = Math.max(0.15, Math.min(8, this.pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / this.pinch.d));
      v.x = this.pinch.w[0] - (mx - r.left) / v.s; v.y = this.pinch.w[1] - (my - r.top) / v.s;
      this._redrawSoon();
    }
    _wheel(e) {   // PC用：ホイールで移動、Ctrl（トラックパッドのピンチ）で拡大
      e.preventDefault(); const v = this.view;
      if (e.ctrlKey) {
        const w = this._world(e.clientX, e.clientY), r = this.live.getBoundingClientRect();
        v.s = Math.max(0.15, Math.min(8, v.s * Math.exp(-e.deltaY / 200)));
        v.x = w[0] - (e.clientX - r.left) / v.s; v.y = w[1] - (e.clientY - r.top) / v.s;
      } else { v.x += e.deltaX / v.s; v.y += e.deltaY / v.s; }
      this._redrawSoon();
    }
  }

  Ink.renderThumb = renderThumb;
  Ink.renderExport = renderExport;
  global.WeekyInk = Ink;
})(window);
