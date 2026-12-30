/* Обед 60 Онлайн — телефонный кабинет: регистрация, вход, смена PIN, уход и возврат. */
(() => {
  'use strict';
  const { $, esc, fullName, initials, fmtClock, fmtShort, fmtMins, compressPhoto, safePhoto, Backend, hasCloud, DEMO_INVITE, LIMIT, WARN_AT, cfg } = window.Lunch;
  const TOKEN_KEY = 'lunch60_online_token';

  const el = {
    mode: $('#phoneMode'), modeText: $('#phoneModeText'),
    loading: $('#viewLoading'), auth: $('#viewAuth'), cabinet: $('#viewCabinet'),
    tabLogin: $('#tabLogin'), tabRegister: $('#tabRegister'),
    loginForm: $('#loginForm'), loginName: $('#loginName'), loginPin: $('#loginPin'), loginError: $('#loginError'), loginSubmit: $('#loginSubmit'),
    registerForm: $('#registerForm'), regLastName: $('#regLastName'), regFirstName: $('#regFirstName'), regLogin: $('#regLogin'), regPosition: $('#regPosition'),
    regPin: $('#regPin'), regPin2: $('#regPin2'), regInvite: $('#regInvite'), regError: $('#regError'), regSubmit: $('#regSubmit'),
    regPhotoInput: $('#regPhotoInput'), regPhotoBtn: $('#regPhotoBtn'), regPhotoPreview: $('#regPhotoPreview'),
    demoHint: $('#demoHint'), demoInvite: $('#demoInvite'),
    meName: $('#meName'), meCard: $('#meCard'), statusCard: $('#statusCard'), btnLogout: $('#btnLogout'), btnOpenPin: $('#btnOpenPin'), linkBoard: $('#linkBoard'),
    reasonDialog: $('#reasonDialog'), reasonForm: $('#reasonForm'), reasonClose: $('#reasonClose'), reasonCancel: $('#reasonCancel'), reasonInput: $('#reasonInput'),
    reasonChips: $('#reasonChips'), reasonPreview: $('#reasonPreview'), reasonError: $('#reasonError'), reasonProfile: $('#reasonProfile'), reasonSubmit: $('#reasonSubmit'),
    pinDialog: $('#pinDialog'), pinForm: $('#pinForm'), pinClose: $('#pinClose'), pinCancel: $('#pinCancel'), curPin: $('#curPin'), newPin: $('#newPin'), newPin2: $('#newPin2'), pinError: $('#pinError'), pinSubmit: $('#pinSubmit'),
    toast: $('#toast'), toastText: $('#toastText')
  };

  let token = '', state = null, pendingPhoto = null, baseLocalMs = 0, busy = false, toastTimer = 0, pollTimer = 0;
  const nameRx = /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё '-]{1,39}$/;
  const loginRx = /^[a-z0-9_.-]{3,24}$/;
  const cap = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  function getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { return ''; } }
  function setToken(v) { try { if (v) localStorage.setItem(TOKEN_KEY, v); else localStorage.removeItem(TOKEN_KEY); } catch (_) {} }
  function setMode(kind, text) {
    el.mode.className = 'chip' + (kind === 'demo' ? ' is-demo' : kind === 'off' ? ' is-off' : '');
    el.modeText.textContent = text;
  }
  function showToast(text, kind) {
    el.toastText.textContent = text;
    el.toast.classList.toggle('is-warn', kind === 'warn');
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 3600);
  }
  function switchView(name) {
    el.loading.classList.toggle('hidden', name !== 'loading');
    el.auth.classList.toggle('hidden', name !== 'auth');
    el.cabinet.classList.toggle('hidden', name !== 'cabinet');
    window.scrollTo(0, 0);
  }
  function switchTab(tab) {
    const login = tab === 'login';
    el.tabLogin.classList.toggle('is-active', login); el.tabRegister.classList.toggle('is-active', !login);
    el.tabLogin.setAttribute('aria-selected', String(login)); el.tabRegister.setAttribute('aria-selected', String(!login));
    el.loginForm.classList.toggle('hidden', !login); el.registerForm.classList.toggle('hidden', login);
    el.loginError.textContent = ''; el.regError.textContent = '';
  }
  function setBtnBusy(btn, isBusy, busyText) {
    if (!btn) return;
    if (isBusy) { if (!btn.dataset.label) btn.dataset.label = btn.textContent; btn.disabled = true; btn.textContent = busyText; }
    else { btn.disabled = false; if (btn.dataset.label) btn.textContent = btn.dataset.label; }
  }
  function isSessionError(err) {
    const m = String((err && err.message) || '');
    return (err && err.code === '28000') || /сесси/i.test(m);
  }
  function closeDialog(d) { if (d && d.open) d.close(); }
  function updateBodyModal() {
    const open = (el.reasonDialog && el.reasonDialog.open) || (el.pinDialog && el.pinDialog.open);
    document.body.classList.toggle('modal-open', !!open);
  }

  /* ---------- avatar / live state ---------- */
  function avatarHTML(photo, first, last, extraClass) {
    const src = safePhoto(photo);
    if (src) return '<img class="avatar ' + (extraClass || '') + '" src="' + esc(src) + '" alt="Фото: ' + esc(((first || '') + ' ' + (last || '')).trim()) + '">';
    return '<span class="avatar avatar-fallback ' + (extraClass || '') + '" role="img" aria-label="Аватар">' + esc(initials({ first_name: first, last_name: last })) + '</span>';
  }
  function liveValues() {
    if (!state) return { usedLunch: 0, usedOther: 0, remaining: LIMIT, over: 0, elapsed: 0 };
    const extra = Math.max(0, Math.floor((Date.now() - baseLocalMs) / 1000));
    const a = state.active;
    const usedLunch = (state.used_lunch_seconds || 0) + (a && a.category === 'lunch' ? extra : 0);
    const usedOther = (state.used_other_seconds || 0) + (a && a.category === 'other' ? extra : 0);
    const elapsed = a ? Math.max(0, Math.floor((state.server_now_ms - a.started_at_ms) / 1000) + extra) : 0;
    return { usedLunch, usedOther, remaining: Math.max(0, LIMIT - usedLunch), over: Math.max(0, usedLunch - LIMIT), elapsed };
  }

  function renderCabinet() {
    if (!state) return;
    const a = state.active, lv = liveValues();
    el.meName.textContent = 'Привет, ' + state.first_name + '!';
    el.meCard.innerHTML = avatarHTML(state.photo, state.first_name, state.last_name)
      + '<div class="me-text"><div class="me-name">' + esc(fullName({ first_name: state.first_name, last_name: state.last_name })) + '</div>'
      + '<div class="me-role">' + esc(state.position || 'Сотрудник') + '</div><div class="me-login">@' + esc(state.login) + '</div></div>';

    if (!a) {
      const pct = Math.min(100, lv.usedLunch / LIMIT * 100);
      const pcls = lv.over > 0 || lv.remaining <= 0 ? ' is-over' : lv.remaining <= WARN_AT ? ' is-near' : '';
      el.statusCard.className = 'card status-card is-working';
      el.statusCard.innerHTML = '<p class="status-kicker">Сейчас</p><h2 class="status-title">Вы на рабочем месте</h2>'
        + '<div class="status-remaining"><span class="label">' + (lv.over > 0 ? 'Лимит 60:00 · перерасход' : lv.remaining <= 0 ? 'Лимит 60:00 исчерпан' : 'Осталось на обед') + '</span><strong id="liveRemaining">' + (lv.over > 0 ? '+' + fmtClock(lv.over) : lv.remaining <= 0 ? '0:00' : fmtClock(lv.remaining)) + '</strong></div>'
        + '<div class="progress' + pcls + '" id="liveProgress" role="progressbar" aria-label="Использовано обеденного времени" aria-valuemin="0" aria-valuemax="60" aria-valuenow="' + Math.min(60, Math.round(lv.usedLunch / 60)) + '"><span style="width:' + pct.toFixed(1) + '%"></span></div>'
        + '<div class="status-meta"><span>Использовано сегодня: ' + (lv.usedLunch > 0 ? fmtShort(lv.usedLunch) : '0 мин') + '</span><span>Лимит 60 минут</span></div>'
        + '<button type="button" class="p-btn" data-p-act="open-reason" id="btnLeave">Уйти на обед</button>'
        + '<p class="status-hint">Нажмите и при желании укажите причину. Без причины — обычный обед.</p>';
      updateLive();
      return;
    }

    const other = a.category === 'other';
    if (other) {
      el.statusCard.className = 'card status-card is-other';
      el.statusCard.innerHTML = '<p class="status-kicker">Сейчас</p><h2 class="status-title">Вы отсутствуете <span class="tag tag-other">Прочее</span></h2>'
        + '<p class="status-note">Причина: <strong>' + esc(a.reason) + '</strong></p>'
        + '<div class="status-timer-row"><div><span class="timer-label">Длительность</span><strong class="big js-elapsed">' + fmtClock(lv.elapsed) + '</strong></div>'
        + '<div class="side"><span class="js-side-label">Обед: осталось</span><strong class="js-side-value">' + fmtClock(lv.remaining) + '</strong></div></div>'
        + '<div class="status-meta" style="margin:8px 0 10px"><span>Обеденный лимит не расходуется</span><span>Прочее сегодня: ' + (lv.usedOther > 0 ? fmtShort(lv.usedOther) : '0 мин') + '</span></div>'
        + '<button type="button" class="p-btn is-return" data-p-act="end-break" id="btnReturn">Я вернулся</button>'
        + '<p class="status-hint">Время «Прочего» не списывается из 60 обеденных минут.</p>';
      updateLive();
      return;
    }

    const over = lv.over > 0, atLimit = !over && lv.remaining <= 0, near = !over && !atLimit && lv.remaining <= WARN_AT;
    const cls = 'is-lunch' + (over || atLimit ? ' is-over' : near ? ' is-near' : '');
    const pct = Math.min(100, lv.usedLunch / LIMIT * 100);
    const title = over || atLimit ? 'Лимит обеда исчерпан' : near ? 'Скоро возвращаться' : 'Вы на обеде';
    const hint = over || atLimit ? 'Лимит 60 минут на сегодня исчерпан — время идёт в перерасход.' : near ? 'До конца лимита осталось меньше 5 минут.' : 'Время обеда списывается из лимита 60 минут в день.';
    el.statusCard.className = 'card status-card ' + cls;
    el.statusCard.innerHTML = '<p class="status-kicker">Сейчас</p><h2 class="status-title">' + title + ' <span class="tag tag-lunch">Обед</span></h2>'
      + '<div class="status-timer-row"><div><span class="timer-label">На обеде</span><strong class="big js-elapsed">' + fmtClock(lv.elapsed) + '</strong></div>'
      + '<div class="side"><span class="js-side-label">' + (over ? 'Перерасход' : 'Осталось') + '</span><strong class="js-side-value">' + (over ? '+' + fmtClock(lv.over) : fmtClock(lv.remaining)) + '</strong></div></div>'
      + '<div class="progress' + (over || atLimit ? ' is-over' : near ? ' is-near' : '') + ' js-progress" role="progressbar" aria-label="Использовано обеденного времени" aria-valuemin="0" aria-valuemax="60" aria-valuenow="' + Math.min(60, Math.round(lv.usedLunch / 60)) + '"><span style="width:' + pct.toFixed(1) + '%"></span></div>'
      + '<div class="status-meta"><span>Использовано сегодня: ' + fmtShort(lv.usedLunch) + ' из 60 мин</span><span>Начало в ' + new Date(a.started_at_ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) + '</span></div>'
      + '<button type="button" class="p-btn is-return" data-p-act="end-break" id="btnReturn">Я вернулся</button>'
      + '<p class="status-hint js-lunch-hint">' + hint + '</p>';
    updateLive();
  }

  function updateLive() {
    if (!state || el.cabinet.classList.contains('hidden')) return;
    const lv = liveValues(), a = state.active, card = el.statusCard;
    if (!a) {
      const rem = card.querySelector('#liveRemaining'); if (rem) rem.textContent = lv.over > 0 ? '+' + fmtClock(lv.over) : lv.remaining <= 0 ? '0:00' : fmtClock(lv.remaining);
      const prog = card.querySelector('#liveProgress');
      if (prog) {
        prog.className = 'progress' + (lv.over > 0 || lv.remaining <= 0 ? ' is-over' : lv.remaining <= WARN_AT ? ' is-near' : '');
        prog.setAttribute('aria-valuenow', String(Math.min(60, Math.round(lv.usedLunch / 60))));
        const bar = prog.querySelector('span'); if (bar) bar.style.width = Math.min(100, lv.usedLunch / LIMIT * 100).toFixed(1) + '%';
      }
      return;
    }
    const elapsedEl = card.querySelector('.js-elapsed'); if (elapsedEl) elapsedEl.textContent = fmtClock(lv.elapsed);
    const sideVal = card.querySelector('.js-side-value'), sideLabel = card.querySelector('.js-side-label');
    if (a.category === 'other') { if (sideVal) sideVal.textContent = fmtClock(lv.remaining); return; }
    const over = lv.over > 0, atLimit = !over && lv.remaining <= 0, near = !over && !atLimit && lv.remaining <= WARN_AT;
    card.classList.toggle('is-over', over || atLimit);
    card.classList.toggle('is-near', near);
    if (sideLabel && sideVal) {
      sideLabel.textContent = over ? 'Перерасход' : 'Осталось';
      sideVal.textContent = over ? '+' + fmtClock(lv.over) : fmtClock(lv.remaining);
    }
    const title = card.querySelector('.status-title');
    if (title) title.childNodes[0].nodeValue = (over || atLimit ? 'Лимит обеда исчерпан ' : near ? 'Скоро возвращаться ' : 'Вы на обеде ');
    const hint = card.querySelector('.js-lunch-hint');
    if (hint) hint.textContent = over || atLimit ? 'Лимит 60 минут на сегодня исчерпан — время идёт в перерасход.' : near ? 'До конца лимита осталось меньше 5 минут.' : 'Время обеда списывается из лимита 60 минут в день.';
    const prog = card.querySelector('.js-progress');
    if (prog) {
      prog.className = 'progress js-progress' + (over || atLimit ? ' is-over' : near ? ' is-near' : '');
      prog.setAttribute('aria-valuenow', String(Math.min(60, Math.round(lv.usedLunch / 60))));
      const bar = prog.querySelector('span'); if (bar) bar.style.width = Math.min(100, lv.usedLunch / LIMIT * 100).toFixed(1) + '%';
    }
  }

  function updateState(st) {
    state = st; baseLocalMs = Date.now();
    if (!el.cabinet.classList.contains('hidden')) renderCabinet();
  }

  /* ---------- auth ---------- */
  function signedIn(newToken, newState, toastText) {
    token = newToken; setToken(token); state = newState; baseLocalMs = Date.now();
    switchView('cabinet'); renderCabinet();
    if (toastText) showToast(toastText);
  }
  function logoutLocal(message) {
    const t = token; token = ''; state = null; setToken('');
    closeDialog(el.reasonDialog); closeDialog(el.pinDialog);
    el.loginError.textContent = message || '';
    switchView('auth'); switchTab('login');
  }
  async function doLogout() {
    const t = token;
    if (t) { try { await Backend.logout(t); } catch (_) {} }
    closeDialog(el.reasonDialog); closeDialog(el.pinDialog);
    token = ''; state = null; setToken('');
    el.loginError.textContent = '';
    switchView('auth'); switchTab('login');
    showToast('Вы вышли из аккаунта');
  }
  async function onLoginSubmit(e) {
    e.preventDefault();
    const login = el.loginName.value.trim().toLowerCase(), pin = el.loginPin.value.trim();
    el.loginError.textContent = '';
    if (!login) { el.loginError.textContent = 'Введите логин.'; el.loginName.focus(); return; }
    if (!/^\d{4}$/.test(pin)) { el.loginError.textContent = 'PIN — ровно 4 цифры.'; el.loginPin.focus(); return; }
    busy = true; setBtnBusy(el.loginSubmit, true, 'Входим…');
    try {
      const res = await Backend.login({ login, pin });
      if (!res || !res.token || !res.state) throw new Error('Сервер вернул неожиданный ответ. Попробуйте ещё раз.');
      el.loginPin.value = '';
      signedIn(res.token, res.state);
    } catch (err) {
      el.loginError.textContent = (err && err.message) || 'Не удалось войти. Попробуйте ещё раз.';
    } finally { busy = false; setBtnBusy(el.loginSubmit, false); }
  }
  async function onRegisterSubmit(e) {
    e.preventDefault();
    const lastName = el.regLastName.value.trim(), firstName = el.regFirstName.value.trim();
    const login = el.regLogin.value.trim().toLowerCase(), position = el.regPosition.value.trim();
    const pin = el.regPin.value.trim(), pin2 = el.regPin2.value.trim(), invite = el.regInvite.value.trim();
    el.regError.textContent = '';
    if (!nameRx.test(lastName)) { el.regError.textContent = 'Фамилия — только буквы, пробел или дефис, от 2 до 40 символов.'; el.regLastName.focus(); return; }
    if (!nameRx.test(firstName)) { el.regError.textContent = 'Имя — только буквы, пробел или дефис, от 2 до 40 символов.'; el.regFirstName.focus(); return; }
    if (!loginRx.test(login)) { el.regError.textContent = 'Логин — от 3 до 24 символов: латинские буквы, цифры, точка, дефис или подчёркивание.'; el.regLogin.focus(); return; }
    if (position.length > 60) { el.regError.textContent = 'Должность — не длиннее 60 символов.'; el.regPosition.focus(); return; }
    if (!/^\d{4}$/.test(pin)) { el.regError.textContent = 'Придумайте PIN ровно из 4 цифр.'; el.regPin.focus(); return; }
    if (pin !== pin2) { el.regError.textContent = 'PIN не совпадает. Введите тот же код ещё раз.'; el.regPin2.focus(); return; }
    if (!invite) { el.regError.textContent = 'Введите код офиса — его подскажет администратор.'; el.regInvite.focus(); return; }
    busy = true; setBtnBusy(el.regSubmit, true, 'Создаём профиль…');
    try {
      const res = await Backend.register({ firstName, lastName, login, pin, invite, position, photo: pendingPhoto || null });
      if (!res || !res.token || !res.state) throw new Error('Сервер вернул неожиданный ответ. Попробуйте ещё раз.');
      el.regPin.value = ''; el.regPin2.value = ''; el.regInvite.value = '';
      signedIn(res.token, res.state, 'Профиль создан. Добро пожаловать!');
    } catch (err) {
      el.regError.textContent = (err && err.message) || 'Не удалось создать профиль. Попробуйте ещё раз.';
    } finally { busy = false; setBtnBusy(el.regSubmit, false); }
  }

  /* ---------- reason dialog & actions ---------- */
  function profileLineHTML() {
    if (!state) return '';
    return avatarHTML(state.photo, state.first_name, state.last_name) + '<div><strong>' + esc(fullName({ first_name: state.first_name, last_name: state.last_name })) + '</strong><span>' + esc(state.position || 'Сотрудник') + '</span></div>';
  }
  function updateReasonPreview() {
    const reason = el.reasonInput.value.trim(), lv = liveValues();
    Array.from(el.reasonChips.querySelectorAll('[data-reason]')).forEach((b) => b.classList.toggle('is-active', b.dataset.reason === reason));
    if (reason) {
      el.reasonPreview.className = 'preview is-other';
      el.reasonPreview.innerHTML = '<div><strong>Прочее · ' + esc(reason) + '</strong>Причина появится на табло. Обеденный лимит не расходуется.</div>';
      el.reasonSubmit.textContent = 'Уйти по причине';
    } else if (lv.remaining <= 0) {
      el.reasonPreview.className = 'preview is-warn';
      el.reasonPreview.innerHTML = '<div><strong>Обычный обед · лимит исчерпан</strong>60 минут на сегодня уже израсходованы. Время пойдёт в перерасход.</div>';
      el.reasonSubmit.textContent = 'Уйти в перерасход';
    } else {
      el.reasonPreview.className = 'preview';
      el.reasonPreview.innerHTML = '<div><strong>Обычный обед</strong>Спишется из дневного лимита. Осталось ' + fmtClock(lv.remaining) + '.</div>';
      el.reasonSubmit.textContent = 'Уйти на обед';
    }
  }
  function openReasonDialog() {
    if (!state || state.active) return;
    el.reasonProfile.innerHTML = profileLineHTML();
    el.reasonInput.value = ''; el.reasonError.textContent = '';
    updateReasonPreview();
    if (!el.reasonDialog.open) el.reasonDialog.showModal();
    updateBodyModal();
    setTimeout(() => { try { el.reasonInput.focus({ preventScroll: true }); } catch (_) {} }, 60);
  }
  async function startBreak() {
    if (busy) return;
    const reason = el.reasonInput.value.trim();
    if (reason.length > 60) { el.reasonError.textContent = 'Причина — не длиннее 60 символов.'; return; }
    busy = true; el.reasonError.textContent = ''; setBtnBusy(el.reasonSubmit, true, 'Отмечаем…');
    try {
      const st = await Backend.startBreak(token, reason);
      closeDialog(el.reasonDialog);
      updateState(st);
      showToast(reason ? 'Отмечено «Прочее»: ' + reason : 'Обед начат. Хорошего отдыха!');
    } catch (err) {
      if (isSessionError(err)) { logoutLocal('Сессия истекла. Войдите снова.'); return; }
      el.reasonError.textContent = (err && err.message) || 'Не удалось отметить уход. Попробуйте ещё раз.';
    } finally { busy = false; setBtnBusy(el.reasonSubmit, false); updateBodyModal(); }
  }
  async function endBreak() {
    if (busy) return;
    busy = true;
    const btn = el.statusCard.querySelector('[data-p-act="end-break"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Возвращаем…'; }
    try {
      const st = await Backend.endBreak(token);
      updateState(st);
      showToast('Возврат отмечен. Хорошей работы!');
    } catch (err) {
      if (isSessionError(err)) { logoutLocal('Сессия истекла. Войдите снова.'); return; }
      showToast((err && err.message) || 'Не удалось отметить возврат.', 'warn');
      renderCabinet();
    } finally { busy = false; }
  }

  /* ---------- PIN dialog ---------- */
  function openPinDialog() {
    el.curPin.value = ''; el.newPin.value = ''; el.newPin2.value = ''; el.pinError.textContent = '';
    if (!el.pinDialog.open) el.pinDialog.showModal();
    updateBodyModal();
    setTimeout(() => { try { el.curPin.focus({ preventScroll: true }); } catch (_) {} }, 60);
  }
  async function onChangePinSubmit(e) {
    e.preventDefault();
    const cur = el.curPin.value.trim(), n1 = el.newPin.value.trim(), n2 = el.newPin2.value.trim();
    el.pinError.textContent = '';
    if (!/^\d{4}$/.test(cur)) { el.pinError.textContent = 'Введите текущий PIN — 4 цифры.'; el.curPin.focus(); return; }
    if (!/^\d{4}$/.test(n1)) { el.pinError.textContent = 'Новый PIN — ровно 4 цифры.'; el.newPin.focus(); return; }
    if (n1 !== n2) { el.pinError.textContent = 'Новый PIN не совпадает. Введите его ещё раз.'; el.newPin2.focus(); return; }
    if (n1 === cur) { el.pinError.textContent = 'Новый PIN должен отличаться от текущего.'; el.newPin.focus(); return; }
    if (busy) return;
    busy = true; setBtnBusy(el.pinSubmit, true, 'Сохраняем…');
    try {
      await Backend.changePin(token, cur, n1);
      closeDialog(el.pinDialog);
      el.curPin.value = ''; el.newPin.value = ''; el.newPin2.value = '';
      showToast('PIN изменён. Другие устройства вышли из аккаунта.');
    } catch (err) {
      if (isSessionError(err)) { logoutLocal('Сессия истекла. Войдите снова.'); return; }
      el.pinError.textContent = (err && err.message) || 'Не удалось сменить PIN. Попробуйте ещё раз.';
    } finally { busy = false; setBtnBusy(el.pinSubmit, false); }
  }

  /* ---------- polling & init ---------- */
  async function fetchMe(silent) {
    if (!token || busy) return;
    try {
      const st = await Backend.getMe(token);
      if (st && st.id) updateState(st);
    } catch (err) {
      if (isSessionError(err)) { logoutLocal('Сессия истекла. Войдите снова.'); return; }
      if (!silent) showToast('Нет связи с сервером. Показываю последние данные.', 'warn');
    }
  }

  function bindEvents() {
    el.tabLogin.addEventListener('click', () => switchTab('login'));
    el.tabRegister.addEventListener('click', () => switchTab('register'));
    el.loginForm.addEventListener('submit', onLoginSubmit);
    el.registerForm.addEventListener('submit', onRegisterSubmit);
    el.btnLogout.addEventListener('click', doLogout);
    el.btnOpenPin.addEventListener('click', openPinDialog);
    el.statusCard.addEventListener('click', (e) => {
      const b = e.target.closest('[data-p-act]'); if (!b || b.disabled) return;
      if (b.dataset.pAct === 'open-reason') openReasonDialog();
      else if (b.dataset.pAct === 'end-break') endBreak();
    });
    el.reasonForm.addEventListener('submit', (e) => { e.preventDefault(); startBreak(); });
    el.reasonInput.addEventListener('input', updateReasonPreview);
    el.reasonChips.addEventListener('click', (e) => {
      const b = e.target.closest('[data-reason]'); if (!b) return;
      const r = b.dataset.reason || '';
      el.reasonInput.value = el.reasonInput.value.trim() === r ? '' : r;
      updateReasonPreview(); el.reasonInput.focus();
    });
    el.reasonClose.addEventListener('click', () => closeDialog(el.reasonDialog));
    el.reasonCancel.addEventListener('click', () => closeDialog(el.reasonDialog));
    el.pinClose.addEventListener('click', () => closeDialog(el.pinDialog));
    el.pinCancel.addEventListener('click', () => closeDialog(el.pinDialog));
    el.pinForm.addEventListener('submit', onChangePinSubmit);
    [el.reasonDialog, el.pinDialog].forEach((d) => {
      d.addEventListener('click', (e) => { if (e.target === d) closeDialog(d); });
      d.addEventListener('close', () => { updateBodyModal(); if (d === el.reasonDialog) el.reasonError.textContent = ''; if (d === el.pinDialog) el.pinError.textContent = ''; });
    });
    el.regPhotoBtn.addEventListener('click', () => el.regPhotoInput.click());
    el.regPhotoInput.addEventListener('change', () => {
      const f = el.regPhotoInput.files && el.regPhotoInput.files[0]; if (!f) return;
      compressPhoto(f, 256).then((data) => {
        pendingPhoto = data;
        el.regPhotoPreview.innerHTML = '<img src="' + esc(data) + '" alt="Предпросмотр фото">';
        el.regPhotoBtn.textContent = 'Заменить фото';
        el.regError.textContent = '';
      }).catch((err) => { el.regError.textContent = (err && err.message) || 'Не удалось обработать фото.'; });
      el.regPhotoInput.value = '';
    });
    // Только цифры в PIN-полях, логин — в нижнем регистре.
    ['loginPin', 'regPin', 'regPin2', 'curPin', 'newPin', 'newPin2'].forEach((id) => {
      const input = document.getElementById(id);
      input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); });
    });
    [el.loginName, el.regLogin].forEach((input) => input.addEventListener('input', () => {
      const pos = input.selectionStart; input.value = input.value.toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 24);
      try { input.setSelectionRange(pos, pos); } catch (_) {}
    }));
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (el.reasonDialog.open) closeDialog(el.reasonDialog);
      if (el.pinDialog.open) closeDialog(el.pinDialog);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && token && state) fetchMe(true); });
    window.addEventListener('online', () => { if (token && state) fetchMe(true); });
  }

  function startPolling() {
    if (!pollTimer) pollTimer = setInterval(() => {
      if (!token || !state || document.hidden || busy) return;
      fetchMe(true);
    }, Math.max(2500, Number(cfg.pollMs) || 4000));
  }

  async function init() {
    bindEvents();
    el.linkBoard.href = new URL('../index.html?tv=1', location.href).href;
    if (hasCloud) setMode('ok', 'Онлайн'); else { setMode('demo', 'Демо-режим'); el.demoHint.classList.remove('hidden'); el.demoInvite.textContent = DEMO_INVITE; }
    startPolling();
    setInterval(updateLive, 500);
    token = getToken();
    if (!token) { switchView('auth'); switchTab('login'); return; }
    switchView('loading');
    try {
      const st = await Backend.getMe(token);
      if (!st || !st.id) throw new Error('Сессия недействительна. Войдите снова.');
      state = st; baseLocalMs = Date.now(); switchView('cabinet'); renderCabinet();
    } catch (err) {
      if (isSessionError(err)) { token = ''; setToken(''); switchView('auth'); switchTab('login'); return; }
      switchView('auth'); switchTab('login'); el.loginError.textContent = (err && err.message) || 'Нет связи с сервером. Попробуйте позже.';
    }
  }

  init();
})();
