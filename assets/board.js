/* Обед 60 Онлайн — TV-табло. Показывает статусы, обновляется опросом RPC board_snapshot. */
(() => {
  'use strict';
  const { $, esc, fullName, initials, fmtClock, fmtShort, safePhoto, Backend, hasCloud } = window.Lunch;
  const LIMIT = 3600, WARN_AT = 300;

  const els = {
    clock: $('#tvClock'), date: $('#tvDate'), mode: $('#tvMode'), modeText: $('#tvModeText'),
    phone: $('#tvPhone'), phoneUrl: $('#phoneUrl'),
    statWorking: $('#statWorking'), statLunch: $('#statLunch'), statOther: $('#statOther'),
    countWorking: $('#countWorking'), countAway: $('#countAway'), awayCounts: $('#awayCounts'),
    workingList: $('#workingList'), awayList: $('#awayList'), toast: $('#toast'), toastText: $('#toastText'),
    gate: $('#boardGate'), gateForm: $('#boardGateForm'), gateInput: $('#boardInvite'), gateError: $('#boardGateError'), gateSubmit: $('#boardGateSubmit')
  };

  const INVITE_KEY = 'lunch60_board_invite';
  function getInvite() { try { return localStorage.getItem(INVITE_KEY) || ''; } catch (_) { return ''; } }
  function setInvite(v) { try { if (v) localStorage.setItem(INVITE_KEY, v); else localStorage.removeItem(INVITE_KEY); } catch (_) {} }
  let invite = getInvite();

  const phoneHref = new URL('phone/index.html', location.href).href;
  els.phone.href = phoneHref;
  els.phoneUrl.textContent = phoneHref.replace(/index\.html$/, '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (!hasCloud) els.phone.title = 'Демо-режим: телефонный кабинет работает в этом же браузере';

  let snap = null, offset = 0, sig = '', failures = 0, toastTimer = 0, photoTick = 0;
  const photos = new Map();
  const tz = () => (snap && snap.timezone && snap.timezone !== 'local' ? snap.timezone : undefined);
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  function setMode(kind, text) {
    els.mode.className = 'chip' + (kind === 'demo' ? ' is-demo' : kind === 'off' ? ' is-off' : '');
    els.modeText.textContent = text;
  }
  function showToast(text, kind) {
    els.toastText.textContent = text;
    els.toast.classList.toggle('is-warn', kind === 'warn');
    els.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('is-visible'), 3400);
  }
  function fmtClockTz(ms) {
    try { return new Intl.DateTimeFormat('ru-RU', { timeZone: tz(), hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(ms)); }
    catch (_) { return new Date(ms).toLocaleTimeString('ru-RU'); }
  }
  function fmtDateTz(ms) {
    try { return cap(new Intl.DateTimeFormat('ru-RU', { timeZone: tz(), weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(ms))); }
    catch (_) { return cap(new Date(ms).toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })); }
  }
  function fmtTimeTz(ms) {
    try { return new Intl.DateTimeFormat('ru-RU', { timeZone: tz(), hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)); }
    catch (_) { return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
  }

  function cachedPhoto(emp) {
    if (!emp.photo_hash) return null;
    const c = photos.get(emp.id);
    return c && c.hash === emp.photo_hash && c.data ? c.data : null;
  }
  function ensurePhoto(emp) {
    if (!emp.photo_hash) return;
    const c = photos.get(emp.id);
    if (c && c.hash === emp.photo_hash && (c.data || c.pending)) return;
    if (c && c.pending) return;
    const item = { hash: emp.photo_hash, data: null, pending: true };
    photos.set(emp.id, item);
    Backend.photo(emp.id, invite).then((data) => {
      const s = safePhoto(data);
      const cur = photos.get(emp.id);
      if (!cur || cur.hash !== emp.photo_hash) return;
      cur.pending = false; cur.data = s;
      if (s) applyPhoto(emp.id, s);
    }).catch(() => {
      const cur = photos.get(emp.id);
      if (cur && cur.hash === emp.photo_hash) cur.pending = false;
    });
  }
  function applyPhoto(id, data) {
    document.querySelectorAll('[data-avatar-for="' + id + '"]').forEach((slot) => {
      const img = document.createElement('img');
      img.className = 'avatar'; img.src = data; img.alt = ''; img.draggable = false;
      slot.replaceChildren(img);
    });
  }
  function avatarHTML(emp) {
    const src = cachedPhoto(emp);
    const inner = src
      ? '<img class="avatar" src="' + esc(src) + '" alt="" draggable="false">'
      : '<span class="avatar avatar-fallback" aria-hidden="true">' + esc(initials(emp)) + '</span>';
    return '<span class="avatar-slot" data-avatar-for="' + esc(emp.id) + '">' + inner + '</span>';
  }

  function liveFor(emp, nowServer) {
    const a = emp.active;
    const extra = a ? Math.max(0, Math.floor((nowServer - snap.server_now_ms) / 1000)) : 0;
    const usedLunch = emp.used_lunch_seconds + (a && a.category === 'lunch' ? extra : 0);
    const usedOther = emp.used_other_seconds + (a && a.category === 'other' ? extra : 0);
    return {
      usedLunch, usedOther,
      remaining: Math.max(0, LIMIT - usedLunch), over: Math.max(0, usedLunch - LIMIT),
      elapsed: a ? Math.max(0, Math.floor((nowServer - a.started_at_ms) / 1000)) : 0
    };
  }

  function workCardHTML(emp) {
    const lv = liveFor(emp, snap.server_now_ms);
    const pct = Math.min(100, lv.usedLunch / LIMIT * 100);
    let label, value, pcls = '';
    if (lv.over > 0) { label = 'Лимит 60:00 · перерасход'; value = '+' + fmtClock(lv.over); pcls = ' is-over'; }
    else if (lv.remaining <= 0) { label = 'Лимит 60:00 исчерпан'; value = '0:00'; pcls = ' is-over'; }
    else { label = 'Осталось на обед'; value = fmtClock(lv.remaining); pcls = lv.remaining <= WARN_AT ? ' is-near' : ''; }
    return '<article class="tv-card tv-work-card" data-employee-id="' + esc(emp.id) + '">'
      + '<div class="tv-person">' + avatarHTML(emp)
      + '<div class="tv-person-text"><span class="tv-name">' + esc(fullName(emp)) + '</span><span class="tv-role">' + esc(emp.position || 'Сотрудник') + '</span></div></div>'
      + '<div class="tv-work-body"><div class="tv-work-row"><span>' + label + '</span><strong>' + value + '</strong></div>'
      + '<div class="progress' + pcls + '" role="progressbar" aria-label="Использовано обеденного времени: ' + esc(fullName(emp)) + '" aria-valuemin="0" aria-valuemax="60" aria-valuenow="' + Math.min(60, Math.round(lv.usedLunch / 60)) + '"><span style="width:' + pct.toFixed(1) + '%"></span></div>'
      + '<div class="tv-work-meta"><span>' + (lv.usedLunch > 0 ? 'Использовано ' + fmtShort(lv.usedLunch) : '60 минут свободно') + '</span><span>На рабочем месте</span></div></div></article>';
  }

  function awayCardHTML(emp, nowServer) {
    const a = emp.active, other = a.category === 'other';
    const lv = liveFor(emp, nowServer);
    const pct = Math.min(100, lv.usedLunch / LIMIT * 100);
    let cls = other ? 'is-other' : 'is-lunch', label, side, pcls = '';
    if (other) {
      label = 'Длительность';
      side = '<span class="tv-side-label">Обед: осталось</span><strong class="tv-side-value">' + fmtClock(lv.remaining) + '</strong>';
    } else if (lv.over > 0) {
      cls += ' is-over'; label = 'На обеде · лимит превышен'; pcls = ' is-over';
      side = '<span class="tv-side-label">Перерасход</span><strong class="tv-side-value">+' + fmtClock(lv.over) + '</strong>';
    } else if (lv.remaining <= 0) {
      cls += ' is-over'; label = 'На обеде · лимит исчерпан'; pcls = ' is-over';
      side = '<span class="tv-side-label">Осталось</span><strong class="tv-side-value">0:00</strong>';
    } else {
      if (lv.remaining <= WARN_AT) { cls += ' is-near'; pcls = ' is-near'; label = 'На обеде · скоро возвращаться'; }
      else label = 'На обеде';
      side = '<span class="tv-side-label">Осталось</span><strong class="tv-side-value">' + fmtClock(lv.remaining) + '</strong>';
    }
    return '<article class="tv-card tv-away-card ' + cls + '" data-live-card="' + esc(emp.id) + '">'
      + '<div class="tv-away-top">' + avatarHTML(emp)
      + '<div class="tv-person-text"><span class="tv-name">' + esc(fullName(emp)) + '</span><span class="tv-role">' + esc(emp.position || 'Сотрудник') + '</span></div>'
      + '<span class="tag ' + (other ? 'tag-other' : 'tag-lunch') + '">' + (other ? 'Прочее' : 'Обед') + '</span></div>'
      + (other ? '<p class="tv-reason">Причина: <strong>' + esc(a.reason) + '</strong></p>' : '')
      + '<div class="tv-away-timer"><div><span class="tv-timer-label">' + label + '</span><strong class="tv-big-timer" data-live-elapsed>' + fmtClock(lv.elapsed) + '</strong></div>'
      + '<div class="tv-away-side">' + side + '</div></div>'
      + (other
        ? '<div class="tv-other-note">Обеденный лимит не расходуется</div>'
        : '<div class="progress' + pcls + '" role="progressbar" aria-label="Использовано обеденного времени: ' + esc(fullName(emp)) + '" aria-valuemin="0" aria-valuemax="60" aria-valuenow="' + Math.min(60, Math.round(lv.usedLunch / 60)) + '"><span style="width:' + pct.toFixed(1) + '%"></span></div>')
      + '<div class="tv-away-foot"><span>Начало в ' + fmtTimeTz(a.started_at_ms) + '</span><span>Возврат — с телефона</span></div></article>';
  }

  function buildBoard() {
    const nowServer = Date.now() + offset;
    const emps = snap.employees;
    const working = emps.filter((e) => !e.active);
    const away = emps.filter((e) => e.active).sort((a, b) => {
      if (a.active.category !== b.active.category) return a.active.category === 'lunch' ? -1 : 1;
      return a.active.started_at_ms - b.active.started_at_ms;
    });
    const lunch = away.filter((e) => e.active.category === 'lunch').length;
    const other = away.length - lunch;
    els.statWorking.textContent = String(working.length);
    els.statLunch.textContent = String(lunch);
    els.statOther.textContent = String(other);
    els.countWorking.textContent = String(working.length);
    els.countAway.textContent = String(away.length);
    els.awayCounts.textContent = 'Обед ' + lunch + ' · Прочее ' + other;

    if (!emps.length) {
      els.workingList.innerHTML = '<div class="tv-empty"><h3>Пока никто не зарегистрировался</h3><p>Откройте сайт с телефона, создайте профиль — и сотрудник появится на табло. Адрес для телефона:</p><p class="phone-big">' + esc(phoneHref) + '</p></div>';
      els.awayList.innerHTML = '<div class="tv-empty"><h3>Здесь пока пусто</h3><p>Сотрудники на обеде или по другой причине появятся в этой колонке.</p></div>';
    } else {
      els.workingList.innerHTML = working.length ? working.map(workCardHTML).join('')
        : '<div class="tv-empty"><h3>Все на выезде</h3><p>В рабочей зоне пока никого нет — откройте правую колонку.</p></div>';
      els.awayList.innerHTML = away.length ? away.map((e) => awayCardHTML(e, nowServer)).join('')
        : '<div class="tv-empty"><h3>Все на рабочих местах</h3><p>Обедов и отлучек сейчас нет. Как только кто-то уйдёт, карточка появится здесь.</p></div>';
    }
    emps.forEach(ensurePhoto);
  }

  function updateLive(nowServer) {
    if (!snap) return;
    const nowTz = nowServer;
    els.clock.textContent = fmtClockTz(nowTz);
    els.date.textContent = fmtDateTz(nowTz);
    const byId = new Map(snap.employees.map((e) => [e.id, e]));
    document.querySelectorAll('[data-live-card]').forEach((card) => {
      const emp = byId.get(card.dataset.liveCard);
      if (!emp || !emp.active) return;
      const a = emp.active, other = a.category === 'other';
      const lv = liveFor(emp, nowServer);
      const elapsedEl = card.querySelector('[data-live-elapsed]');
      if (elapsedEl) elapsedEl.textContent = fmtClock(lv.elapsed);
      const labelEl = card.querySelector('.tv-timer-label');
      const sideEl = card.querySelector('.tv-away-side');
      if (!labelEl || !sideEl) return;
      if (other) {
        labelEl.textContent = 'Длительность';
        sideEl.innerHTML = '<span class="tv-side-label">Обед: осталось</span><strong class="tv-side-value">' + fmtClock(lv.remaining) + '</strong>';
        return;
      }
      let overState = false, nearState = false, label, side, pcls = '', pct = Math.min(100, lv.usedLunch / LIMIT * 100);
      if (lv.over > 0) {
        overState = true; label = 'На обеде · лимит превышен'; pcls = 'is-over';
        side = '<span class="tv-side-label">Перерасход</span><strong class="tv-side-value">+' + fmtClock(lv.over) + '</strong>';
      } else if (lv.remaining <= 0) {
        overState = true; label = 'На обеде · лимит исчерпан'; pcls = 'is-over';
        side = '<span class="tv-side-label">Осталось</span><strong class="tv-side-value">0:00</strong>';
      } else {
        nearState = lv.remaining <= WARN_AT; pcls = nearState ? 'is-near' : '';
        label = nearState ? 'На обеде · скоро возвращаться' : 'На обеде';
        side = '<span class="tv-side-label">Осталось</span><strong class="tv-side-value">' + fmtClock(lv.remaining) + '</strong>';
      }
      card.classList.toggle('is-over', overState);
      card.classList.toggle('is-near', nearState);
      if (labelEl.textContent !== label) labelEl.textContent = label;
      if (sideEl.dataset.sig !== side) { sideEl.innerHTML = side; sideEl.dataset.sig = side; }
      const prog = card.querySelector('.progress');
      if (prog) {
        prog.classList.toggle('is-over', pcls === 'is-over');
        prog.classList.toggle('is-near', pcls === 'is-near');
        prog.setAttribute('aria-valuenow', String(Math.min(60, Math.round(lv.usedLunch / 60))));
        const bar = prog.querySelector('span'); if (bar) bar.style.width = pct.toFixed(1) + '%';
      }
    });
  }

  function render() {
    if (!snap) return;
    const nextSig = JSON.stringify({
      day: snap.day,
      e: snap.employees.map((e) => [e.id, e.first_name, e.last_name, e.position, e.photo_hash, e.active ? [e.active.id, e.active.category, e.active.reason, e.active.started_at_ms] : 0])
    });
    if (nextSig !== sig) { sig = nextSig; buildBoard(); }
    updateLive(Date.now() + offset);
  }

  function showFatal(err) {
    els.workingList.innerHTML = '<div class="tv-fatal"><h3>Не удалось загрузить табло</h3><p>' + esc((err && err.message) || 'Проверьте подключение к интернету и настройки config.js.') + '</p><button type="button" class="btn btn-secondary" data-retry>Повторить</button></div>';
    els.awayList.innerHTML = '<div class="tv-empty"><h3>Нет данных</h3><p>Табло попробует переподключиться автоматически.</p></div>';
  }

  function isInviteError(err) {
    return /код офиса/i.test(String((err && err.message) || ''));
  }

  function showGate(message) {
    snap = null; sig = '';
    els.workingList.innerHTML = '';
    els.awayList.innerHTML = '';
    const wasHidden = els.gate.classList.contains('hidden');
    els.gate.classList.remove('hidden');
    if (wasHidden) {
      els.gateInput.value = '';
      setTimeout(() => { try { els.gateInput.focus(); } catch (_) {} }, 80);
    }
    els.gateError.textContent = message || '';
    setMode('off', 'Нужен код офиса');
  }

  function hideGate() { els.gate.classList.add('hidden'); }

  function applySnapshot(data) {
    if (!data || !Array.isArray(data.employees)) throw new Error('Сервер вернул неожиданный ответ. Проверьте, что SQL-схема применена полностью.');
    snap = data;
    const srv = Number(data.server_now_ms);
    offset = (Number.isFinite(srv) ? srv : Date.now()) - Date.now();
    failures = 0;
    hideGate();
    setMode(hasCloud ? 'ok' : 'demo', hasCloud ? 'Онлайн' : 'Демо-режим');
    render();
  }

  let refreshing = false;
  async function refresh() {
    if (refreshing) return;
    if (!invite) {
      if (els.gate.classList.contains('hidden')) showGate();
      return;
    }
    refreshing = true;
    try {
      const data = await Backend.board(invite);
      applySnapshot(data);
    } catch (err) {
      if (isInviteError(err)) {
        setInvite(''); invite = '';
        showGate('Неверный код офиса. Уточните его у администратора.');
        return;
      }
      failures++;
      setMode('off', 'Нет связи');
      if (!snap) showFatal(err);
      else if (failures === 1) showToast('Нет связи с сервером. Показываю последние данные.', 'warn');
    } finally {
      refreshing = false;
    }
  }

  if (els.gateForm) {
    els.gateForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = els.gateInput.value.trim();
      if (!v) { els.gateError.textContent = 'Введите код офиса.'; els.gateInput.focus(); return; }
      els.gateError.textContent = '';
      els.gateSubmit.disabled = true;
      const label = els.gateSubmit.dataset.label || els.gateSubmit.textContent;
      els.gateSubmit.dataset.label = label;
      els.gateSubmit.textContent = 'Проверяем…';
      invite = v;
      try {
        const data = await Backend.board(invite);
        setInvite(v);
        applySnapshot(data);
        els.gateInput.value = '';
      } catch (err) {
        invite = '';
        els.gateError.textContent = isInviteError(err) ? 'Неверный код офиса. Уточните его у администратора.' : ((err && err.message) || 'Не удалось проверить код. Попробуйте ещё раз.');
        try { els.gateInput.focus(); els.gateInput.select(); } catch (_) {}
      } finally {
        els.gateSubmit.disabled = false;
        els.gateSubmit.textContent = label;
      }
    });
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-retry]')) { els.workingList.innerHTML = '<div class="tv-empty"><h3>Загружаем табло…</h3><p>Пробуем подключиться снова.</p></div>'; refresh(); }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  window.addEventListener('online', () => refresh());
  window.addEventListener('focus', () => refresh());

  if (!hasCloud) setMode('demo', 'Демо-режим');
  if (invite) { hideGate(); refresh(); }
  else { showGate(); }
  setInterval(() => { if (snap) updateLive(Date.now() + offset); }, 500);
  setInterval(refresh, Math.max(2000, Number(window.Lunch.cfg.pollMs) || 4000));
  setInterval(() => { photoTick++; if (snap) snap.employees.forEach(ensurePhoto); }, 60000);
})();
