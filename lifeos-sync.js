/**
 * 라이프 OS 가족 동기화 라이브러리
 * Firebase Firestore 기반 실시간 동기화
 */
(function() {
  'use strict';

  const CONFIG_KEY = 'lifeos-firebase-config';
  const FAMILY_ID_KEY = 'lifeos-family-id';
  const SYNC_LOG_KEY = 'lifeos-sync-log';

  let app = null, db = null, auth = null;
  let familyId = null;
  let initialized = false;
  let initPromise = null;
  const listeners = {};

  function getConfig() {
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch(e) { return null; }
  }

  function saveConfig(config) {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }

  function clearConfig() {
    localStorage.removeItem(CONFIG_KEY);
    localStorage.removeItem(FAMILY_ID_KEY);
    initialized = false;
    initPromise = null;
  }

  function getFamilyId() {
    return localStorage.getItem(FAMILY_ID_KEY);
  }

  function saveFamilyId(id) {
    localStorage.setItem(FAMILY_ID_KEY, id);
  }

  function isConfigured() {
    return !!(getConfig() && getFamilyId());
  }

  async function init() {
    if (initPromise) return initPromise;

    initPromise = (async () => {
      const config = getConfig();
      const fid = getFamilyId();

      if (!config || !fid) {
        return { success: false, reason: 'not-configured' };
      }

      if (typeof firebase === 'undefined') {
        console.error('[LifeOSSync] Firebase SDK 로드 안 됨');
        return { success: false, reason: 'sdk-missing' };
      }

      try {
        if (firebase.apps && firebase.apps.length > 0) {
          app = firebase.app();
        } else {
          app = firebase.initializeApp(config);
        }
        db = firebase.firestore();
        auth = firebase.auth();
        await auth.signInAnonymously();
        familyId = fid;
        initialized = true;
        console.log('[LifeOSSync] 초기화 완료. 가족 ID:', fid);
        return { success: true };
      } catch(e) {
        console.error('[LifeOSSync] 초기화 실패:', e);
        initPromise = null;
        return { success: false, reason: 'init-error', error: e.message };
      }
    })();

    return initPromise;
  }

  async function load(moduleKey) {
    if (!initialized) {
      const r = await init();
      if (!r.success) return null;
    }

    try {
      const doc = await db
        .collection('families').doc(familyId)
        .collection('modules').doc(moduleKey)
        .get();

      if (!doc.exists) return null;
      const d = doc.data();
      return {
        data: d.payload,
        updatedAt: d.updatedAt ? d.updatedAt.toMillis() : 0,
        updatedBy: d.updatedBy || '',
      };
    } catch(e) {
      console.error('[LifeOSSync] load 실패:', moduleKey, e);
      return null;
    }
  }

  async function save(moduleKey, data, deviceLabel) {
    if (!initialized) {
      const r = await init();
      if (!r.success) return false;
    }

    try {
      await db
        .collection('families').doc(familyId)
        .collection('modules').doc(moduleKey)
        .set({
          payload: data,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedBy: deviceLabel || getDeviceLabel(),
        });
      logSync(moduleKey, 'save');
      return true;
    } catch(e) {
      console.error('[LifeOSSync] save 실패:', moduleKey, e);
      return false;
    }
  }

  // 모듈 문서(1MB 한도)와 별도로 큰 항목(예: 일기 사진)을 개별 문서로 저장/읽기
  // families/{familyId}/{collectionName}/{docId}
  async function saveDoc(collectionName, docId, data) {
    if (!initialized) {
      const r = await init();
      if (!r.success) return false;
    }
    try {
      await db.collection('families').doc(familyId).collection(collectionName).doc(docId)
        .set({ ...data, updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: getDeviceLabel() });
      return true;
    } catch(e) {
      console.error('[LifeOSSync] saveDoc 실패:', collectionName, docId, e);
      return false;
    }
  }

  async function loadDoc(collectionName, docId) {
    if (!initialized) {
      const r = await init();
      if (!r.success) return null;
    }
    try {
      const doc = await db.collection('families').doc(familyId).collection(collectionName).doc(docId).get();
      return doc.exists ? doc.data() : null;
    } catch(e) {
      console.error('[LifeOSSync] loadDoc 실패:', collectionName, docId, e);
      return null;
    }
  }

  function onChange(moduleKey, callback) {
    if (!initialized) {
      console.warn('[LifeOSSync] 초기화 안 됨. onChange 무시');
      return () => {};
    }
    if (listeners[moduleKey]) listeners[moduleKey]();

    const unsubscribe = db
      .collection('families').doc(familyId)
      .collection('modules').doc(moduleKey)
      .onSnapshot((doc) => {
        if (!doc.exists) return;
        const d = doc.data();
        callback(d.payload, {
          updatedAt: d.updatedAt ? d.updatedAt.toMillis() : 0,
          updatedBy: d.updatedBy || '',
        });
      }, (err) => {
        console.error('[LifeOSSync] onChange 에러:', moduleKey, err);
      });

    listeners[moduleKey] = unsubscribe;
    return unsubscribe;
  }

  function getDeviceLabel() {
    let label = localStorage.getItem('lifeos-device-label');
    if (!label) {
      const ua = navigator.userAgent;
      let prefix = '기기';
      if (/iPhone/.test(ua)) prefix = '아이폰';
      else if (/iPad/.test(ua)) prefix = '아이패드';
      else if (/Android/.test(ua)) prefix = '안드로이드';
      else if (/Mac/.test(ua)) prefix = '맥';
      else if (/Windows/.test(ua)) prefix = 'PC';
      label = `${prefix}-${Math.random().toString(36).substr(2, 4)}`;
      localStorage.setItem('lifeos-device-label', label);
    }
    return label;
  }

  function setDeviceLabel(label) {
    localStorage.setItem('lifeos-device-label', label);
  }

  function logSync(moduleKey, action) {
    try {
      const log = JSON.parse(localStorage.getItem(SYNC_LOG_KEY) || '[]');
      log.unshift({ moduleKey, action, at: Date.now() });
      if (log.length > 50) log.length = 50;
      localStorage.setItem(SYNC_LOG_KEY, JSON.stringify(log));
    } catch(e) {}
  }

  function getSyncLog() {
    try { return JSON.parse(localStorage.getItem(SYNC_LOG_KEY) || '[]'); }
    catch(e) { return []; }
  }

  // ============================================================
  // 🛡️ 합치기 동기화 엔진 (v3)
  //  · 저장할 때 "전체"가 아니라 "이번에 바뀐 것(ops)"만 클라우드 최신본에 얹는다 → 서로 덮어쓸 수 없음
  //  · 바뀐 것은 폰에 먼저 적어두고(pending) 업로드에 성공해야 지운다 → 바로 닫거나 오프라인이어도 다음에 올라감
  //  · 삭제는 '삭제됨' 표시(tombstone)를 남긴다. 표시 없이 사라진 기록은 되살린다
  //  · 양이 많은 목록은 기록 id로 여러 문서에 나눠 저장 (Firestore 문서 1MB 한도 대비)
  //  · 옛 문서(modules/kids 등)는 지우거나 고치지 않고 읽기만 한다
  // ============================================================
  const MODULES = {
    'gagebu':            { key: 'gagebu-full-v1', label: '가계부', shards: 8, coll: ['transactions'], newestFirst: true },
    'kids':              { key: 'lifeos-kids-v1', label: '자녀', shards: 16, keepAll: true, coll: ['feedings', 'pumpings', 'sleeps', 'temperatures', 'medications', 'baths', 'diapers', 'entries'] },
    'health':            { key: 'lifeos-health-v1', label: '건강', shards: 8, coll: ['meals', 'exercises'] },
    'travel':            { key: 'lifeos-travel-v1', label: '여행' },
    'home':              { key: 'lifeos-home-v1', label: '가전' },
    'maintenance':       { key: 'lifeos-maintenance-v1', label: '집안 관리' },
    'calendar':          { key: 'lifeos-calendar-v1', label: '일정' },
    'api-keys':          { key: 'lifeos-api-keys', label: 'API 키', keepAll: true, hidden: true, topDelete: true },
    'library':           { key: 'lifeos-library-v1', label: '서재', shards: 4, coll: ['books'] },
    'library-members':   { key: 'lifeos-library-members-v1', label: '서재 가족', rootArray: true },
    'library-challenge': { key: 'lifeos-library-challenge-v1', label: '서재 목표' },
    'library-quotes':    { key: 'lifeos-library-quotes-v1', label: '서재 문장', rootArray: true },
  };
  const DAY = 86400000;
  const BACKUP_SLOTS = 14;
  const DOC_LIMIT = 1000000;

  // ---------- 순수 함수: 비교 / 적용 / 합치기 ----------
  const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
  const clone = (x) => x === undefined ? undefined : JSON.parse(JSON.stringify(x));
  function canon(x) {
    if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
    if (isObj(x)) return '{' + Object.keys(x).filter(k => x[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canon(x[k])).join(',') + '}';
    return JSON.stringify(x === undefined ? null : x);
  }
  function eq(a, b) {
    if (a === b) return true;
    if (a == null && b == null) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!eq(a[i], b[i])) return false; return true; }
    let n = 0; for (const k in a) { if (a[k] === undefined) continue; n++; if (b[k] === undefined || !eq(a[k], b[k])) return false; }
    let m = 0; for (const k in b) if (b[k] !== undefined) m++;
    return n === m;
  }
  // 배열 요소를 구분하는 방법: id > date > 값 > 내용
  function keyIn(mode, el) {
    if (mode === 'id') return isObj(el) && (typeof el.id === 'string' || typeof el.id === 'number') ? String(el.id) : null;
    if (mode === 'date') return isObj(el) && typeof el.date === 'string' ? el.date : null;
    if (mode === 'v') return el !== null && typeof el !== 'object' ? JSON.stringify(el) : null;
    return el !== null && typeof el === 'object' ? canon(el) : null;
  }
  function arrayMode() {
    const arrs = Array.prototype.filter.call(arguments, a => Array.isArray(a) && a.length);
    if (!arrs.length) return null;
    for (const mode of ['id', 'date', 'v', 'j']) {
      const ok = arrs.every(a => {
        const s = new Set();
        return a.every(el => { const k = keyIn(mode, el); if (k === null || s.has(k)) return false; s.add(k); return true; });
      });
      if (ok) return mode;
    }
    return null;
  }
  const pk = (p) => JSON.stringify(p);

  function diff(b, a, path, out) {
    if (isObj(b) && isObj(a)) {
      new Set(Object.keys(b).concat(Object.keys(a))).forEach(k => {
        const p = path.concat(k);
        if (a[k] === undefined) { if (b[k] !== undefined) out.push({ k: 'del', p }); }
        else if (b[k] === undefined) addNew(a[k], p, out);
        else if (b[k] !== a[k]) diff(b[k], a[k], p, out);
      });
      return out;
    }
    if (Array.isArray(b) && Array.isArray(a)) {
      const mode = arrayMode(b, a);
      if (!mode) { if (!eq(b, a)) out.push({ k: 'set', p: path, v: clone(a) }); return out; }
      const bm = new Map(b.map(el => [keyIn(mode, el), el])), am = new Map(a.map(el => [keyIn(mode, el), el]));
      bm.forEach((el, key) => { if (!am.has(key)) out.push({ k: 'del', p: path.concat([[mode, key]]) }); });
      am.forEach((el, key) => { if (bm.has(key) && !eq(bm.get(key), el)) diff(bm.get(key), el, path.concat([[mode, key]]), out); });
      const firstOld = a.findIndex(el => bm.has(keyIn(mode, el)));
      const front = [], end = [];
      a.forEach((el, i) => {
        const key = keyIn(mode, el); if (bm.has(key)) return;
        const atFront = firstOld > 0 && i < firstOld;
        (atFront ? front : end).push({ k: 'add', p: path.concat([[mode, key]]), v: clone(el), at: atFront ? 'f' : 'e' });
      });
      front.reverse().concat(end).forEach(op => out.push(op));
      if (mode === 'id' || mode === 'v') {
        const bo = b.map(el => keyIn(mode, el)).filter(k => am.has(k)), ao = a.map(el => keyIn(mode, el)).filter(k => bm.has(k));
        if (a.length <= 500 && bo.join('\u0001') !== ao.join('\u0001')) out.push({ k: 'ord', p: path, v: a.map(el => keyIn(mode, el)), mode });
      }
      return out;
    }
    if (!eq(b, a)) out.push({ k: 'set', p: path, v: clone(a) });
    return out;
  }
  // 새로 생긴 키: 빈 목록/객체는 "없을 때만 만들기"(init) — 새 기능의 빈 기본값이 상대 기록을 지우지 않게
  function addNew(v, path, out) {
    if (Array.isArray(v)) {
      if (v.length && !arrayMode(v)) { out.push({ k: 'set', p: path, v: clone(v) }); return; }
      out.push({ k: 'init', p: path, v: [] });
      if (v.length) diff([], v, path, out);
    } else if (isObj(v)) {
      out.push({ k: 'init', p: path, v: {} });
      Object.keys(v).forEach(k => { if (v[k] !== undefined) addNew(v[k], path.concat(k), out); });
    } else out.push({ k: 'set', p: path, v });
  }

  const isElem = (seg) => Array.isArray(seg);
  const findIdx = (arr, seg) => arr.findIndex(el => keyIn(seg[0], el) === seg[1]);
  // 자동으로 만들어지는 반복 거래는 한 번 지우면 다시 만들지 않는다
  const isAutoOnce = (seg) => isElem(seg) && seg[0] === 'id' && seg[1].indexOf('rec_') === 0;

  // doc = { d:데이터, t:{경로:삭제시각}, m:{경로:수정시각} }
  function applyOp(doc, op) {
    const p = op.p, key = pk(p), last = p[p.length - 1];
    if (op.k !== 'del') {
      for (let i = 1; i <= p.length; i++) {
        const ts = doc.t[pk(p.slice(0, i))];
        if (ts && (ts >= op.t || isAutoOnce(p[i - 1]))) return false;
      }
    }
    if (op.k === 'ord') {
      let arr = doc.d;
      for (const seg of p) { if (arr == null) return false; arr = isElem(seg) ? (Array.isArray(arr) ? arr[findIdx(arr, seg)] : null) : arr[seg]; }
      if (!Array.isArray(arr)) return false;
      const pos = new Map(op.v.map((k, i) => [k, i]));
      const sorted = arr.map((el, i) => { const k = keyIn(op.mode, el); return { el, o: pos.has(k) ? pos.get(k) : 1e9 + i }; }).sort((x, y) => x.o - y.o).map(x => x.el);
      if (sorted.every((el, i) => el === arr[i])) return false;
      arr.splice(0, arr.length, ...sorted);
      return true;
    }
    let cur = doc.d;
    for (let i = 0; i < p.length - 1; i++) {
      const seg = p[i]; let next;
      if (isElem(seg)) {
        if (!Array.isArray(cur)) return false;
        next = cur[findIdx(cur, seg)]; if (next === undefined) return false;
      } else {
        if (!isObj(cur)) return false;
        next = cur[seg];
        if (next == null) {
          if (op.k === 'del') { doc.t[key] = op.t; return true; }
          next = cur[seg] = isElem(p[i + 1]) ? [] : {};
        }
      }
      cur = next;
    }
    if (isElem(last)) {
      if (!Array.isArray(cur)) return false;
      const idx = findIdx(cur, last);
      if (op.k === 'del') {
        if (idx >= 0) cur.splice(idx, 1);
        if (last[0] === 'id' || last[0] === 'date' || p.length <= 2) doc.t[key] = op.t;
        return true;
      }
      if (idx >= 0) return false;                       // 이미 있으면 새로 추가한 걸로 덮어쓰지 않음
      if (op.at === 'f') cur.unshift(clone(op.v)); else cur.push(clone(op.v));
      delete doc.t[key];
      return true;
    }
    if (!isObj(cur)) return false;
    if (op.k === 'init') { if (cur[last] != null) return false; cur[last] = clone(op.v); return true; }
    if (doc.m[key] && doc.m[key] > op.t) return false;  // 상대가 더 나중에 고친 값이면 그대로 둠
    if (op.k === 'del') { delete cur[last]; delete doc.m[key]; doc.t[key] = op.t; return true; }
    if (cur[last] !== undefined && eq(cur[last], op.v)) return false;
    cur[last] = clone(op.v); doc.m[key] = op.t; delete doc.t[key];
    return true;
  }

  // auth(기준)에 extra에만 있는 것을 얹는다. decide(path, value) → 'add' | 'hold' | 'skip'
  function union(auth, extra, decide, onDiff, path) {
    path = path || [];
    if (isObj(auth) && isObj(extra)) {
      Object.keys(extra).forEach(k => {
        const v = extra[k]; if (v == null) return;
        const p = path.concat(k);
        if (auth[k] != null) { union(auth[k], v, decide, onDiff, p); return; }
        if (typeof v === 'object' && !Object.keys(v).length) auth[k] = clone(v);
        else if (decide(p, v) === 'add') auth[k] = clone(v);
      });
      return auth;
    }
    if (Array.isArray(auth) && Array.isArray(extra)) {
      const mode = arrayMode(auth, extra); if (!mode) return auth;
      const idx = new Map(auth.map(el => [keyIn(mode, el), el]));
      extra.forEach(el => {
        const key = keyIn(mode, el), p = path.concat([[mode, key]]);
        if (idx.has(key)) {
          const mine = idx.get(key);
          if (mode === 'id' && onDiff && !eq(mine, el)) { union(mine, el, decide, null, p); if (!eq(mine, el)) onDiff(p, el); }
          else union(mine, el, decide, onDiff, p);
        } else if (decide(p, el) === 'add') auth.push(clone(el));
      });
    }
    return auth;
  }

  // 기록 id 안에 들어있는 만든 시각 (없으면 기록 날짜)
  function createdAt(el) {
    const id = isObj(el) ? String(el.id || '') : '';
    const m = /^x(\d{13})/.exec(id); let ts = NaN;
    if (m) ts = +m[1];
    else if (/^[0-9a-z]{9,16}$/.test(id)) ts = parseInt(id.slice(0, 8), 36);
    if (ts > 1.5e12 && ts < Date.now() + 2 * DAY) return ts;
    const d = isObj(el) && (el.datetime || el.startTime || el.date || el.createdAt || el.startDate);
    const t = d ? new Date(d).getTime() : NaN;
    return isNaN(t) ? 0 : t;
  }
  function shardOf(id, n) { let h = 0x811c9dc5; for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0; return h % n; }

  // ---------- 모듈별 저장 구조 ----------
  const cfgOf = (mod) => MODULES[mod];
  const toObj = (cfg, data) => cfg.rootArray ? { _: Array.isArray(data) ? data : [] } : (isObj(data) ? data : {});
  const fromObj = (cfg, obj) => cfg.rootArray ? (obj._ || []) : obj;
  const emptyDoc = () => ({ d: {}, t: {}, m: {}, rev: 0 });
  const docNames = (mod) => { const n = cfgOf(mod).shards || 0, r = ['main']; for (let i = 0; i < n; i++) r.push('s' + i); return r; };
  const docId = (mod, name) => `v3.${mod}.${name}`;
  function docNameFor(mod, p) {
    const cfg = cfgOf(mod);
    if (cfg.shards && cfg.coll.indexOf(p[0]) >= 0 && isElem(p[1]) && p[1][0] === 'id') return 's' + shardOf(p[1][1], cfg.shards);
    return 'main';
  }
  function split(mod, obj) {
    const cfg = cfgOf(mod), docs = {}; docNames(mod).forEach(n => { docs[n] = emptyDoc(); });
    const main = clone(obj);
    if (cfg.shards) cfg.coll.forEach(c => {
      if (!Array.isArray(main[c])) return;
      const rest = [];
      main[c].forEach(el => {
        const id = keyIn('id', el); if (id === null) { rest.push(el); return; }
        const d = docs['s' + shardOf(id, cfg.shards)].d; (d[c] = d[c] || []).push(el);
      });
      main[c] = rest;
    });
    docs.main.d = main;
    return docs;
  }
  function assemble(mod, docs) {
    const cfg = cfgOf(mod), all = { d: clone(docs.main ? docs.main.d : {}), t: {}, m: {} };
    Object.keys(docs).forEach(n => { Object.assign(all.t, docs[n].t); Object.assign(all.m, docs[n].m); });
    if (cfg.shards) cfg.coll.forEach(c => {
      let list = Array.isArray(all.d[c]) ? all.d[c] : [], found = Array.isArray(all.d[c]);
      Object.keys(docs).forEach(n => { if (n !== 'main' && Array.isArray(docs[n].d[c])) { found = true; list = list.concat(clone(docs[n].d[c])); } });
      if (found) all.d[c] = list;
    });
    return all;
  }
  // 나눠 저장한 목록은 순서가 섞이므로, 폰에 있던 순서를 유지하고 새 기록만 앞/뒤에 붙인다
  function keepOrder(mod, obj, prev) {
    const cfg = cfgOf(mod); if (!cfg.shards) return obj;
    cfg.coll.forEach(c => {
      const arr = obj[c]; if (!Array.isArray(arr)) return;
      const pos = new Map((prev && Array.isArray(prev[c]) ? prev[c] : []).map((el, i) => [String(el && el.id), i]));
      const dt = (el) => String((el && (el.datetime || el.startTime || el.date)) || '');
      const known = arr.filter(el => pos.has(String(el && el.id))).sort((a, b) => pos.get(String(a.id)) - pos.get(String(b.id)));
      const fresh = arr.filter(el => !pos.has(String(el && el.id))).sort((a, b) => dt(a).localeCompare(dt(b)) || createdAt(a) - createdAt(b));
      obj[c] = cfg.newestFirst ? fresh.reverse().concat(known) : known.concat(fresh);
    });
    return obj;
  }

  // ---------- 폰 저장소 ----------
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsJson = (k, dflt) => { try { const r = localStorage.getItem(k); return r ? JSON.parse(r) : dflt; } catch (_) { return dflt; } };
  const PENDING = (mod) => 'lifeos-pending-' + mod;
  const READY = (mod) => 'lifeos-v3-' + mod;             // 첫 합치기 완료 표시 { fid, at, held:[...] }
  const getPending = (mod) => { const p = lsJson(PENDING(mod), []); return Array.isArray(p) ? p : []; };
  function setPending(mod, ops) { if (ops.length) localStorage.setItem(PENDING(mod), JSON.stringify(ops)); else localStorage.removeItem(PENDING(mod)); }
  const isReady = (mod) => { const r = lsJson(READY(mod), null); return !!(r && r.fid === getFamilyId()); };
  const readLocal = (mod) => { const raw = lsGet(cfgOf(mod).key); if (!raw) return null; try { return toObj(cfgOf(mod), JSON.parse(raw)); } catch (_) { return null; } };

  const att = {};      // 이 화면에서 쓰는 모듈 상태
  const status = {};   // mod → { ok, at, err }
  let opSeq = 0;
  function emitStatus() { try { window.dispatchEvent(new Event('lifeos-sync-status')); } catch (_) {} }
  function setStatus(mod, ok, err) {
    status[mod] = { ok, at: Date.now(), err: err || null };
    try { localStorage.setItem('lifeos-laststatus-' + mod, JSON.stringify(status[mod])); } catch (_) {}
    emitStatus();
  }
  const bytesOf = (s) => { try { return new Blob([s]).size; } catch (_) { return s.length * 3; } };
  const modRef = (id) => db.collection('families').doc(familyId).collection('modules').doc(id);
  function decode(snap) {
    if (!snap.exists) return null;
    const x = snap.data(); const j = JSON.parse(x.json);
    return { d: j.d || {}, t: j.t || {}, m: j.m || {}, rev: x.rev || 0, legacyAt: x.legacyAt || 0, since: x.since || 0, bday: x.bday || '' };
  }
  function encode(doc) {
    const cut = Date.now() - 30 * DAY; Object.keys(doc.m).forEach(k => { if (doc.m[k] < cut) delete doc.m[k]; });
    const json = JSON.stringify({ d: doc.d, t: doc.t, m: doc.m });
    if (bytesOf(json) > DOC_LIMIT) { const e = new Error('한 칸이 1MB를 넘음'); e.code = 'too-big'; throw e; }
    return {
      v: 3, json, rev: (doc.rev || 0) + 1, legacyAt: doc.legacyAt || 0, since: doc.since || 0, bday: doc.bday || '',
      updatedAt: firebase.firestore.FieldValue.serverTimestamp(), updatedBy: getDeviceLabel(),
    };
  }
  async function readDocs(tx, mod, names) {
    const docs = {};
    const snaps = await Promise.all(names.map(n => tx.get(modRef(docId(mod, n)))));
    names.forEach((n, i) => { docs[n] = decode(snaps[i]); });
    return docs;
  }
  async function readLegacy(tx, mod) {
    const s = await tx.get(modRef(mod)); if (!s.exists) return { data: null, at: 0 };
    const x = s.data();
    return { data: x.payload == null ? null : clone(x.payload), at: x.updatedAt && x.updatedAt.toMillis ? x.updatedAt.toMillis() : 0 };
  }
  function cacheDocs(mod, docs) {
    const a = att[mod]; if (!a || !docs) return;
    Object.keys(docs).forEach(n => { const d = docs[n]; if (d && (!a.docs[n] || d.rev >= a.docs[n].rev)) a.docs[n] = d; });
  }
  function writeBack(tx, mod, docs, obj, forceMain) {
    const parts = split(mod, obj);
    Object.keys(docs).forEach(n => {
      const old = docs[n];
      if (!(forceMain && n === 'main') && eq(parts[n].d, old.d)) return;
      old.d = parts[n].d; tx.set(modRef(docId(mod, n)), encode(old)); old.rev++;
    });
  }

  // 한 기기에만 있는 것을 어떻게 할지: 자녀는 전부 합침 / 그 외는 업데이트 무렵(7일 전)부터 만든 것만 합치고 나머지는 보관함
  function makeDecider(mod, since, tombs, authObj, held) {
    const cfg = cfgOf(mod);
    return (p, v) => {
      for (let i = 1; i <= p.length; i++) if (tombs[pk(p.slice(0, i))]) return 'skip';
      const last = p[p.length - 1];
      if (mod === 'kids' && isElem(last) && isObj(v)) {     // 폰마다 자동으로 생긴 중복은 합치지 않음
        if (p[0] === 'milestones' && v._auto && (authObj.milestones || []).some(m => m && m.kidId === v.kidId && m._auto === v._auto)) return 'skip';
        if (p[0] === 'vaccinations' && v.vaccineId && !v.completedDate && (authObj.vaccinations || []).some(m => m && m.kidId === v.kidId && m.vaccineId === v.vaccineId)) return 'skip';
      }
      if (mod === 'gagebu' && p[0] === 'transactions' && p.length === 2 && isObj(v) && v.recurringId &&
          (authObj.transactions || []).some(t => t && t.recurringId === v.recurringId && t.date === v.date)) return 'skip';
      if (cfg.keepAll || p.length === 1) return 'add';      // p.length 1 = 클라우드에 그 항목 자체가 없는 경우
      if (isElem(last) && (last[0] === 'id' || last[0] === 'date') && createdAt(v) >= since) return 'add';
      if (held) held.push({ p: clone(p), v: clone(v), why: 'old' });
      return 'hold';
    };
  }

  // ---------- 첫 합치기 (기기마다 한 번) ----------
  async function bootstrap(mod) {
    const cfg = cfgOf(mod), names = docNames(mod);
    let held = [], docs = null;
    await db.runTransaction(async (tx) => {
      held = [];
      docs = await readDocs(tx, mod, names);
      const heldRef = modRef(`held.${mod}.${getDeviceLabel().replace(/[^\w가-힣-]/g, '_')}`);
      const heldSnap = await tx.get(heldRef);
      const local = readLocal(mod), fresh = !docs.main;
      let all, since;
      if (fresh) {
        const legacy = await readLegacy(tx, mod);
        all = { d: toObj(cfg, legacy.data), t: {}, m: {} };
        since = legacy.data ? (legacy.at || Date.now()) - 7 * DAY : 0;
        names.forEach(n => { docs[n] = emptyDoc(); });
        docs.main.legacyAt = legacy.at; docs.main.since = since;
      } else {
        names.forEach(n => { if (!docs[n]) docs[n] = emptyDoc(); });
        all = assemble(mod, docs); since = docs.main.since;
      }
      if (local) union(all.d, clone(local), makeDecider(mod, since, all.t, all.d, held), (p, v) => held.push({ p: clone(p), v: clone(v), why: 'diff' }));
      writeBack(tx, mod, docs, all.d, fresh);
      if (held.length && !cfg.hidden) {
        let list = (heldSnap.exists ? JSON.parse(heldSnap.data().json) : []).concat(held.map(h => Object.assign({ at: Date.now() }, h)));
        if (bytesOf(JSON.stringify(list)) > 900000) list = list.filter(h => h.why !== 'diff');
        while (list.length && bytesOf(JSON.stringify(list)) > 900000) list = list.slice(Math.ceil(list.length / 10));
        tx.set(heldRef, { v: 3, mod, device: getDeviceLabel(), json: JSON.stringify(list), updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
      }
    });
    localStorage.setItem(READY(mod), JSON.stringify({ fid: getFamilyId(), at: Date.now(), held: held.filter(h => h.why === 'old').map(h => pk(h.p)) }));
    if (att[mod]) att[mod].docs = {};
    cacheDocs(mod, docs);
  }

  // 옛 버전 화면이 옛 문서에 저장한 새 기록을 가져온다 (추가만)
  async function importLegacy(mod) {
    const a = att[mod]; const snap = await modRef(mod).get({ source: 'server' });
    if (!snap.exists) return;
    const u = snap.data().updatedAt, at = u && u.toMillis ? u.toMillis() : 0;
    if (a.docs.main && at <= a.docs.main.legacyAt) return;
    const names = docNames(mod); let docs = null;
    await db.runTransaction(async (tx) => {
      docs = await readDocs(tx, mod, names);
      const legacy = await readLegacy(tx, mod);
      if (!docs.main || legacy.at <= docs.main.legacyAt) return;
      names.forEach(n => { if (!docs[n]) docs[n] = emptyDoc(); });
      const all = assemble(mod, docs);
      union(all.d, toObj(cfgOf(mod), legacy.data), makeDecider(mod, docs.main.since, all.t, all.d, null), null);
      docs.main.legacyAt = legacy.at;
      writeBack(tx, mod, docs, all.d, true);
    });
    cacheDocs(mod, docs);
  }

  // 하루 한 번 클라우드 사본 (최근 14일치를 돌려 씀)
  async function dailyBackup(mod) {
    if (cfgOf(mod).hidden) return;
    const a = att[mod], now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (a.docs.main && a.docs.main.bday === day) return;
    const slot = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY) % BACKUP_SLOTS;
    const names = docNames(mod); let docs = null;
    await db.runTransaction(async (tx) => {
      docs = await readDocs(tx, mod, names);
      if (!docs.main || docs.main.bday === day) return;
      names.forEach(n => { tx.set(modRef(`bak.${mod}.${slot}.${n}`), { v: 3, day, json: JSON.stringify({ d: docs[n] ? docs[n].d : {} }) }); });
      docs.main.bday = day; tx.set(modRef(docId(mod, 'main')), encode(docs.main)); docs.main.rev++;
    });
    cacheDocs(mod, docs);
  }

  // ---------- 올리기 ----------
  const flushing = {};
  async function flush(mod) {
    if (flushing[mod]) { flushing[mod].again = true; return flushing[mod].p; }
    const job = flushing[mod] = { again: false };
    job.p = (async () => {
      do {
        job.again = false;
        const ops = getPending(mod); if (!ops.length) return true;
        if (!isReady(mod)) return false;
        const groups = {}; ops.forEach(op => { const n = docNameFor(mod, op.p); (groups[n] = groups[n] || []).push(op); });
        const names = Object.keys(groups); let docs = null;
        try {
          await db.runTransaction(async (tx) => {
            docs = await readDocs(tx, mod, names);
            names.forEach(n => {
              const doc = docs[n] || (docs[n] = emptyDoc()); let changed = false;
              if (n === 'main' && !doc.rev) throw new Error('클라우드 기본 문서 없음');
              groups[n].forEach(op => { if (applyOp(doc, op)) changed = true; });
              if (changed) { tx.set(modRef(docId(mod, n)), encode(doc)); doc.rev++; }
            });
          });
        } catch (e) {
          console.warn('[LifeOSSync] 업로드 실패:', mod, e);
          setStatus(mod, false, (e && (e.code || e.message)) || '업로드 실패'); return false;
        }
        cacheDocs(mod, docs);
        const done = new Set(ops.map(o => o.id));
        setPending(mod, getPending(mod).filter(o => !done.has(o.id)));
        setStatus(mod, true);
      } while (job.again || getPending(mod).length);
      return true;
    })();
    try { return await job.p; } finally { delete flushing[mod]; }
  }

  // ---------- 화면(폰)에 반영 ----------
  function rebuild(mod, opt) {
    const a = att[mod]; if (!a || !a.docs.main) return;
    const cfg = cfgOf(mod), all = assemble(mod, a.docs), cur = readLocal(mod);
    getPending(mod).forEach(op => applyOp(all, op));
    if (cur && !(opt && opt.first)) {
      // '삭제됨' 표시 없이 클라우드에서 사라진 기록은 되살린다
      const heldKeys = new Set((lsJson(READY(mod), {}) || {}).held || []), rescued = [];
      Object.keys(cur).forEach(c => {
        if (!Array.isArray(cur[c]) || arrayMode(cur[c]) !== 'id') return;
        const have = new Set((Array.isArray(all.d[c]) ? all.d[c] : []).map(el => String(el && el.id)));
        cur[c].forEach(el => {
          const p = [c, ['id', String(el.id)]], key = pk(p);
          if (have.has(p[1][1]) || all.t[key] || heldKeys.has(key) || isAutoOnce(p[1]) || (mod === 'kids' && el._auto)) return;
          rescued.push({ k: 'add', p, v: clone(el), at: 'e' });
        });
      });
      if (rescued.length) {
        try { queue(mod, rescued); rescued.forEach(op => applyOp(all, op)); setTimeout(() => kick(mod), 0); } catch (e) { setStatus(mod, false, 'local-full'); return; }
      }
    }
    const obj = keepOrder(mod, all.d, cur);
    if (!cur && !Object.keys(obj).some(k => { const v = obj[k]; return v != null && (typeof v !== 'object' || Object.keys(v).length); })) return;
    if (!cur || !eq(cur, obj)) {
      try { localStorage.setItem(cfg.key, JSON.stringify(fromObj(cfg, obj))); }
      catch (e) { setStatus(mod, false, 'local-full'); return; }
    }
    // 다른 탭이 먼저 폰에 반영했더라도 이 화면이 들고 있는 내용이 옛것이면 반드시 다시 읽게 한다
    const stale = !a.seen || !eq(a.seen, obj);
    a.seen = clone(obj);
    if (stale) a.subs.forEach(fn => { try { fn({ updatedBy: a.by || '' }); } catch (e) { console.warn(e); } });
  }
  function queue(mod, ops) {
    const t = Date.now();
    ops.forEach(op => { op.t = t; op.id = t.toString(36) + '-' + (opSeq++).toString(36) + Math.random().toString(36).slice(2, 6); });
    const list = getPending(mod);
    ops.forEach(op => {
      if (op.k === 'set') {       // 같은 값을 연달아 고치면 마지막 것만
        const key = pk(op.p), i = list.map(o => o.k + pk(o.p)).lastIndexOf('set' + key);
        if (i >= 0 && !list.slice(i + 1).some(o => o.k === 'del')) list.splice(i, 1);
      }
      list.push(op);
    });
    setPending(mod, list);
  }

  // 화면에서 저장한 직후 호출: 직전 상태와 비교해 바뀐 것만 적어두고 올린다
  function commit(mod) {
    const a = att[mod], cfg = cfgOf(mod); if (!a || !isConfigured()) return;
    const after = readLocal(mod); if (!after) return;
    const before = a.seen || {};
    let ops = diff(before, after, [], []);
    if (!cfg.topDelete) ops = ops.filter(op => !(op.k === 'del' && op.p.length === 1));    // 항목 통째 삭제는 하지 않음
    if (a.blank && !isReady(mod)) ops = ops.filter(op => op.k === 'add' && createdAt(op.v) >= a.startedAt - DAY);   // 새 기기의 기본값은 올리지 않음
    let blocked = false;
    if (mod === 'kids') {
      const dels = ops.filter(op => op.k === 'del' && op.p.length === 2 && isElem(op.p[1]));
      const total = Object.keys(before).reduce((s, k) => s + (Array.isArray(before[k]) ? before[k].length : 0), 0);
      if (dels.length > 20 && dels.length > total * 0.3 && !dels.some(op => op.p[0] === 'kids')) {
        console.error('[LifeOSSync] 자녀 기록 대량 삭제 감지 → 막음', dels.length);
        ops = ops.filter(op => op.k !== 'del'); blocked = true;
      }
    }
    if (ops.length) { try { queue(mod, ops); } catch (e) { setStatus(mod, false, 'local-full'); return; } }
    a.seen = after;
    if (blocked) setTimeout(() => rebuild(mod), 0);
    if (!ops.length) return;
    emitStatus();
    kick(mod);
  }
  async function kick(mod) {
    const a = att[mod]; if (!a) return;
    if (!a.started) { start(mod); return; }
    if (await flush(mod)) rebuild(mod); else scheduleRetry();
  }

  // ---------- 시작 / 재시도 / 다시 열었을 때 ----------
  async function start(mod) {
    const a = att[mod]; if (!a || a.started || a.starting) return;
    a.starting = true;
    try {
      const r = await init();
      if (!r.success) { if (r.reason !== 'not-configured') { setStatus(mod, false, r.error || r.reason); scheduleRetry(); } return; }
      let first = !isReady(mod);
      if (first) await bootstrap(mod);
      const got = new Set();
      await new Promise((resolve, reject) => {
        const names = docNames(mod);
        a.unsub = names.map(n => modRef(docId(mod, n)).onSnapshot((snap) => {
          if (snap.metadata && snap.metadata.fromCache) return;        // 오프라인일 때의 "없음"을 믿지 않음
          const doc = decode(snap);
          if (doc && (!a.docs[n] || doc.rev >= a.docs[n].rev)) { a.docs[n] = doc; a.by = snap.data().updatedBy || ''; }
          if (!got.has(n)) { got.add(n); if (got.size === names.length) resolve(); }
          if (a.started) { clearTimeout(a.timer); a.timer = setTimeout(() => rebuild(mod), 60); }
        }, (err) => {
          setStatus(mod, false, err.code || err.message); reject(err);
          if (a.started) { a.started = false; scheduleRetry(); }
        }));
      });
      if (!a.docs.main) { first = true; await bootstrap(mod); }      // 합친 표시는 있는데 클라우드가 비어 있음 → 다시 합쳐 올림
      a.started = true; retryN = 0;
      rebuild(mod, { first });
      const ok = await flush(mod);
      if (ok) { rebuild(mod); setStatus(mod, true); } else scheduleRetry();
      try { await importLegacy(mod); rebuild(mod); } catch (e) { console.warn('[LifeOSSync] 옛 기록 확인 실패', mod, e); }
      try { await dailyBackup(mod); } catch (e) { console.warn('[LifeOSSync] 백업 실패', mod, e); }
    } catch (e) {
      console.warn('[LifeOSSync] 시작 실패:', mod, e);
      a.unsub.forEach(u => { try { u(); } catch (_) {} }); a.unsub = []; a.started = false;
      setStatus(mod, false, (e && (e.code || e.message)) || '연결 실패'); scheduleRetry();
    } finally { a.starting = false; }
  }
  let retryTimer = null, retryN = 0;
  function scheduleRetry() {
    if (retryTimer) return;
    const wait = [5000, 15000, 30000, 60000][Math.min(retryN++, 3)];
    retryTimer = setTimeout(() => { retryTimer = null; resume(); }, wait);
  }
  function resume() {
    Object.keys(att).forEach(mod => { if (!att[mod].started) start(mod); else if (getPending(mod).length) kick(mod); });
  }
  let hiddenAt = 0, refreshing = false;
  async function refresh() {        // 백그라운드에서 돌아옴 → 끊긴 연결을 다시 잇고 최신 내용을 받아온다
    if (refreshing || !isConfigured()) return; refreshing = true;
    try {
      if (initialized && db) {
        try { await db.disableNetwork(); } catch (_) {}
        try { await db.enableNetwork(); } catch (_) {}
        await Promise.all(Object.keys(att).filter(m => att[m].started).map(async (mod) => {
          try {
            await flush(mod);
            const names = docNames(mod), snaps = await Promise.all(names.map(n => modRef(docId(mod, n)).get({ source: 'server' })));
            const docs = {}; names.forEach((n, i) => { const d = decode(snaps[i]); if (d) docs[n] = d; });
            cacheDocs(mod, docs); rebuild(mod);
            await importLegacy(mod); rebuild(mod); await dailyBackup(mod);
          } catch (e) { console.warn('[LifeOSSync] 새로 받기 실패', mod, e); scheduleRetry(); }
        }));
      }
      resume();
    } finally { refreshing = false; }
  }

  // 각 화면이 시작할 때 한 번 호출
  function attach(mod, onUpdate) {
    if (!cfgOf(mod)) return;
    let a = att[mod];
    if (!a) {
      const cur = readLocal(mod);
      a = att[mod] = { subs: [], docs: {}, seen: cur, blank: !cur, startedAt: Date.now(), started: false, starting: false, unsub: [] };
    }
    if (onUpdate) a.subs.push(onUpdate);
    if (isConfigured()) start(mod);
  }
  // 홈의 백업 파일 복원: 지금 내용은 그대로 두고 백업에만 있는 것을 채운다. 채운 기록 수를 돌려줌
  function mergeBackup(storageKey, raw) {
    const mod = Object.keys(MODULES).find(m => MODULES[m].key === storageKey); if (!mod) return 0;
    const cfg = cfgOf(mod), cur = readLocal(mod) || {}; let n = 0;
    const next = union(clone(cur), toObj(cfg, JSON.parse(raw)), (p, v) => { n += p.length === 1 && Array.isArray(v) ? v.length : 1; return 'add'; }, null);
    localStorage.setItem(cfg.key, JSON.stringify(fromObj(cfg, next)));
    commit(mod);
    return n;
  }
  // 가족 동기화를 새로 연결했을 때: 이 기기와 클라우드를 합친다 (덮어쓰기 없음)
  async function mergeAll() {
    const done = [], failed = [];
    for (const mod of Object.keys(MODULES)) {
      if (!att[mod]) attach(mod);
      for (let i = 0; i < 100 && !att[mod].started; i++) { start(mod); await new Promise(r => setTimeout(r, 200)); if (status[mod] && !status[mod].ok && i > 10) break; }
      (att[mod].started ? done : failed).push(mod);
    }
    return { success: !failed.length, done, failed };
  }

  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 5000) refresh(); else resume();
      hiddenAt = 0;
    });
    window.addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });
    window.addEventListener('online', () => { retryN = 0; resume(); });
  }

  // ---------- 보관함 / 백업에서 되살리기 ----------
  async function needInit() { const r = await init(); if (!r.success) throw new Error('클라우드에 연결되지 않았어요'); }
  async function listHeld() {
    await needInit();
    const q = await db.collection('families').doc(familyId).collection('modules').get({ source: 'server' });
    const out = [];
    q.forEach(s => {
      if (s.id.indexOf('held.') !== 0) return;
      const x = s.data();
      JSON.parse(x.json).forEach(h => { if (h.why === 'old') out.push({ mod: x.mod, p: h.p, v: h.v, device: x.device }); });
    });
    return out;
  }
  async function listBackupDays(mod) {
    await needInit();
    const idx = Array.from({ length: BACKUP_SLOTS }, (_, i) => i);
    const snaps = await Promise.all(idx.map(i => modRef(`bak.${mod}.${i}.main`).get({ source: 'server' })));
    return idx.filter(i => snaps[i].exists).map(i => ({ slot: i, day: snaps[i].data().day })).sort((a, b) => b.day.localeCompare(a.day));
  }
  // 그날 사본에는 있는데 지금은 없는 기록
  async function missingFromBackup(mod, slot) {
    await needInit();
    const names = docNames(mod), snaps = await Promise.all(names.map(n => modRef(`bak.${mod}.${slot}.${n}`).get({ source: 'server' })));
    const docs = {}; snaps.forEach((s, i) => { docs[names[i]] = { d: s.exists ? JSON.parse(s.data().json).d : {}, t: {}, m: {} }; });
    const old = assemble(mod, docs).d, cur = readLocal(mod) || {}, out = [];
    Object.keys(old).forEach(c => {
      if (!Array.isArray(old[c]) || arrayMode(old[c]) !== 'id') return;
      const have = new Set((cur[c] || []).map(el => String(el && el.id)));
      old[c].forEach(el => { if (!have.has(String(el.id))) out.push({ mod, p: [c, ['id', String(el.id)]], v: el }); });
    });
    return out;
  }
  async function restoreItems(items) {
    const mods = {}; items.forEach(it => { (mods[it.mod] = mods[it.mod] || []).push(it); });
    for (const mod of Object.keys(mods)) {
      if (!att[mod]) attach(mod);
      queue(mod, mods[mod].map(it => isElem(it.p[it.p.length - 1]) ? { k: 'add', p: it.p, v: clone(it.v), at: 'e' } : { k: 'set', p: it.p, v: clone(it.v) }));
      await flush(mod); rebuild(mod);
    }
  }
  function pendingCount() { let n = 0; Object.keys(MODULES).forEach(m => { n += getPending(m).filter(o => o.k !== 'init' && o.k !== 'ord').length; }); return n; }
  function syncStatus(mod) {
    const a = att[mod], s = status[mod] || lsJson('lifeos-laststatus-' + mod, null);
    let maxBytes = 0; if (a) Object.keys(a.docs).forEach(n => { maxBytes = Math.max(maxBytes, bytesOf(JSON.stringify(a.docs[n]))); });
    return { pending: getPending(mod).length, last: s, maxBytes, docs: docNames(mod).length, started: !!(a && a.started) };
  }

  // ---------- 화면 표시: "아직 안 올라감" 알림 + 보관함/백업 창 ----------
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const COLL_LABEL = {
    transactions: '거래', accounts: '자산', goals: '목적통장', recurringTxns: '반복 거래', categories: '카테고리', budgetsByMonth: '예산', paymentMethods: '결제수단',
    walletBalanceByMonth: '월별 통장 잔액', netWorthSnapshots: '순자산 기록',
    feedings: '수유', pumpings: '유축', sleeps: '수면', temperatures: '체온', medications: '약', baths: '목욕', diapers: '기저귀', entries: '일기', growth: '성장', milestones: '마일스톤',
    vaccinations: '접종·검진', visits: '진료', pregnancy: '임신 기록', shopping: '육아용품', shoppingCategories: '용품 분류', kids: '아이',
    meals: '식단', weights: '체중', exercises: '운동', trips: '여행', devices: '가전', scenarios: '자동화', items: '정기 관리', repairs: '수리', stocks: '재고', events: '일정', books: '책', _: '항목',
  };
  function describeItem(it) {
    const v = it.v, o = isObj(v) ? v : {};
    const when = String(o.datetime || o.startTime || o.date || o.startDate || '').replace('T', ' ').slice(0, 16);
    const what = o.name || o.title || o.memo || o.text || o.label || (isObj(v) ? '' : String(v));
    const amt = Number(o.amount) ? Number(o.amount).toLocaleString('ko-KR') + (it.mod === 'gagebu' ? '원' : 'ml') : '';
    return { label: COLL_LABEL[it.p[0]] || it.p[0], text: [when, String(what).slice(0, 40), amt].filter(Boolean).join(' · ') || '(내용 없음)' };
  }
  const errText = (e) => e === 'permission-denied' ? '클라우드 권한이 막혀 있어요' : e === 'too-big' ? '저장 한도를 넘었어요' : e === 'local-full' ? '이 기기 저장 공간이 가득 찼어요' : '인터넷 연결을 확인해 주세요';

  function updatePill() {
    if (typeof document === 'undefined' || !document.body || !isConfigured()) return;
    let el = document.getElementById('lifeosSyncPill');
    const n = pendingCount(), bad = Object.keys(status).find(m => status[m] && !status[m].ok && (getPending(m).length || status[m].err === 'permission-denied' || status[m].err === 'local-full'));
    if (!n && !bad) { pillSince = 0; if (el) el.style.display = 'none'; return; }
    if (!pillSince) pillSince = Date.now();
    if (!bad && Date.now() - pillSince < 4000) { clearTimeout(pillTimer); pillTimer = setTimeout(updatePill, 4100); return; }   // 금방 올라가면 표시 안 함
    if (!el) {
      el = document.createElement('button'); el.id = 'lifeosSyncPill'; el.type = 'button';
      el.style.cssText = 'position:fixed;left:12px;bottom:calc(14px + env(safe-area-inset-bottom,0px));z-index:1500;border:none;border-radius:999px;padding:9px 14px;font-size:12px;font-weight:700;font-family:inherit;background:#B45309;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer;max-width:calc(100vw - 24px);';
      el.addEventListener('click', openPanel); document.body.appendChild(el);
    }
    el.style.display = '';
    el.textContent = n ? `☁️ 아직 안 올라감 ${n}건` : '☁️ 동기화 확인 필요';
  }
  let pillSince = 0, pillTimer = null;
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('lifeos-sync-status', updatePill);
    if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('DOMContentLoaded', updatePill);
  }

  function openPanel() {
    let bg = document.getElementById('lifeosSyncPanel'); if (bg) bg.remove();
    bg = document.createElement('div'); bg.id = 'lifeosSyncPanel';
    bg.style.cssText = 'position:fixed;inset:0;z-index:2000;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;padding:16px;';
    bg.innerHTML = `<div style="background:#fff;color:#1F2937;border-radius:16px;width:100%;max-width:480px;max-height:86vh;overflow:auto;padding:18px;font-size:13px;line-height:1.6;box-sizing:border-box;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;"><b style="font-size:15px;">☁️ 동기화 · 보관함</b><button type="button" data-x style="border:none;background:none;font-size:20px;cursor:pointer;line-height:1;">×</button></div>
      <div data-status></div>
      <div style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" data-retry class="lsp-b">지금 다시 올리기</button>
        <button type="button" data-held class="lsp-b">📦 보관함 보기</button>
        <button type="button" data-bak class="lsp-b">🕘 백업에서 찾기</button>
      </div>
      <div data-body style="margin-top:14px;"></div></div>`;
    document.body.appendChild(bg);
    const $ = (s) => bg.querySelector(s), body = $('[data-body]');
    const skin = () => bg.querySelectorAll('.lsp-b').forEach(b => { b.style.cssText = 'border:1px solid #CBD5E1;background:#F8FAFC;border-radius:9px;padding:8px 12px;font-size:12.5px;font-weight:600;font-family:inherit;cursor:pointer;color:#1F2937;'; });
    const drawStatus = () => {
      const n = pendingCount(), bad = Object.keys(status).filter(m => status[m] && !status[m].ok);
      $('[data-status]').innerHTML = (n ? `아직 안 올라간 내용 <b>${n}건</b>. 이 기기에는 저장돼 있고, 연결되면 자동으로 올라가요.` : '✅ 모두 올라갔어요.') +
        (bad.length ? `<div style="color:#B91C1C;margin-top:4px;">${esc([...new Set(bad.map(m => errText(status[m].err)))].join(' / '))}</div>` : '');
    };
    drawStatus(); skin();
    const onS = () => { if (document.body.contains(bg)) drawStatus(); else window.removeEventListener('lifeos-sync-status', onS); };
    window.addEventListener('lifeos-sync-status', onS);
    bg.addEventListener('click', (e) => { if (e.target === bg) bg.remove(); });
    $('[data-x]').onclick = () => bg.remove();
    $('[data-retry]').onclick = () => { retryN = 0; Object.keys(MODULES).forEach(m => { if (getPending(m).length && !att[m]) attach(m); }); refresh(); };

    const showList = (items, emptyMsg, head) => {
      if (!items.length) { body.innerHTML = `<div style="color:#64748B;">${esc(emptyMsg)}</div>`; return; }
      const max = 300;
      body.innerHTML = `<div style="margin-bottom:8px;color:#475569;">${head}</div>` + items.slice(0, max).map((it, i) => {
        const d = describeItem(it);
        return `<label style="display:flex;gap:8px;align-items:flex-start;padding:8px 2px;border-top:1px solid #E2E8F0;cursor:pointer;"><input type="checkbox" data-i="${i}" style="margin-top:4px;"><span><b>${esc(cfgOf(it.mod).label)} ${esc(d.label)}</b><br><span style="color:#475569;">${esc(d.text)}</span></span></label>`;
      }).join('') + (items.length > max ? `<div style="color:#64748B;">외 ${items.length - max}건</div>` : '') +
        '<button type="button" data-go class="lsp-b" style="margin-top:12px;">고른 것 되살리기</button>';
      skin(); const go = $('[data-go]'); go.style.marginTop = '12px';
      go.onclick = async () => {
        const pick = [...body.querySelectorAll('input:checked')].map(c => items[+c.dataset.i]); if (!pick.length) return;
        go.disabled = true; go.textContent = '되살리는 중…';
        try { await restoreItems(pick); body.innerHTML = `✅ ${pick.length}건을 되살렸어요.`; } catch (e) { body.innerHTML = `<span style="color:#B91C1C;">실패: ${esc(e.message)}</span>`; }
      };
    };
    $('[data-held]').onclick = async () => {
      body.textContent = '불러오는 중…';
      try {
        const items = (await listHeld()).filter(it => {
          const cur = readLocal(it.mod) || {}, list = cur[it.p[0]];
          return !(it.p.length === 2 && isElem(it.p[1]) && Array.isArray(list) && findIdx(list, it.p[1]) >= 0);
        });
        showList(items, '보관함이 비어 있어요.', '처음 합칠 때 한 기기에만 있던 오래된 기록이에요. 예전에 지운 것일 가능성이 커서 화면과 금액에는 넣지 않았어요.');
      } catch (e) { body.innerHTML = `<span style="color:#B91C1C;">${esc(e.message)}</span>`; }
    };
    $('[data-bak]').onclick = () => {
      body.innerHTML = '<div style="margin-bottom:8px;">어느 메뉴에서 찾을까요?</div><div style="display:flex;gap:6px;flex-wrap:wrap;">' +
        Object.keys(MODULES).filter(m => !cfgOf(m).hidden && !cfgOf(m).rootArray && m !== 'library-challenge').map(m => `<button type="button" class="lsp-b" data-m="${m}">${cfgOf(m).label}</button>`).join('') + '</div><div data-days style="margin-top:10px;"></div>';
      skin();
      body.querySelectorAll('[data-m]').forEach(b => { b.onclick = async () => {
        const box = $('[data-days]'); box.textContent = '불러오는 중…';
        try {
          const days = await listBackupDays(b.dataset.m);
          box.innerHTML = days.length ? '<div style="margin-bottom:6px;">날짜를 고르면 그날에는 있었는데 지금은 없는 기록을 보여줘요.</div><div style="display:flex;gap:6px;flex-wrap:wrap;">' + days.map(d => `<button type="button" class="lsp-b" data-s="${d.slot}">${d.day}</button>`).join('') + '</div>' : '아직 백업이 없어요.';
          skin();
          box.querySelectorAll('[data-s]').forEach(x => { x.onclick = async () => {
            const day = x.textContent; body.textContent = '불러오는 중…';
            try { showList(await missingFromBackup(b.dataset.m, +x.dataset.s), '그날 이후 없어진 기록이 없어요.', `${esc(day)} 에는 있었는데 지금은 없는 기록이에요.`); } catch (e) { body.textContent = e.message; }
          }; });
        } catch (e) { box.innerHTML = `<span style="color:#B91C1C;">${esc(e.message)}</span>`; }
      }; });
    };
  }

  window.LifeOSSync = {
    isConfigured, getConfig, saveConfig, clearConfig,
    getFamilyId, saveFamilyId, getDeviceLabel, setDeviceLabel,
    init, load, save, onChange, saveDoc, loadDoc,
    attach, commit, refresh, mergeAll, mergeBackup, syncStatus, pendingCount, openPanel,
    listHeld, listBackupDays, missingFromBackup, restoreItems,
    getSyncLog,
  };

  console.log('[LifeOSSync] 라이브러리 로드됨');
})();
