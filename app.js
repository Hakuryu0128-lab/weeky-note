/* WEEKY ノート — 新しい手書きエンジン（ink.js）だけのノートアプリ
 * 保存：IndexedDB 'weeky-note' / store 'notes'（keyPath: id）
 * ノート = { id, title, kind:'page'|'inf', pw, ph, pages:[[線]], created, updated }
 */
const APP_VERSION = '0.4.0';

(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const COLORS = ['#1a1a1a', '#e11d48', '#2563eb', '#16a34a', '#f59e0b'];
  const PAGE = { land: [1000, 707], port: [707, 1000] };

  /* ── 保存（IndexedDB。使えない環境ではメモリだけで動く） ── */
  const DB = (() => {
    let dbp = null; const mem = new Map();
    function open() {
      if (dbp) return dbp;
      dbp = new Promise(res => {
        try {
          const r = indexedDB.open('weeky-note', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('notes', { keyPath: 'id' });
          r.onsuccess = () => res(r.result); r.onerror = () => res(null);
        } catch (_) { res(null); }
      });
      return dbp;
    }
    const tx = async (mode, fn) => {
      const db = await open(); if (!db) return fn(null);
      return new Promise((res, rej) => {
        const t = db.transaction('notes', mode), st = t.objectStore('notes'); let out;
        Promise.resolve(fn(st)).then(v => { out = v; });
        t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
      });
    };
    const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return {
      all: () => tx('readonly', st => st ? req(st.getAll()) : [...mem.values()]),
      put: n => tx('readwrite', st => { if (st) st.put(n); else mem.set(n.id, n); }),
      del: id => tx('readwrite', st => { if (st) st.delete(id); else mem.delete(id); }),
    };
  })();
  /* 保存するときは box（表示用の計算値）を落とす */
  const plain = n => ({ ...n, pages: n.pages.map(pg => pg.map(s => s.t === 'text'
    ? { t: 'text', x: s.x, y: s.y, tx: s.tx, c: s.c, fs: s.fs }
    : { p: s.p, c: s.c, w: s.w, t: s.t })) });

  /* ── 設定（この端末だけ） ── */
  const SET_KEY = 'weeky-note-settings';
  const settings = Object.assign({ pred: 16, smooth: 0.2, desync: true, finger: false, oneFingerPan: true, penSeen: false, showStat: false, color: COLORS[0], size: 3 },
    (() => { try { return JSON.parse(localStorage.getItem(SET_KEY)) || {}; } catch (_) { return {}; } })());
  const saveSettings = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(settings)); } catch (_) {} };

  /* ── ダイアログ（alert/confirm は使わない） ── */
  function dialog({ title, body = '', ok = 'OK', danger = false, cancel = true }) {
    return new Promise(res => {
      $('dlgTitle').textContent = title; $('dlgBody').innerHTML = body;
      $('dlgOk').textContent = ok; $('dlgOk').className = 'btn ' + (danger ? 'danger' : 'primary');
      $('dlgCancel').hidden = !cancel; $('dlg').hidden = false;
      const first = $('dlgBody').querySelector('input[type=text]'); if (first) setTimeout(() => { first.focus(); first.select(); }, 30);
      const done = v => { $('dlg').hidden = true; $('dlgForm').onsubmit = null; $('dlgCancel').onclick = null; res(v); };
      $('dlgForm').onsubmit = e => { e.preventDefault(); done(new FormData($('dlgForm'))); };
      $('dlgCancel').onclick = () => done(null);
    });
  }
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const fmt = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };

  /* ── 一覧 ── */
  let notes = [];
  async function showLibrary() {
    notes = (await DB.all()).sort((a, b) => b.updated - a.updated);
    $('editor').hidden = true; $('library').hidden = false; $('menu').hidden = true;
    $('empty').hidden = notes.length > 0;
    $('grid').innerHTML = notes.map(n => `
      <div class="card" data-id="${esc(n.id)}" role="button" tabindex="0">
        <div class="thumb"></div>
        <div class="name">${esc(n.title)}</div>
        <div class="meta"><span class="kind">${n.kind === 'inf' ? '無限' : n.pages.length + 'ページ'}</span><span>${fmt(n.updated)}</span></div>
        <button class="dots" aria-label="${esc(n.title)} のメニュー">⋯</button>
      </div>`).join('');
    $('grid').querySelectorAll('.card').forEach(el => {
      const n = notes.find(x => x.id === el.dataset.id);
      const th = el.querySelector('.thumb'); const r = th.getBoundingClientRect();
      th.appendChild(WeekyInk.renderThumb(n, Math.round(r.width) || 240, Math.round(r.height) || 180));
    });
    updateStorage();
  }
  $('grid').addEventListener('click', async e => {
    const card = e.target.closest('.card'); if (!card) return;
    const n = notes.find(x => x.id === card.dataset.id); if (!n) return;
    if (e.target.closest('.dots')) return noteMenu(n);
    openNote(n);
  });
  $('grid').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.classList.contains('card')) e.target.click(); });

  async function noteMenu(n) {
    const f = await dialog({ title: 'ノートの操作', body: `<label>名前<input type="text" name="title" value="${esc(n.title)}" maxlength="60"></label>
      <p style="margin-top:12px"><label class="chk"><input type="checkbox" name="del"> このノートを削除する（元に戻せない）</label></p>`, ok: '決定' });
    if (!f) return;
    if (f.get('del')) {
      const ok = await dialog({ title: `「${esc(n.title)}」を削除しますか？`, body: '<p>削除したノートは元に戻せません。</p>', ok: '削除', danger: true });
      if (!ok) return; await DB.del(n.id); return showLibrary();
    }
    const t = String(f.get('title') || '').trim(); if (t && t !== n.title) { n.title = t; await DB.put(plain(n)); showLibrary(); }
  }

  $('newNote').onclick = async () => {
    const pv = (w, h) => `<span class="pv" style="width:${w}px;height:${h}px"></span>`;
    const f = await dialog({
      title: '新しいノート', ok: '作る',
      body: `<input type="text" name="title" value="ノート ${notes.length + 1}" maxlength="60" aria-label="名前">
        <div class="choice">
          <label><input type="radio" name="kind" value="land" checked>${pv(44, 31)}ページ（横）</label>
          <label><input type="radio" name="kind" value="port">${pv(31, 44)}ページ（縦）</label>
          <label><input type="radio" name="kind" value="inf"><span class="pv" style="width:44px;height:31px;border-style:dashed"></span>無限</label>
        </div>`,
    });
    if (!f) return;
    const k = f.get('kind'), now = Date.now();
    const [pw, ph] = PAGE[k === 'port' ? 'port' : 'land'];
    const n = { id: uid(), title: String(f.get('title') || '').trim() || '無題', kind: k === 'inf' ? 'inf' : 'page', pw, ph, pages: [[]], created: now, updated: now };
    await DB.put(n); openNote(n);
  };

  /* ── 編集 ── */
  let ink = null, curNote = null, saveT = 0, dirty = false;
  function scheduleSave() {
    dirty = true; clearTimeout(saveT);
    saveT = setTimeout(flush, 600);
  }
  async function flush() {
    clearTimeout(saveT); if (!dirty || !curNote) return; dirty = false;
    curNote.updated = Date.now();
    try { await DB.put(plain(curNote)); } catch (err) { dirty = true; showStat('保存に失敗しました：' + (err && err.name || '')); }
  }
  // アプリを離れるときは入力中の文字も確定してから保存する
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { if (ink) ink.commitText(); flush(); } });
  window.addEventListener('pagehide', () => { if (ink) ink.commitText(); flush(); });

  function openNote(n) {
    curNote = n;
    $('library').hidden = true; $('editor').hidden = false;
    $('title').textContent = n.title;
    if (!ink) {
      ink = new WeekyInk($('paper'), { onChange: scheduleSave, onState: renderState });
      for (const k of ['pred', 'smooth', 'desync', 'finger', 'oneFingerPan', 'penSeen', 'color', 'size']) ink.set(k, settings[k]);
    }
    ink.open(n);
  }
  $('back').onclick = async () => { ink.commitText(); await flush(); curNote = null; showLibrary(); };
  $('title').onclick = async () => {
    const f = await dialog({ title: '名前を変える', body: `<input type="text" name="title" value="${esc(curNote.title)}" maxlength="60" aria-label="名前">`, ok: '変える' });
    const t = f && String(f.get('title') || '').trim(); if (!t) return;
    curNote.title = t; $('title').textContent = t; scheduleSave();
  };

  /* 道具 */
  $('swatches').innerHTML = COLORS.map(c => `<button class="sw" data-color="${c}" aria-label="色 ${c}"><i style="background:${c}"></i></button>`).join('');
  document.querySelectorAll('.tool').forEach(b => b.onclick = () => ink.set('tool', b.dataset.tool));
  $('swatches').onclick = e => {
    const b = e.target.closest('.sw'); if (!b) return;
    settings.color = b.dataset.color; saveSettings(); ink.set('color', settings.color);
    if (ink.opt.tool === 'er') ink.set('tool', 'pen');
  };
  document.querySelectorAll('.sz').forEach(b => b.onclick = () => {
    settings.size = +b.dataset.size; saveSettings(); ink.set('size', settings.size);
    document.querySelectorAll('.sz').forEach(x => x.classList.toggle('on', x === b));
  });
  document.querySelectorAll('.sz').forEach(x => x.classList.toggle('on', +x.dataset.size === settings.size));
  $('undo').onclick = () => ink.undo(); $('redo').onclick = () => ink.redo();
  $('pPrev').onclick = () => ink.page(-1); $('pNext').onclick = () => ink.page(1);
  $('pAdd').onclick = () => ink.addPage();
  $('fit').onclick = () => ink.fit();
  document.addEventListener('keydown', e => {
    if ($('editor').hidden || !$('dlg').hidden) return;
    if (e.target.closest && e.target.closest('textarea, input')) return;   // 文字の入力中はそちらの取り消しに任せる
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? ink.redo() : ink.undo(); }
  });

  function renderState(s) {
    if (s.penSeen && !settings.penSeen) { settings.penSeen = true; saveSettings(); }   // ペンを使った端末だと覚えておく（手のひら対策①）
    document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === s.tool));
    document.querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b.dataset.color === s.color && s.tool !== 'er'));
    $('undo').disabled = !s.canUndo; $('redo').disabled = !s.canRedo;
    $('pager').hidden = s.kind !== 'page';
    $('pInfo').textContent = `${s.page} / ${s.pages}`;
    $('pPrev').disabled = s.page <= 1; $('pNext').disabled = s.page >= s.pages;
    if (settings.showStat) showStat(`入力 ${s.hz}回/秒・低遅延 ${s.desync ? '有効' : '無効'}・${s.penSeen ? 'ペン検出' : 'ペン未検出'}・手のひら判定 ${s.palm}回・指の接触 ${s.touchW}px`);
  }
  function showStat(t) { $('stat').textContent = t; }

  /* 設定のポップオーバー */
  const fmtPred = v => v ? v + 'ms' : 'なし', fmtSm = v => v ? Math.round(v * 100) + '%' : 'なし';
  $('pred').value = settings.pred; $('predV').textContent = fmtPred(settings.pred);
  $('smooth').value = settings.smooth; $('smoothV').textContent = fmtSm(settings.smooth);
  $('desync').checked = settings.desync; $('finger').checked = settings.finger; $('oneFingerPan').checked = settings.oneFingerPan; $('showStat').checked = settings.showStat;
  $('more').onclick = e => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; };
  document.addEventListener('pointerdown', e => { if (!$('menu').hidden && !e.target.closest('#menu') && !e.target.closest('#more')) $('menu').hidden = true; });
  $('pred').oninput = e => { settings.pred = +e.target.value; $('predV').textContent = fmtPred(settings.pred); ink.set('pred', settings.pred); saveSettings(); };
  $('smooth').oninput = e => { settings.smooth = +e.target.value; $('smoothV').textContent = fmtSm(settings.smooth); ink.set('smooth', settings.smooth); saveSettings(); };
  $('desync').onchange = e => { settings.desync = e.target.checked; ink.set('desync', settings.desync); saveSettings(); renderState(ink.info()); };
  $('finger').onchange = e => { settings.finger = e.target.checked; ink.set('finger', settings.finger); saveSettings(); };
  $('oneFingerPan').onchange = e => { settings.oneFingerPan = e.target.checked; ink.set('oneFingerPan', settings.oneFingerPan); saveSettings(); };
  $('showStat').onchange = e => { settings.showStat = e.target.checked; saveSettings(); showStat(''); if (settings.showStat) renderState(ink.info()); };
  $('clearPage').onclick = async () => {
    $('menu').hidden = true;
    if (await dialog({ title: 'このページを全部消しますか？', body: '<p>「取り消し」で戻せます。</p>', ok: '消す', danger: true })) ink.clearPage();
  };
  $('delPage').onclick = async () => {
    $('menu').hidden = true;
    if (curNote.kind !== 'page' || curNote.pages.length < 2) { await dialog({ title: 'ページを削除できません', body: '<p>最後の1ページは削除できません。</p>', cancel: false }); return; }
    if (await dialog({ title: 'このページを削除しますか？', body: '<p>削除したページは元に戻せません。</p>', ok: '削除', danger: true })) ink.deletePage();
  };

  /* 画像として書き出す
   * iPadでは共有シートを出す（「画像を保存」で写真に入る）。共有できない環境ではダウンロードする。
   * 共有はタップの直後でないと断られるので、描く・PNGにするところは全部同期で済ませてから呼ぶ。 */
  const fileName = s => String(s).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'note';
  function dataUrlToFile(url, name) {
    const bin = atob(url.split(',')[1]), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new File([u], name, { type: 'image/png' });
  }
  $('exportImg').onclick = async () => {
    $('menu').hidden = true; ink.commitText();
    const n = curNote, multi = n.kind === 'page' && n.pages.length > 1;
    const f = await dialog({
      title: '画像として書き出す', ok: '書き出す',
      body: (multi ? `<div class="choice two">
          <label><input type="radio" name="scope" value="cur" checked>このページ（${ink.pi + 1}）</label>
          <label><input type="radio" name="scope" value="all">すべてのページ（${n.pages.length}枚）</label>
        </div>` : '') +
        `<p style="margin-top:12px"><label class="chk"><input type="checkbox" name="grid"> 方眼の点も入れる</label></p>
        <p>PNG画像になります。iPadでは共有の画面から「画像を保存」で写真に入ります。</p>`,
    });
    if (!f) return;
    const idx = multi && f.get('scope') === 'all' ? n.pages.map((_, i) => i) : [n.kind === 'page' ? ink.pi : 0];
    const files = [];
    for (const i of idx) {
      const cv = WeekyInk.renderExport(n, i, { grid: !!f.get('grid') });
      if (!cv) continue;
      const suf = n.kind === 'page' && n.pages.length > 1 ? `_${i + 1}` : '';
      files.push(dataUrlToFile(cv.toDataURL('image/png'), `${fileName(n.title)}${suf}.png`));
    }
    if (!files.length) { await dialog({ title: '書き出すものがありません', body: '<p>まだ何も書かれていません。</p>', cancel: false }); return; }
    if (navigator.canShare && navigator.canShare({ files })) {
      try { await navigator.share({ files, title: n.title }); return; }
      catch (err) { if (err && err.name === 'AbortError') return; }   // 閉じただけなら何もしない。それ以外はダウンロードへ
    }
    for (const file of files) {
      const a = document.createElement('a'), url = URL.createObjectURL(file);
      a.href = url; a.download = file.name; a.hidden = true; document.body.appendChild(a); a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 4000);
    }
  };

  /* ── 起動 ── */
  async function updateStorage() {
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const e = await navigator.storage.estimate();
        $('storage').textContent = `使用量 ${(e.usage / 1024 / 1024).toFixed(1)}MB`;
      }
    } catch (_) {}
  }
  $('ver').textContent = 'v' + APP_VERSION;
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
  showLibrary();
})();
