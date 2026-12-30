/* Обед 60 Онлайн — общий слой: утилиты, облачный клиент Supabase и демо-режим. */
(() => {
  'use strict';

  const cfg = Object.assign({ supabaseUrl: '', supabaseAnonKey: '', pollMs: 4000 }, window.LUNCH_CONFIG || {});
  const url = String(cfg.supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(cfg.supabaseAnonKey || '').trim();
  const hasCloud = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && key.length > 30;
  const DEMO_DB_KEY = 'lunch60_online_demo_v1';
  const DEMO_INVITE = 'obed60';
  const DEMO_TOKEN = 'demo';

  /* ---------- утилиты ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ESC[c]);
  const pad = (n) => String(n).padStart(2, '0');
  const fullName = (e) => ((e.first_name || '') + ' ' + (e.last_name || '')).trim();
  const initials = (e) => ((e.first_name || '?').trim().charAt(0) + (e.last_name || '').trim().charAt(0)).toUpperCase();
  const LIMIT = 3600;
  const WARN_AT = 300;
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s);
  }
  function fmtShort(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec < 60) return sec + ' с';
    const m = Math.floor(sec / 60), s = sec % 60;
    if (m >= 60) { const h = Math.floor(m / 60); return h + ' ч ' + (m % 60 ? (m % 60) + ' мин' : '').trim(); }
    return s ? m + ' мин ' + s + ' с' : m + ' мин';
  }
  function fmtMins(sec) {
    sec = Math.max(0, Math.floor(sec));
    if (sec > 0 && sec < 60) return '< 1 мин';
    return Math.floor(sec / 60) + ' мин';
  }
  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100, b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }
  function token() {
    if (window.crypto && crypto.getRandomValues) {
      const a = new Uint8Array(32); crypto.getRandomValues(a);
      return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    }
    return uuid().replace(/-/g, '') + uuid().replace(/-/g, '');
  }
  function safePhoto(v) {
    return typeof v === 'string' && /^data:image\/(png|jpeg|jpg|webp);base64,/i.test(v) ? v : null;
  }

  /** Сжатие фото на телефоне до квадрата 256×256 JPEG. */
  function compressPhoto(file, size = 256) {
    if (!file) return Promise.reject(new Error('Файл не выбран.'));
    if (file.type && !file.type.startsWith('image/')) return Promise.reject(new Error('Выберите файл изображения.'));
    if (file.size > 15 * 1024 * 1024) return Promise.reject(new Error('Фото больше 15 МБ — выберите другое.'));
    const objUrl = URL.createObjectURL(file);
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas'); c.width = size; c.height = size;
          const ctx = c.getContext('2d');
          ctx.fillStyle = '#f3ede0'; ctx.fillRect(0, 0, size, size);
          const side = Math.min(img.naturalWidth || 1, img.naturalHeight || 1);
          ctx.drawImage(img, ((img.naturalWidth || 1) - side) / 2, ((img.naturalHeight || 1) - side) / 2, side, side, 0, 0, size, size);
          resolve(c.toDataURL('image/jpeg', 0.82));
        } catch (_) { reject(new Error('Не удалось обработать фото. Попробуйте JPG или PNG.')); }
        finally { URL.revokeObjectURL(objUrl); }
      };
      img.onerror = () => { URL.revokeObjectURL(objUrl); reject(new Error('Не удалось открыть изображение.')); };
      img.src = objUrl;
    });
  }

  /* ---------- облачный клиент Supabase (RPC) ---------- */
  async function rpc(name, args) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    let res;
    try {
      res = await fetch(url + '/rest/v1/rpc/' + name, {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', apikey: key, Authorization: 'Bearer ' + key },
        body: JSON.stringify(args || {})
      });
    } catch (e) {
      clearTimeout(timer);
      const err = new Error(e && e.name === 'AbortError' ? 'Сервер не ответил вовремя. Проверьте интернет.' : 'Нет связи с сервером. Проверьте интернет.');
      err.network = true; throw err;
    }
    clearTimeout(timer);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) {}
    if (!res.ok) {
      let msg = data && (data.message || data.error_description || data.msg || data.hint);
      msg = msg ? String(msg).replace(/^ERROR:\s*/i, '') : 'Ошибка сервера (' + res.status + '). Попробуйте ещё раз.';
      const err = new Error(msg); err.code = data && data.code; err.status = res.status; throw err;
    }
    return data;
  }

  const CloudBackend = {
    async register(p) {
      return rpc('register_employee', {
        p_first_name: p.firstName, p_last_name: p.lastName, p_login: p.login, p_pin: p.pin,
        p_invite: p.invite, p_position: p.position || '', p_photo: p.photo || null
      });
    },
    async login(p) { return rpc('login_employee', { p_login: p.login, p_pin: p.pin }); },
    async getMe(t) { return rpc('get_me', { p_token: t }); },
    async changePin(t, currentPin, newPin) { return rpc('change_my_pin', { p_token: t, p_current_pin: currentPin, p_new_pin: newPin }); },
    async startBreak(t, reason) { return rpc('start_my_break', { p_token: t, p_reason: reason || '' }); },
    async endBreak(t) { return rpc('end_my_break', { p_token: t }); },
    async logout(t) { try { await rpc('logout_employee', { p_token: t }); } catch (_) {} return { ok: true }; },
    async board(invite) { return rpc('board_snapshot', { p_invite: invite || '' }); },
    async photo(id, invite) { return rpc('get_employee_photo', { p_employee_id: id, p_invite: invite || '' }); }
  };

  /* ---------- демо-режим: то же API, но данные только в localStorage этого браузера ---------- */
  let demoMem = null;
  function demoLoad() {
    try {
      const raw = localStorage.getItem(DEMO_DB_KEY);
      if (raw) { const p = JSON.parse(raw); if (p && Array.isArray(p.employees)) { demoMem = p; return p; } }
    } catch (_) {}
    if (!demoMem) demoMem = { employees: [], sessions: [], tokens: {}, attempts: {} };
    return demoMem;
  }
  function demoSave(db) {
    demoMem = db;
    try { localStorage.setItem(DEMO_DB_KEY, JSON.stringify(db)); } catch (_) {}
  }
  function demoHash(str) {
    let h1 = 0xdeadbeef ^ str.length, h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) { const ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  function pinHash(pin, salt) { let v = salt + '|' + pin; for (let i = 0; i < 400; i++) v = demoHash(v + '|' + i); return v; }
  function demoDayKey(d = new Date()) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function demoDayStart() { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function demoSessionSeconds(s, ds, now) {
    const end = s.endedAt == null ? now : s.endedAt;
    if (end <= ds) return 0;
    return Math.max(0, Math.floor((end - Math.max(s.startedAt, ds)) / 1000));
  }
  function demoState(db, emp) {
    const now = Date.now(), ds = demoDayStart();
    const active = db.sessions.find((s) => s.employeeId === emp.id && s.endedAt == null) || null;
    let usedLunch = 0, usedOther = 0;
    for (const s of db.sessions) {
      if (s.employeeId !== emp.id || s.category === 'other' && false) continue;
      if (s.category === 'lunch') usedLunch += demoSessionSeconds(s, ds, now);
      else usedOther += demoSessionSeconds(s, ds, now);
    }
    return {
      id: emp.id, login: emp.login, first_name: emp.firstName, last_name: emp.lastName, position: emp.position || '',
      photo_hash: emp.photo ? demoHash(emp.photo).slice(0, 12) : '', photo: emp.photo || null,
      active: active ? { id: active.id, category: active.category, reason: active.reason || '', started_at_ms: active.startedAt } : null,
      used_lunch_seconds: usedLunch, used_other_seconds: usedOther,
      server_now_ms: now, day: demoDayKey(), timezone: 'local'
    };
  }
  function demoAuth(db, t) {
    const id = db.tokens[t || ''];
    const emp = id && db.employees.find((e) => e.id === id);
    if (!emp) { const e = new Error('Сессия истекла. Войдите снова.'); e.code = '28000'; throw e; }
    return emp;
  }
  function demoLocked(db, key) {
    const a = db.attempts[key];
    if (a && a.lockedUntil && a.lockedUntil > Date.now()) throw new Error('Слишком много попыток. Повторите через минуту.');
  }
  function demoFail(db, key, limit, lockMs) {
    const a = db.attempts[key] || { fails: 0, lockedUntil: 0 };
    a.fails = (a.fails || 0) + 1;
    if (a.fails >= limit) { a.fails = 0; a.lockedUntil = Date.now() + lockMs; }
    db.attempts[key] = a; demoSave(db);
  }
  function demoIssue(db, empId) {
    const t = token(); db.tokens[t] = empId; demoSave(db); return t;
  }
  const nameRx = /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё '-]{1,39}$/;
  const loginRx = /^[a-z0-9_.-]{3,24}$/;
  const posRx = /^[A-Za-zА-Яа-яЁё0-9 .,()/-]{1,60}$/;
  const reasonRx = /^[A-Za-zА-Яа-яЁё0-9 .,()/-]{1,60}$/;
  const DemoBackend = {
    async register(p) {
      const db = demoLoad();
      const first = String(p.firstName || '').trim(), last = String(p.lastName || '').trim();
      const login = String(p.login || '').trim().toLowerCase(), pos = String(p.position || '').trim();
      const pin = String(p.pin || '');
      if (first.length < 2 || !nameRx.test(first)) throw new Error('Имя — только буквы, пробел или дефис, от 2 до 40 символов.');
      if (last.length < 2 || !nameRx.test(last)) throw new Error('Фамилия — только буквы, пробел или дефис, от 2 до 40 символов.');
      if (!loginRx.test(login)) throw new Error('Логин — от 3 до 24 символов: латинские буквы, цифры, точка, дефис или подчёркивание.');
      if (!/^\d{4}$/.test(pin)) throw new Error('PIN — ровно 4 цифры.');
      if (pos.length > 60 || (pos && !posRx.test(pos))) throw new Error('Должность — до 60 символов: буквы, цифры, пробел и знаки . , ( ) / -.');
      if (String(p.invite || '').trim() !== DEMO_INVITE) throw new Error('Неверный код офиса. Уточните его у администратора.');
      if (db.employees.some((e) => e.login === login)) throw new Error('Этот логин уже используется. Придумайте другой.');
      const photo = safePhoto(p.photo) ? p.photo : null;
      const salt = token().slice(0, 16);
      const emp = { id: uuid(), login, firstName: first, lastName: last, position: pos, photo, pinSalt: salt, pinHash: pinHash(pin, salt), createdAt: Date.now() };
      db.employees.push(emp); demoSave(db);
      const t = demoIssue(db, emp.id);
      return { token: t, state: demoState(db, emp) };
    },
    async login(p) {
      const db = demoLoad();
      const login = String(p.login || '').trim().toLowerCase(), pin = String(p.pin || '');
      const key = 'login:' + login;
      if (!login || !/^\d{4}$/.test(pin)) throw new Error('Неверный логин или PIN.');
      demoLocked(db, key);
      const emp = db.employees.find((e) => e.login === login);
      if (!emp || emp.pinHash !== pinHash(pin, emp.pinSalt)) {
        demoFail(db, key, 5, 60000);
        throw new Error('Неверный логин или PIN.');
      }
      delete db.attempts[key]; demoSave(db);
      const t = demoIssue(db, emp.id);
      return { token: t, state: demoState(db, emp) };
    },
    async getMe(t) { const db = demoLoad(); return demoState(db, demoAuth(db, t)); },
    async changePin(t, currentPin, newPin) {
      const db = demoLoad(); const emp = demoAuth(db, t);
      if (!/^\d{4}$/.test(String(newPin || ''))) throw new Error('Новый PIN — ровно 4 цифры.');
      if (newPin === currentPin) throw new Error('Новый PIN должен отличаться от текущего.');
      const key = 'pin:' + emp.id; demoLocked(db, key);
      if (emp.pinHash !== pinHash(String(currentPin || ''), emp.pinSalt)) {
        demoFail(db, key, 5, 60000); throw new Error('Текущий PIN неверный.');
      }
      delete db.attempts[key];
      emp.pinSalt = token().slice(0, 16); emp.pinHash = pinHash(newPin, emp.pinSalt);
      for (const k of Object.keys(db.tokens)) if (db.tokens[k] === emp.id && k !== t) delete db.tokens[k];
      demoSave(db); return { ok: true };
    },
    async startBreak(t, reason) {
      const db = demoLoad(); const emp = demoAuth(db, t);
      const r = String(reason || '').trim();
      if (r.length > 60 || (r && !reasonRx.test(r))) throw new Error('Причина — до 60 символов: буквы, цифры, пробел и знаки . , ( ) / -.');
      if (db.sessions.some((s) => s.employeeId === emp.id && s.endedAt == null)) throw new Error('У вас уже открыт перерыв.');
      db.sessions.push({ id: uuid(), employeeId: emp.id, category: r ? 'other' : 'lunch', reason: r, startedAt: Date.now(), endedAt: null });
      demoSave(db); return demoState(db, emp);
    },
    async endBreak(t) {
      const db = demoLoad(); const emp = demoAuth(db, t);
      const s = db.sessions.find((x) => x.employeeId === emp.id && x.endedAt == null);
      if (!s) throw new Error('Активный перерыв не найден.');
      s.endedAt = Date.now(); demoSave(db); return demoState(db, emp);
    },
    async logout(t) { const db = demoLoad(); if (t && db.tokens[t]) { delete db.tokens[t]; demoSave(db); } return { ok: true }; },
    async board(invite) {
      if (String(invite || '').trim() !== DEMO_INVITE) { const e = new Error('Неверный код офиса. Уточните его у администратора.'); e.code = 'P0001'; throw e; }
      const db = demoLoad(), now = Date.now(), ds = demoDayStart();
      const emps = db.employees.slice().sort((a, b) => (a.lastName + ' ' + a.firstName).localeCompare(b.lastName + ' ' + b.firstName, 'ru')).map((emp) => {
        const st = demoState(db, emp);
        delete st.photo; delete st.login;
        return st;
      });
      return { server_now_ms: now, day: demoDayKey(new Date(now)), timezone: 'local', employees: emps };
    },
    async photo(id, invite) {
      if (String(invite || '').trim() !== DEMO_INVITE) { const e = new Error('Неверный код офиса. Уточните его у администратора.'); e.code = 'P0001'; throw e; }
      const db = demoLoad(); const emp = db.employees.find((e) => e.id === id);
      return emp ? emp.photo || null : null;
    }
  };

  const Backend = hasCloud ? CloudBackend : DemoBackend;

  window.Lunch = {
    cfg, hasCloud, Backend, DEMO_INVITE,
    $, $$, esc, pad, fullName, initials, fmtClock, fmtShort, fmtMins, plural, compressPhoto, safePhoto,
    LIMIT, WARN_AT,
    demo: { load: demoLoad, save: demoSave, state: demoState, dayKey: demoDayKey, dayStart: demoDayStart, sessionSeconds: demoSessionSeconds, hash: demoHash }
  };
})();
