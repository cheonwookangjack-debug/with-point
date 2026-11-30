/* ============================================================
   위드 포인트 — 숙박업소 단골 포인트·쿠폰 관리
   오너 폰 화면 + 태블릿 방문 등록(#checkin)
   ============================================================ */

import { firebaseConfig, isFirebaseConfigured } from './firebase-config.js';

/* ------------------------------------------------------------
   1. 상수 · 유틸
   ------------------------------------------------------------ */
const APP_VERSION = '1.0.0';
const ROOT = 'withPoints';
const LS_DB = 'wp.db.v1';
const LS_UNLOCK = 'wp.unlock';
const LS_THEME = 'wp.theme';

const SIGNUP_TEMPLATE = { id: 'signup', title: '회원가입 쿠폰', discount: 5000, system: true };

const MENUS = [
  { id: 'std',   name: '스탠다드 숙박', weekday: 50000, weekend: 55000 },
  { id: 'dlx',   name: '디럭스 숙박',   weekday: 55000, weekend: 60000 },
  { id: 'short', name: '대실',          weekday: 20000, weekend: 20000 },
  { id: 'long',  name: '긴대실',        weekday: 25000, weekend: 25000 },
];

const EARN_RATE = 0.05;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const fmt = (n) => (Number(n) || 0).toLocaleString('ko-KR');
const digits = (s) => String(s ?? '').replace(/\D/g, '');
const normName = (s) => String(s ?? '').replace(/\s+/g, '').trim();

const uid = () => (crypto.randomUUID
  ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  : Date.now().toString(36) + Math.random().toString(36).slice(2, 8));

const nodeKey = (k) => String(k).replace(/[.#$/\[\]\u0000-\u001F]/g, '_');

const fmtPhone = (v) => {
  const d = digits(v);
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 9) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
  return d;
};

const formatPhoneLive = (v) => {
  const d = digits(v).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  if (d.length <= 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
};

const isTablet = () => location.hash.replace(/^#/, '').startsWith('checkin');

const todayStr = (ts = Date.now()) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

const timeStr = (ts) => {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
};

const dateStr = (ts) => {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const head = d.getFullYear() === now.getFullYear() ? '' : `${d.getFullYear()}.`;
  if (todayStr(ts) === todayStr()) return `오늘 ${timeStr(ts)}`;
  return `${head}${d.getMonth() + 1}.${d.getDate()} ${timeStr(ts)}`;
};

const isWeekendDay = (d = new Date()) => [5, 6].includes(d.getDay()); // 금·토

const priceOf = (menu, weekend) => (weekend ? menu.weekend : menu.weekday);

function sha256(text) {
  try {
    const enc = new TextEncoder().encode(text);
    return crypto.subtle.digest('SHA-256', enc).then((buf) =>
      Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join(''));
  } catch (e) {
    // 아주 오래된 브라우저용 간단 해시
    let h = 5381;
    for (const ch of text) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
    return Promise.resolve('x' + h.toString(16));
  }
}

const safeJSON = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };

function setPath(obj, path, value) {
  const parts = String(path).split('/').filter(Boolean);
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (value === null || value === undefined) delete cur[last];
  else cur[last] = value;
}

function getPath(obj, path) {
  return String(path).split('/').filter(Boolean)
    .reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

/* ------------------------------------------------------------
   2. 상태
   ------------------------------------------------------------ */
const S = {
  view: 'owner',
  owner: {
    screen: 'list',
    key: null,
    search: '',
    filter: 'all',
    weekend: null,
    menuId: null,
    price: '',
    couponId: null,
    usePoints: '',
    done: null,
    pinEdit: false,
    tplError: '',
    lastCustomerCoupon: null,
    liveSig: null,
    liveSid: null,
    liveTimer: null,
  },
  tablet: {
    step: 'input',
    sessionId: null,
    customerKey: null,
    selectedCouponId: null,
    name: '',
    phone: '',
    error: '',
    isNew: false,
    timerId: null,
    deadline: 0,
    timerTotal: 0,
    timerLabel: '자동 초기화',
  },
  lock: { input: '', error: false },
  theme: 'auto',
  pendingPaint: false,
};

/* ------------------------------------------------------------
   3. 저장소 (데모 LocalStorage / Firebase)
   ------------------------------------------------------------ */
const store = {
  mode: 'demo',
  db: {},
  ready: false,
  subs: new Set(),
  rtdb: null,
  fb: null,
  bc: null,

  subscribe(fn) { this.subs.add(fn); },
  notify() { for (const fn of this.subs) fn(); },

  async init() {
    if (isFirebaseConfigured(firebaseConfig)) {
      try {
        await this.initFirebase();
        this.mode = 'firebase';
        return;
      } catch (err) {
        console.warn('Firebase 연결 실패, 데모 모드로 시작합니다.', err);
      }
    }
    this.mode = 'demo';
    this.db = safeJSON(localStorage.getItem(LS_DB)) || {};
    if ('BroadcastChannel' in window) {
      this.bc = new BroadcastChannel('wp-sync');
      this.bc.onmessage = (ev) => {
        if (ev.data && ev.data.type === 'db') {
          this.db = ev.data.db || {};
          this.notify();
        }
      };
    }
    window.addEventListener('storage', (e) => {
      if (e.key === LS_DB) {
        this.db = safeJSON(e.newValue) || {};
        this.notify();
      }
    });
    this.ready = true;
  },

  async initFirebase() {
    const [appMod, dbMod] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js'),
    ]);
    const app = appMod.initializeApp(firebaseConfig);
    const rtdb = dbMod.getDatabase(app);
    this.fb = dbMod;
    this.rtdb = rtdb;

    await new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error('Firebase 응답 없음')); }
      }, 6000);
      dbMod.onValue(dbMod.ref(rtdb, ROOT), (snap) => {
        this.db = snap.val() || {};
        this.ready = true;
        if (!settled) { settled = true; clearTimeout(timer); resolve(); }
        this.notify();
      }, (err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
      });
    });
  },

  async set(path, value) {
    if (this.mode === 'firebase') {
      await this.fb.set(this.fb.ref(this.rtdb, ROOT + '/' + path), value);
      return;
    }
    setPath(this.db, path, value);
    this._persist();
  },

  async update(patch) {
    if (this.mode === 'firebase') {
      const clean = {};
      for (const [k, v] of Object.entries(patch)) clean[k] = v === undefined ? null : v;
      await this.fb.update(this.fb.ref(this.rtdb, ROOT), clean);
      return;
    }
    for (const [k, v] of Object.entries(patch)) setPath(this.db, k, v === undefined ? null : v);
    this._persist();
  },

  async removeRoot(key) {
    if (this.mode === 'firebase') {
      await this.fb.remove(this.fb.ref(this.rtdb, ROOT + '/' + key));
      return;
    }
    delete this.db[key];
    this._persist();
  },

  _persist() {
    try { localStorage.setItem(LS_DB, JSON.stringify(this.db)); } catch (e) { console.warn(e); }
    if (this.bc) this.bc.postMessage({ type: 'db', db: this.db });
    this.notify();
  },
};

/* 데이터 접근 도우미 */
const db = () => store.db || {};
const settings = () => db().settings || {};
const storeName = () => settings().storeName || '위드';
const customers = () => db().customers || {};
const customerOf = (key) => customers()[key] || null;
const couponsOf = () => db().coupons || {};
const templatesOf = () => db().templates || {};

function ownedCoupons(c) {
  if (!c) return [];
  return Object.values(couponsOf())
    .filter((x) => x && x.customerKey === c.key && !x.used)
    .sort((a, b) => (a.grantedAt || 0) - (b.grantedAt || 0));
}

function activeCheckinFor(key) {
  if (!key) return null;
  const now = Date.now();
  return Object.values(db().checkins || {})
    .filter((x) => x && x.customerKey === key && x.active && now - (x.at || 0) < 3 * 3600 * 1000)
    .sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
}

function transactionsOf(key) {
  return Object.values(db().transactions || {})
    .filter((t) => t && t.customerKey === key)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

function allCustomers() {
  return Object.values(customers()).filter(Boolean);
}

/* ------------------------------------------------------------
   4. 계산
   ------------------------------------------------------------ */
function calcFor(c) {
  const price = Math.max(0, Number(S.owner.price) || 0);
  const menu = MENUS.find((m) => m.id === S.owner.menuId) || null;
  const menuName = price > 0 ? (menu ? menu.name : '직접 입력') : '';
  const coupon = S.owner.couponId
    ? ownedCoupons(c).find((x) => x.id === S.owner.couponId) || null
    : null;
  const couponDiscount = coupon ? Math.min(Number(coupon.discount) || 0, price) : 0;
  const afterCoupon = Math.max(0, price - couponDiscount);
  const cap = Math.min(Math.max(0, c.points || 0), afterCoupon);
  const usePoints = Math.min(Math.max(0, Number(S.owner.usePoints) || 0), cap);
  const final = Math.max(0, afterCoupon - usePoints);
  const earn = Math.round(final * EARN_RATE);
  return { price, menu, menuName, coupon, couponDiscount, afterCoupon, cap, usePoints, final, earn };
}

function smsMessage(name, final, menuName, earn, pointsAfter) {
  const who = normName(name) ? `${name}님` : '고객님';
  return `[${storeName()}] ${who} / 결제 ${fmt(final)}원 (${menuName || '이용'}) / 적립 +${fmt(earn)}P / 현재 보유 ${fmt(pointsAfter)}P`;
}

/* ------------------------------------------------------------
   5. 그리기
   ------------------------------------------------------------ */
const ICONS = {
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.64 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.09a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="11" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`,
  chev: `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>`,
  sms: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.4-4.6A8 8 0 1 1 21 12Z"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>`,
  tablet: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2.5" width="16" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
};

const LOGO_MARK = `<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="17.5" fill="#F4C430"/><path d="M14.5 18.5 19.2 31 24 21.6 28.8 31 33.5 18.5" fill="none" stroke="#14452F" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function brandHTML(sub = '단골 포인트') {
  return `<div class="brand">
    <div class="brand-mark">${LOGO_MARK}</div>
    <div class="brand-text"><span class="brand-name">${esc(storeName())}</span><span class="brand-sub">${esc(sub)}</span></div>
  </div>`;
}

function demoBannerHTML() {
  if (store.mode !== 'demo') return '';
  return `<div class="demo-banner"><span class="dot"></span><span><b>데모 모드 (로컬 저장)</b> — Firebase 연결 전 · 이 기기에만 저장됩니다</span></div>`;
}

function isLocked() {
  const s = settings();
  if (!s.pinEnabled || !s.pinHash) return false;
  return localStorage.getItem(LS_UNLOCK) !== s.pinHash;
}

function isTyping() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    return !['checkbox', 'radio', 'button', 'file', 'range'].includes(el.type);
  }
  return false;
}

function paint(force = false) {
  S.view = isTablet() ? 'tablet' : 'owner';
  document.body.dataset.view = S.view;
  // 누르는 도중에 화면이 다시 그려지면 탭이 씹히므로, 손을 뗄 때까지 미룹니다.
  if (!force && (isTyping() || pointerHeld)) { S.pendingPaint = true; return; }
  S.pendingPaint = false;

  const app = document.getElementById('app');
  const active = document.activeElement;
  const activeId = active && active.id ? active.id : null;
  const selStart = active && 'selectionStart' in active ? active.selectionStart : null;

  let html;
  if (S.view === 'tablet') html = tabletHTML();
  else html = ownerHTML();

  app.innerHTML = html;

  if (activeId) {
    const next = document.getElementById(activeId);
    if (next && typeof next.focus === 'function') {
      next.focus();
      if (selStart != null && 'setSelectionRange' in next) {
        try { next.setSelectionRange(selStart, selStart); } catch (e) { /* noop */ }
      }
    }
  }

  afterPaint();
}

function afterPaint() {
  if (S.view === 'tablet' && S.tablet.timerId) tabletTick();
  if (S.view === 'owner' && S.owner.screen === 'detail') {
    applyTabletCouponChoice();
    scheduleLiveSync();
  }
}

/* 태블릿에서 손님이 쿠폰을 고르면 사장님 화면에도 자동 적용 */
function applyTabletCouponChoice() {
  const c = customerOf(S.owner.key);
  if (!c) return;
  const checkin = activeCheckinFor(c.key);
  const wanted = checkin && checkin.couponId ? checkin.couponId : null;
  if (wanted && wanted !== S.owner.lastCustomerCoupon) {
    const owned = ownedCoupons(c).some((x) => x.id === wanted);
    if (owned) {
      S.owner.couponId = wanted;
      S.owner.usePoints = String(Math.min(Number(S.owner.usePoints) || 0, calcFor(c).cap) || '');
      S.owner.lastCustomerCoupon = wanted;
      requestAnimationFrame(() => paint(false));
      return;
    }
  }
  S.owner.lastCustomerCoupon = wanted;
}

function schedulePaint() {
  requestAnimationFrame(() => paint(false));
}

function ownerHTML() {
  if (isLocked()) return lockHTML();
  const banner = demoBannerHTML();
  if (S.owner.screen === 'settings') return banner + settingsHTML();
  if (S.owner.screen === 'detail') return banner + detailHTML();
  return banner + listHTML();
}

/* ---------------- 오너 · 목록 ---------------- */
function filteredCustomers() {
  const q = S.owner.search.trim();
  const qn = normName(q);
  const qd = digits(q);
  let list = allCustomers();

  if (q) {
    list = list.filter((c) => {
      if (qn && normName(c.name).includes(qn)) return true;
      if (qd && digits(c.phone).includes(qd)) return true;
      return false;
    });
  }

  if (S.owner.filter === 'points') list = list.filter((c) => (c.points || 0) > 0);
  if (S.owner.filter === 'today') list = list.filter((c) => c.lastVisitAt && todayStr(c.lastVisitAt) === todayStr());
  if (S.owner.filter === 'live') list = list.filter((c) => activeCheckinFor(c.key));

  return list.sort((a, b) => (b.lastVisitAt || b.createdAt || 0) - (a.lastVisitAt || a.createdAt || 0));
}

function listItemsHTML() {
  const list = filteredCustomers();
  if (!list.length) {
    const searching = S.owner.search.trim().length > 0;
    return `<div class="empty"><span class="emoji">${searching ? '🔍' : '🌿'}</span>
      ${searching ? '검색 결과가 없어요.<br>이름이나 전화번호 뒤 4자리를 확인해 주세요.' :
        '아직 등록된 손님이 없어요.<br>태블릿의 <b>방문 등록</b> 화면에서 첫 손님이 등록됩니다.'}
    </div>`;
  }
  return list.map((c) => {
    const checkin = activeCheckinFor(c.key);
    const hasTicket = checkin && checkin.couponId;
    const visits = c.visits || 0;
    return `<button class="customer" data-action="open-customer" data-key="${esc(c.key)}">
      <div class="avatar">${esc((c.name || '?').trim().charAt(0))}</div>
      <div class="cust-main">
        <div class="cust-name">${esc(c.name)}${hasTicket ? ' <span class="ticket-badge" title="태블릿에서 쿠폰 선택">🎟</span>' : ''}</div>
        <div class="cust-phone">${esc(c.phone || '')}</div>
        ${checkin || visits ? `<div class="cust-tags">
          ${checkin ? '<span class="mini-tag live">체크인 중</span>' : ''}
          ${visits ? `<span class="mini-tag">방문 ${visits}회</span>` : ''}
        </div>` : ''}
      </div>
      <div class="cust-right">
        <span class="points-pill">${fmt(c.points)} P</span>
        ${ICONS.chev}
      </div>
    </button>`;
  }).join('');
}

function statsHTML() {
  const list = allCustomers();
  const totalPoints = list.reduce((s, c) => s + (c.points || 0), 0);
  const todayCount = list.filter((c) => c.lastVisitAt && todayStr(c.lastVisitAt) === todayStr()).length;
  const liveCount = list.filter((c) => activeCheckinFor(c.key)).length;
  return `<div class="stat-strip">
    <div class="stat"><div class="stat-label">등록 손님</div><div class="stat-value">${fmt(list.length)}<small>명</small></div></div>
    <div class="stat"><div class="stat-label">보유 포인트 합</div><div class="stat-value gold">${fmt(totalPoints)}<small>P</small></div></div>
    <div class="stat"><div class="stat-label">${liveCount ? '지금 체크인' : '오늘 방문'}</div><div class="stat-value">${fmt(liveCount || todayCount)}<small>건</small></div></div>
  </div>`;
}

function listHTML() {
  return `<div class="owner-shell">
    <header class="topbar" id="topbar">
      ${brandHTML('단골 포인트')}
      <div class="topbar-actions">
        ${settings().pinEnabled ? `<button class="icon-btn" data-action="lock-now" aria-label="잠금">${ICONS.lock}</button>` : ''}
        <button class="icon-btn" data-action="open-settings" aria-label="설정">${ICONS.settings}</button>
      </div>
    </header>
    <div class="container">
      <div class="owner-hero">
        <h1>${esc(storeName())} <span class="accent">단골 노트</span></h1>
        <p>포인트와 쿠폰으로 손님을 기억하세요.</p>
      </div>
      ${statsHTML()}
      <div class="searchbar">
        ${ICONS.search}
        <input id="search" data-action="search" value="${esc(S.owner.search)}"
          placeholder="이름 또는 전화번호 뒤 4자리" autocomplete="off" enterkeyhint="search" />
        ${S.owner.search ? `<button class="search-clear" data-clear-search aria-label="검색어 지우기">✕</button>` : ''}
      </div>
      <div class="filter-row" role="tablist">
        ${[['all', '전체'], ['points', '포인트 보유'], ['today', '오늘 방문'], ['live', '체크인 중']]
          .map(([id, label]) => `<button class="filter-chip" role="tab" data-action="filter" data-filter="${id}" aria-selected="${S.owner.filter === id}">${label}</button>`).join('')}
      </div>
      <div class="customer-list" id="customer-list">${listItemsHTML()}</div>
      <p class="section-sub" style="text-align:center; margin-top:22px;">
        손님은 태블릿의 방문 등록 화면에서 자동으로 추가됩니다.
      </p>
    </div>
  </div>`;
}

/* ---------------- 오너 · 상세/결제 ---------------- */
function detailHTML() {
  const c = customerOf(S.owner.key);
  if (!c) {
    S.owner.screen = 'list';
    return listHTML();
  }
  if (S.owner.weekend === null) S.owner.weekend = isWeekendDay();
  const weekend = S.owner.weekend;
  const calc = calcFor(c);
  const checkin = activeCheckinFor(c.key);
  const coupons = ownedCoupons(c);
  const ago = checkin ? Math.max(0, Math.round((Date.now() - checkin.at) / 60000)) : 0;

  return `<div class="owner-shell">
    <div class="detail-head">
      <button class="icon-btn" data-action="back-list" aria-label="뒤로">${ICONS.back}</button>
      <h1>결제 계산</h1>
      <div class="spacer"></div>
      ${settings().pinEnabled ? `<button class="icon-btn" data-action="lock-now" aria-label="잠금">${ICONS.lock}</button>` : ''}
    </div>
    <div class="container">

      <div class="balance-card">
        <div class="balance-top">
          <div class="balance-who">
            <div class="avatar">${esc((c.name || '?').trim().charAt(0))}</div>
            <div>
              <div class="balance-name">${esc(c.name)}</div>
              <div class="balance-phone">${esc(c.phone || '')}</div>
            </div>
          </div>
          ${checkin ? `<span class="mini-tag live" style="flex:none;">태블릿 연동</span>` : ''}
        </div>
        <div class="balance-label">현재 보유 포인트</div>
        <div class="balance-value">${fmt(c.points)}<small>P</small></div>
        <div class="balance-foot">
          <span>방문 <b>${fmt(c.visits || 0)}회</b></span>
          <span>누적 결제 <b>${fmt(c.totalSpent || 0)}원</b></span>
          ${checkin ? `<span>${ago < 1 ? '방금' : ago + '분 전'} 태블릿 등록</span>` : ''}
        </div>
      </div>

      ${S.owner.done ? doneCardHTML(S.owner.done) : ''}

      <section class="section">
        <div class="section-title">
          <h2>이용 요금</h2>
          <span class="aside">${weekend ? '주말' : '평일'} 기준</span>
        </div>
        <div class="segmented" role="tablist">
          <button role="tab" data-action="set-day" data-weekend="0" aria-selected="${!weekend}">평일</button>
          <button role="tab" data-action="set-day" data-weekend="1" aria-selected="${weekend}">주말</button>
        </div>
        <p class="seg-note">금·토요일은 주말 요금으로 자동 선택됩니다. 직접 바꿀 수 있어요.</p>
        <div class="room-grid" style="margin-top:10px;">
          ${MENUS.map((m) => `<button class="room-btn" data-action="pick-menu" data-id="${m.id}" aria-pressed="${S.owner.menuId === m.id}">
            <span class="room-name">${m.name}</span>
            <span class="room-price">${fmt(priceOf(m, weekend))}원</span>
          </button>`).join('')}
        </div>
        <div class="price-manual">
          <label for="price">직접 입력</label>
          <input id="price" data-action="input-price" inputmode="numeric" placeholder="0" value="${esc(S.owner.price)}" />
          <span class="won">원</span>
        </div>
        <p class="seg-note">직접 입력하면 위 메뉴 선택이 해제됩니다.</p>
      </section>

      <section class="section">
        <div class="section-title">
          <h2>쿠폰</h2>
          <span class="aside">${coupons.length}장 보유</span>
        </div>
        <div class="coupon-list">
          ${coupons.length ? coupons.map((cp) => `
            <button class="coupon" data-action="pick-coupon" data-id="${cp.id}" aria-pressed="${S.owner.couponId === cp.id}">
              <div class="coupon-main">
                <div class="coupon-title">${esc(cp.title)}</div>
                <div class="coupon-sub">${dateStr(cp.grantedAt)} 발급 · 1회 사용</div>
              </div>
              <div class="coupon-amount">-${fmt(cp.discount)}원</div>
            </button>`).join('')
            : `<div class="empty" style="padding:26px 16px;"><span class="emoji">🎟️</span>보유 쿠폰이 없어요.<br>아래 <b>쿠폰 주기</b>에서 바로 발급할 수 있어요.</div>`}
        </div>
        ${checkin && checkin.couponId
          ? `<p class="seg-note">손님이 태블릿에서 쿠폰을 선택했어요. 자동 적용됩니다.</p>` : ''}
      </section>

      <section class="section">
        <div class="section-title">
          <h2>포인트 사용</h2>
          <span class="aside">보유 ${fmt(c.points)} P</span>
        </div>
        <div class="points-box">
          <div class="quick-row">
            <button class="quick-btn" data-action="quick-points" data-v="max" aria-pressed="${calc.cap > 0 && calc.usePoints === calc.cap}">전액 사용</button>
            <button class="quick-btn" data-action="quick-points" data-v="1000" aria-pressed="${calc.usePoints === 1000 && calc.cap >= 1000}">1,000P</button>
            <button class="quick-btn" data-action="quick-points" data-v="5000" aria-pressed="${calc.usePoints === 5000 && calc.cap >= 5000}">5,000P</button>
            <button class="quick-btn" data-action="clear-points" aria-pressed="${calc.usePoints === 0}">사용 안 함</button>
          </div>
          <div class="points-input-row">
            <input id="use-points" data-action="input-points" inputmode="numeric" placeholder="직접 입력" value="${calc.usePoints ? esc(String(calc.usePoints)) : ''}" />
            <span class="unit">P</span>
          </div>
          <p class="points-cap" id="points-cap">최대 ${fmt(calc.cap)} P까지 사용할 수 있어요.</p>
        </div>
      </section>

      <section class="section">
        <div class="section-title">
          <h2>계산서</h2>
          <span class="aside">적립 ${Math.round(EARN_RATE * 100)}%</span>
        </div>
        <div id="receipt">${receiptHTML(c, calc)}</div>
      </section>

      <div class="pay-bar">
        <button class="btn btn-primary btn-lg btn-block" data-action="pay" ${calc.price > 0 ? '' : 'disabled'}>
          결제 완료 · 적립${calc.price > 0 ? ` (${fmt(calc.final)}원)` : ''}
        </button>
        <p class="pay-note">결제하면 포인트가 적립되고, 태블릿에 완료 화면이 10초간 표시됩니다.</p>
      </div>

      <section class="section">
        <div class="section-title">
          <h2>쿠폰 주기</h2>
          <span class="aside">눌러서 바로 발급</span>
        </div>
        <div class="coupon-list">
          ${Object.values(templatesOf()).map((t) => `
            <div class="coupon" style="cursor:default;">
              <div class="coupon-main">
                <div class="coupon-title">${esc(t.title)}</div>
                <div class="coupon-sub">1회 사용 쿠폰</div>
              </div>
              <div class="coupon-amount">-${fmt(t.discount)}원</div>
              <button class="btn btn-soft btn-sm" data-action="grant-coupon" data-id="${t.id}" style="margin-left:4px;">주기</button>
            </div>`).join('') || `<p class="section-sub">설정에서 쿠폰 종류를 먼저 만들어 주세요.</p>`}
        </div>
      </section>

      <section class="section">
        <div class="section-title"><h2>포인트 조정</h2><span class="aside">수동</span></div>
        <div class="points-box">
          <div class="input-row">
            <input class="input" id="adjust" data-action="input-adjust" inputmode="numeric" placeholder="포인트" style="text-align:right;" />
            <button class="btn btn-soft" data-action="adjust" data-sign="1">+ 적립</button>
            <button class="btn btn-soft" data-action="adjust" data-sign="-1">− 차감</button>
          </div>
          <p class="seg-note">이벤트·서비스 보상 등 계산 외 포인트를 조정합니다. 내역에 기록돼요.</p>
        </div>
      </section>

      <section class="section">
        <div class="section-title"><h2>이용 내역</h2><span class="aside">${transactionsOf(c.key).length}건</span></div>
        <div class="history">${historyHTML(c.key)}</div>
      </section>

      <div style="height:24px;"></div>
    </div>
  </div>`;
}

function receiptHTML(c, calc) {
  return `<div class="receipt">
    <div class="receipt-head"><b>${esc(storeName())} 계산서</b><span>${timeStr(Date.now())}</span></div>
    <div class="receipt-row"><span class="k">가격${calc.menuName ? ` · ${esc(calc.menuName)}` : ''}</span><span class="v">${fmt(calc.price)}원</span></div>
    <div class="receipt-row"><span class="k">쿠폰 할인${calc.coupon ? ` · ${esc(calc.coupon.title)}` : ''}</span><span class="v minus">-${fmt(calc.couponDiscount)}원</span></div>
    <div class="receipt-row"><span class="k">포인트 사용</span><span class="v minus">-${fmt(calc.usePoints)}P</span></div>
    <div class="receipt-total"><span class="k">최종 결제 금액</span><span class="v">${fmt(calc.final)}원</span></div>
    <div class="receipt-earn"><span>적립 예정 (결제 금액의 ${Math.round(EARN_RATE * 100)}%)</span><b>+${fmt(calc.earn)} P</b></div>
  </div>`;
}

function doneCardHTML(done) {
  const msg = done.message || smsMessage(done.name, done.final, done.menuName, done.earn, done.pointsAfter);
  return `<div class="done-card" style="margin-top:14px;">
    <div class="done-check">✓</div>
    <h3>결제 완료 · 적립되었습니다</h3>
    <p class="done-sub">${esc(done.name)}님 · ${timeStr(done.at)}</p>
    <div class="done-grid">
      <div><div class="k">결제 금액</div><div class="v">${fmt(done.final)}<span style="font-size:12px;">원</span></div></div>
      <div><div class="k">적립</div><div class="v gold">+${fmt(done.earn)}P</div></div>
      <div><div class="k">현재 보유</div><div class="v">${fmt(done.pointsAfter)}P</div></div>
    </div>
    <div class="sms-card">
      <div class="section-title" style="margin-bottom:0;"><h2 style="font-size:14px;color:#fff;">손님 안내 문자</h2><span class="aside" style="color:rgba(255,255,255,.5);">${esc(done.phone || '')}</span></div>
      <div class="sms-preview">${esc(msg)}</div>
      <div class="sms-actions">
        <button class="btn btn-gold btn-sm" data-action="send-sms">${ICONS.sms} 문자 보내기</button>
        <button class="btn btn-soft btn-sm" data-action="copy-sms">${ICONS.copy} 문구 복사</button>
      </div>
      <div class="sms-actions" style="margin-top:8px;">
        <button class="btn btn-ghost btn-sm" data-action="dismiss-done" style="color:rgba(255,255,255,.75);">닫기</button>
      </div>
    </div>
  </div>`;
}

function historyHTML(key) {
  const list = transactionsOf(key).slice(0, 30);
  if (!list.length) return `<p class="section-sub">아직 내역이 없어요.</p>`;
  const icon = { payment: '💳', coupon: '🎟️', adjust: '✨', signup: '🌱' };
  return list.map((t) => {
    const delta = Number(t.points || 0);
    return `<div class="tx">
      <div class="tx-icon">${icon[t.type] || '•'}</div>
      <div class="tx-main">
        <div class="tx-title">${esc(t.title || '내역')}</div>
        <div class="tx-sub">${esc(t.desc || '')}</div>
      </div>
      <div style="text-align:right;">
        ${delta ? `<div class="tx-p ${delta > 0 ? 'plus' : 'minus'}">${delta > 0 ? '+' : ''}${fmt(delta)}P</div>` : ''}
        <div class="tx-date">${dateStr(t.ts)}</div>
      </div>
    </div>`;
  }).join('');
}

/* ---------------- 오너 · 설정 ---------------- */
function settingsHTML() {
  const s = settings();
  return `<div class="owner-shell">
    <div class="detail-head">
      <button class="icon-btn" data-action="back-list" aria-label="뒤로">${ICONS.back}</button>
      <h1>설정</h1>
      <div class="spacer"></div>
    </div>
    <div class="container">

      <section class="settings-group">
        <div class="section-title"><h2>가게</h2></div>
        <div class="card settings-card">
          <div class="field">
            <label for="store-name">가게 이름</label>
            <div class="input-row">
              <input class="input" id="store-name" value="${esc(s.storeName || '위드')}" maxlength="20" autocomplete="off" />
              <button class="btn btn-soft" data-action="save-store-name">저장</button>
            </div>
            <span class="section-sub">앱 상단과 문자에 표시됩니다.</span>
          </div>
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>사장님 잠금</h2></div>
        <div class="card settings-card">
          <div class="setting-item">
            <div class="si-main">
              <div class="si-title">PIN 잠금 사용</div>
              <div class="si-desc">켜면 손님 전화번호를 보려면 PIN이 필요합니다.<br>처음 켤 때 기본 PIN은 <b>0000</b>이고, 바로 바꿀 수 있어요.</div>
            </div>
            <label class="switch">
              <input type="checkbox" data-action="toggle-pin" ${s.pinEnabled ? 'checked' : ''} />
              <span class="track"></span>
            </label>
          </div>
          <div class="setting-item">
            <div class="si-main">
              <div class="si-title">PIN 변경</div>
              <div class="si-desc">숫자 4자리. 이 기기에서는 다음부터 자동으로 열립니다.</div>
            </div>
            <button class="btn btn-soft btn-sm" data-action="pin-edit">${S.owner.pinEdit ? '닫기' : '변경'}</button>
          </div>
          ${S.owner.pinEdit ? `<div class="field">
            <label for="pin-new">새 PIN (숫자 4자리)</label>
            <div class="input-row">
              <input class="input" id="pin-new" inputmode="numeric" maxlength="4" placeholder="0000" style="letter-spacing:.4em;text-align:center;" />
              <button class="btn btn-primary" data-action="save-pin">저장</button>
            </div>
          </div>` : ''}
          <p class="section-sub">PIN은 화면 잠금용이에요. 공개 주소에 접속한 사람이 손님 정보를 쉽게 보지 못하게 합니다.</p>
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>화면</h2></div>
        <div class="card settings-card">
          <div class="si-title">테마</div>
          <div class="theme-row">
            ${[['auto', '자동'], ['light', '라이트'], ['dark', '다크']].map(([id, label]) =>
              `<button data-action="theme" data-theme="${id}" aria-selected="${S.theme === id}">${label}</button>`).join('')}
          </div>
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>쿠폰 관리</h2><span class="aside">종류 ${Object.keys(templatesOf()).length}개</span></div>
        <div class="card settings-card">
          <div class="tpl-list">
            ${Object.values(templatesOf()).map((t) => `<div class="tpl">
              <div class="tpl-main"><div class="tpl-title">${esc(t.title)}</div></div>
              <div class="tpl-amt">-${fmt(t.discount)}원</div>
              ${t.system ? '<span class="mini-tag">기본</span>' : `<button class="icon-btn" data-action="delete-template" data-id="${t.id}" aria-label="삭제">${ICONS.trash}</button>`}
            </div>`).join('') || '<p class="section-sub">쿠폰 종류가 없습니다.</p>'}
          </div>
          <div class="field" style="border-top:1px dashed var(--line); padding-top:14px;">
            <label>새 쿠폰 종류</label>
            <div class="input-row">
              <input class="input" id="tpl-name" placeholder="예: 재방문 감사 쿠폰" maxlength="24" autocomplete="off" />
              <input class="input" id="tpl-amt" inputmode="numeric" placeholder="금액" style="max-width:110px;text-align:right;" />
            </div>
            <button class="btn btn-soft btn-block" data-action="add-template">${ICONS.plus} 쿠폰 종류 추가</button>
            ${S.owner.tplError ? `<span class="section-sub" style="color:var(--danger);">${esc(S.owner.tplError)}</span>` : ''}
          </div>
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>태블릿</h2></div>
        <div class="card settings-card">
          <div class="setting-item">
            <div class="si-main">
              <div class="si-title">손님 방문 등록 화면</div>
              <div class="si-desc">태블릿·키오스크에 이 주소를 열어 두세요. 손님이 직접 이름과 전화번호를 입력합니다.</div>
            </div>
          </div>
          <button class="btn btn-primary btn-block" data-action="open-tablet">${ICONS.tablet} 방문 등록 화면 열기</button>
          <button class="btn btn-soft btn-block" data-action="copy-tablet-link">${ICONS.copy} 태블릿 주소 복사</button>
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>데이터</h2><span class="aside">${store.mode === 'demo' ? '이 기기에 저장' : 'Firebase 동기화'}</span></div>
        <div class="card settings-card">
          <div class="setting-item">
            <div class="si-main">
              <div class="si-title">백업 · 복원</div>
              <div class="si-desc">손님·포인트·쿠폰 전체를 파일로 보관합니다. 기기를 바꿀 때 사용하세요.</div>
            </div>
          </div>
          <div class="input-row">
            <button class="btn btn-soft" style="flex:1;" data-action="export">내보내기</button>
            <button class="btn btn-soft" style="flex:1;" data-action="import">불러오기</button>
          </div>
          <input type="file" id="import-file" accept="application/json,.json" hidden data-action="import-file" />
          <button class="btn btn-danger btn-block" data-action="reset-data">모든 데이터 초기화</button>
          ${store.mode === 'demo'
            ? '<p class="section-sub">데모 모드에서는 이 브라우저에만 저장됩니다. 다른 기기와 실시간으로 맞추려면 <b>firebase-config.js</b>에 Firebase 설정을 넣어 주세요.</p>'
            : '<p class="section-sub">Firebase Realtime Database와 실시간으로 동기화 중입니다.</p>'}
        </div>
      </section>

      <section class="settings-group">
        <div class="section-title"><h2>앱 정보</h2></div>
        <div class="card settings-card">
          <div class="setting-item"><div class="si-main"><div class="si-title">위드 포인트 v${APP_VERSION}</div>
            <div class="si-desc">홈 화면에 추가하면 앱처럼 전체 화면으로 열립니다.<br>Chrome 메뉴 → <b>홈 화면에 추가</b></div></div></div>
          <div class="setting-item"><div class="si-main"><div class="si-title">저장 방식</div>
            <div class="si-desc">${store.mode === 'demo' ? '데모 모드 (로컬 저장)' : 'Firebase Realtime Database'}</div></div></div>
        </div>
      </section>

      <div style="height:28px;"></div>
    </div>
  </div>`;
}

/* ---------------- 잠금 화면 ---------------- */
function lockHTML() {
  const n = S.lock.input.length;
  return `<div class="lock-screen">
    <div class="lock-logo"><div class="brand-mark" style="width:66px;height:66px;border-radius:20px;">${LOGO_MARK}</div></div>
    <h1>${esc(storeName())} 사장님</h1>
    <p>PIN 4자리를 입력해 주세요</p>
    <div class="pin-dots ${S.lock.error ? 'error' : ''}">
      ${[0, 1, 2, 3].map((i) => `<div class="pin-dot ${i < n ? 'on' : ''}"></div>`).join('')}
    </div>
    <div style="height:8px;"></div>
    <p style="color:#F4C430;font-size:12.5px;font-weight:700;min-height:18px;">${S.lock.error ? 'PIN이 맞지 않아요' : ''}</p>
    <div class="keypad">
      ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((k) => `<button class="key" data-action="pin-key" data-k="${k}">${k}</button>`).join('')}
      <button class="key ghost" data-action="pin-clear">전체삭제</button>
      <button class="key" data-action="pin-key" data-k="0">0</button>
      <button class="key ghost" data-action="pin-del">←</button>
    </div>
    <p class="lock-hint">PIN을 잊으셨다면 설정에서 다시 만들 수 있어요.<br>기본 PIN은 0000입니다.</p>
  </div>`;
}

/* ---------------- 태블릿 ---------------- */
function tabletHTML() {
  const sid = S.tablet.sessionId;
  const live = sid ? getPath(db(), `live/${sid}`) : null;
  const done = sid ? getPath(db(), `done/${sid}`) : null;

  if (S.tablet.step === 'done' && done) return tabletDoneHTML(done, live);
  if (S.tablet.step === 'checkin') {
    const c = customerOf(S.tablet.customerKey);
    if (!c) return tabletInputHTML();
    return tabletCheckinHTML(c, live);
  }
  return tabletInputHTML();
}

function tabletTopbarHTML() {
  return `<header class="t-topbar">
    ${brandHTML('방문 등록')}
    <div class="t-top-right">
      <div class="t-clock" id="t-clock">${timeStr(Date.now())}</div>
      <a class="t-owner" href="./" title="사장님 화면">사장님</a>
    </div>
  </header>`;
}

function tabletInputHTML() {
  return `<div class="tablet-shell">
    ${tabletTopbarHTML()}
    <main class="t-main">
      <div class="t-hero">
        <h1>위드 방문 등록</h1>
        <p>이름과 전화번호를 입력해 주세요</p>
      </div>
      <div class="t-card">
        <div class="t-field">
          <label class="t-label" for="t-name">이름</label>
          <input class="t-input" id="t-name" data-action="t-name" value="${esc(S.tablet.name)}"
            placeholder="홍길동" autocomplete="off" autocapitalize="off" />
        </div>
        <div class="t-field">
          <label class="t-label" for="t-phone">전화번호</label>
          <input class="t-input" id="t-phone" data-action="t-phone" value="${esc(S.tablet.phone)}"
            placeholder="010-0000-0000" inputmode="numeric" autocomplete="off" />
        </div>
        <button class="btn btn-primary t-btn" data-action="t-submit">등록하기</button>
        <p class="t-error" id="t-error">${esc(S.tablet.error)}</p>
      </div>
      <p class="t-foot">처음 방문이시면 자동으로 회원가입 쿠폰 5,000원이 발급됩니다.</p>
      ${store.mode === 'demo' ? '<p class="t-hint" style="margin-top:4px;">데모 모드 (로컬 저장) — Firebase 연결 전</p>' : ''}
    </main>
  </div>`;
}

function tabletCheckinHTML(c, live) {
  const coupons = ownedCoupons(c);
  const sel = S.tablet.selectedCouponId;
  const hasLive = live && Number(live.price) > 0;
  return `<div class="tablet-shell">
    ${tabletTopbarHTML()}
    <main class="t-main">
      <div class="t-welcome">
        <div class="t-avatar">${esc((c.name || '?').trim().charAt(0))}</div>
        <h1>${esc(c.name)}님, 어서오세요!</h1>
        <p class="t-phone">${esc(c.phone || '')}</p>
      </div>

      <div class="points-hero">
        <div class="k">현재 보유 포인트</div>
        <div class="v">${fmt(c.points)}<small>P</small></div>
      </div>

      ${S.tablet.isNew ? '<p class="t-hint" style="margin-bottom:12px;">🌱 첫 방문 감사합니다 · 회원가입 쿠폰 5,000원을 드렸어요</p>' : ''}

      <section class="t-section">
        <div class="t-section-head"><h2>내 쿠폰 선택</h2><span>${coupons.length}장</span></div>
        <div class="t-coupons">
          ${coupons.length ? coupons.map((cp) => `
            <button class="t-coupon" data-action="t-coupon" data-id="${cp.id}" aria-pressed="${sel === cp.id}">
              <div class="tc-check">✓</div>
              <div class="tc-main">
                <div class="tc-title">${esc(cp.title)}</div>
                <div class="tc-sub">1회 사용 · ${dateStr(cp.grantedAt)}</div>
              </div>
              <div class="tc-amt">-${fmt(cp.discount)}원</div>
            </button>`).join('') : '<p class="t-hint">사용할 수 있는 쿠폰이 없어요.</p>'}
        </div>
        ${coupons.length ? '<p class="t-hint">쿠폰을 고르셨다면 <strong>계산하실 때 사장님께 말씀해주세요</strong></p>' : ''}
      </section>

      <section class="t-section">
        <div class="t-section-head"><h2>실시간 결제 내역</h2><span>${hasLive ? '사장님 입력 중' : '대기 중'}</span></div>
        <div id="t-live">${liveHTML(live)}</div>
      </section>

      <div class="t-actions">
        <button class="t-reset" data-action="t-reset">초기화 / 다른 손님 등록</button>
      </div>
      <div class="t-timer" id="t-timer">${''}</div>
      <div class="t-timer-bar"><i id="t-bar" style="width:100%"></i></div>
    </main>
  </div>`;
}

function liveHTML(live) {
  if (!live || !(Number(live.price) > 0)) {
    return '<p class="live-wait">사장님이 계산을 입력하면 여기에 바로 표시됩니다.</p>';
  }
  return `<div class="live-card">
    <div class="live-head"><b>${esc(live.menu || '이용 내역')}</b><span class="live-live"><i class="dot"></i>LIVE</span></div>
    <div class="live-row"><span class="k">가격</span><span class="v">${fmt(live.price)}원</span></div>
    <div class="live-row"><span class="k">쿠폰 할인${live.couponTitle ? ` · ${esc(live.couponTitle)}` : ''}</span><span class="v">-${fmt(live.couponDiscount)}원</span></div>
    <div class="live-row"><span class="k">포인트 사용</span><span class="v">-${fmt(live.usePoints)}P</span></div>
    <div class="live-total"><span class="k">결제 금액</span><span class="v">${fmt(live.final)}원</span></div>
    <div class="live-earn">적립 예정 +${fmt(live.earn)}P</div>
  </div>`;
}

function tabletDoneHTML(done, live) {
  return `<div class="tablet-shell">
    ${tabletTopbarHTML()}
    <main class="t-main">
      <div class="t-done">
        <div class="t-avatar">✓</div>
        <h1>결제 완료</h1>
        <p class="sub">${esc(done.name || '')}님 · 이용해 주셔서 감사합니다</p>
        <div class="t-done-grid">
          <div><div class="k">결제 금액</div><div class="v">${fmt(done.final)}<span style="font-size:14px;">원</span></div></div>
          <div><div class="k">적립 포인트</div><div class="v gold">+${fmt(done.earn)}P</div></div>
          <div style="grid-column:span 2;"><div class="k">현재 보유 포인트</div><div class="v">${fmt(done.pointsAfter)}<span style="font-size:14px;">P</span></div></div>
        </div>
        <p class="thanks">다음에 또 모시겠습니다 🌿</p>
      </div>
      <div class="t-timer" id="t-timer">10초 후 처음 화면으로</div>
      <div class="t-timer-bar"><i id="t-bar" style="width:100%"></i></div>
    </main>
  </div>`;
}

/* ------------------------------------------------------------
   6. 실시간 계산 동기화 (오너 → 태블릿)
   ------------------------------------------------------------ */
function scheduleLiveSync() {
  clearTimeout(S.owner.liveTimer);
  S.owner.liveTimer = setTimeout(syncLive, 120);
}

async function syncLive() {
  if (S.owner.screen !== 'detail') return;
  const c = customerOf(S.owner.key);
  if (!c) return;
  const checkin = activeCheckinFor(c.key);
  if (!checkin) {
    if (S.owner.liveSid) { clearLive(S.owner.liveSid); S.owner.liveSid = null; S.owner.liveSig = null; }
    return;
  }
  const sid = checkin.sessionId;
  const calc = calcFor(c);
  if (!calc.price) {
    if (S.owner.liveSid === sid) { clearLive(sid); S.owner.liveSid = null; S.owner.liveSig = null; }
    return;
  }
  const payload = {
    sessionId: sid,
    customerKey: c.key,
    menu: calc.menuName,
    price: calc.price,
    couponTitle: calc.coupon ? calc.coupon.title : '',
    couponDiscount: calc.couponDiscount,
    usePoints: calc.usePoints,
    final: calc.final,
    earn: calc.earn,
    at: Date.now(),
  };
  const sig = JSON.stringify({ ...payload, at: 0 });
  if (sig === S.owner.liveSig && sid === S.owner.liveSid) return;
  S.owner.liveSig = sig;
  S.owner.liveSid = sid;
  try { await store.set(`live/${sid}`, payload); } catch (e) { console.warn(e); }
}

function clearLive(sid) {
  if (!sid) return;
  store.set(`live/${sid}`, null).catch(() => {});
}

/* ------------------------------------------------------------
   7. 오너 동작
   ------------------------------------------------------------ */
async function openCustomer(key) {
    S.owner.screen = 'detail';
    S.owner.key = key;
    S.owner.menuId = null;
    S.owner.price = '';
    S.owner.usePoints = '';
    S.owner.couponId = null;
    S.owner.done = null;
    S.owner.liveSig = null;
    S.owner.weekend = isWeekendDay();
    S.owner.lastCustomerCoupon = null;

    const checkin = activeCheckinFor(key);
    if (checkin && checkin.couponId) {
      const c = customerOf(key);
      const owned = ownedCoupons(c).map((x) => x.id);
      const wanted = owned.includes(checkin.couponId) ? checkin.couponId : null;
      if (wanted) { S.owner.couponId = wanted; S.owner.lastCustomerCoupon = wanted; }
    }
    paint(true);
}

function backToList() {
  if (S.owner.liveSid) { clearLive(S.owner.liveSid); S.owner.liveSid = null; S.owner.liveSig = null; }
  clearTimeout(S.owner.liveTimer);
  S.owner.screen = 'list';
  S.owner.done = null;
  paint(true);
}

async function openSettings() {
  if (S.owner.liveSid) { clearLive(S.owner.liveSid); S.owner.liveSid = null; S.owner.liveSig = null; }
  S.owner.screen = 'settings';
  S.owner.pinEdit = false;
  paint(true);
}

function toast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('show'), 2400);
}

async function completePayment() {
  const c = customerOf(S.owner.key);
  if (!c) return;
  const calc = calcFor(c);
  if (calc.price <= 0) return;

  const now = Date.now();
  const pointsAfter = Math.max(0, (c.points || 0) - calc.usePoints + calc.earn);
  const checkin = activeCheckinFor(c.key);
  const sid = checkin ? checkin.sessionId : null;

  const txId = uid();
  const tx = {
    id: txId,
    customerKey: c.key,
    type: 'payment',
    ts: now,
    title: `결제 · ${calc.menuName || '이용'}`,
    desc: `결제 ${fmt(calc.final)}원 · 적립 +${fmt(calc.earn)}P`
      + (calc.coupon ? ` · 쿠폰 ${fmt(calc.couponDiscount)}원` : '')
      + (calc.usePoints ? ` · 포인트 ${fmt(calc.usePoints)}P` : ''),
    points: calc.earn,
    amount: calc.final,
    price: calc.price,
    couponDiscount: calc.couponDiscount,
    usePoints: calc.usePoints,
    earned: calc.earn,
    menuName: calc.menuName,
    pointsAfter,
  };

  const patch = {
    [`customers/${nodeKey(c.key)}/points`]: pointsAfter,
    [`customers/${nodeKey(c.key)}/updatedAt`]: now,
    [`customers/${nodeKey(c.key)}/lastVisitAt`]: now,
    [`customers/${nodeKey(c.key)}/visits`]: (c.visits || 0) + 1,
    [`customers/${nodeKey(c.key)}/totalSpent`]: (c.totalSpent || 0) + calc.final,
    [`customers/${nodeKey(c.key)}/totalEarned`]: (c.totalEarned || 0) + calc.earn,
    [`transactions/${txId}`]: tx,
  };
  if (calc.coupon) {
    patch[`coupons/${calc.coupon.id}/used`] = true;
    patch[`coupons/${calc.coupon.id}/usedAt`] = now;
  }
  if (sid) {
    patch[`live/${sid}`] = null;
    patch[`done/${sid}`] = {
      name: c.name,
      final: calc.final,
      earn: calc.earn,
      pointsAfter,
      at: now,
      customerKey: c.key,
      menuName: calc.menuName,
    };
    patch[`checkins/${sid}/active`] = false;
  }

  try {
    await store.update(patch);
  } catch (e) {
    console.warn(e);
    toast('저장에 실패했어요. 잠시 후 다시 시도해 주세요.');
    return;
  }

  const message = smsMessage(c.name, calc.final, calc.menuName, calc.earn, pointsAfter);

  S.owner.done = {
    name: c.name,
    phone: c.phone || '',
    final: calc.final,
    earn: calc.earn,
    pointsAfter,
    at: now,
    menuName: calc.menuName,
    message,
    customerKey: c.key,
  };
  S.owner.price = '';
  S.owner.menuId = null;
  S.owner.usePoints = '';
  S.owner.couponId = null;
  S.owner.liveSid = null;
  S.owner.liveSig = null;

  paint(true);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  toast(`결제 완료 · ${fmt(calc.final)}원, ${fmt(calc.earn)}P 적립`);

  // 문자 앱 자동 열기 (모바일). 실패해도 화면의 문자 카드로 보낼 수 있어요.
  setTimeout(() => openSms(c.phone, message), 700);
}

function smsHref(phone, message) {
  const d = digits(phone);
  if (!d) return '';
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return `sms:${d}${isIOS ? '&' : '?'}body=${encodeURIComponent(message)}`;
}

function openSms(phone, message) {
  const href = smsHref(phone, message);
  if (!href) { toast('전화번호가 없어 문자를 열 수 없어요.'); return; }
  try { window.location.href = href; } catch (e) { toast('문자 앱을 열 수 없어요. 문구를 복사해 주세요.'); }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('문구를 복사했어요. 문자에 붙여넣기 해주세요.');
  } catch (e) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('문구를 복사했어요.'); }
    catch (err) { toast('복사가 안 되면 문구를 길게 눌러 선택해 주세요.'); }
    ta.remove();
  }
}

async function grantCoupon(templateId) {
  const c = customerOf(S.owner.key);
  const t = templatesOf()[templateId];
  if (!c || !t) return;
  const now = Date.now();
  const cid = uid();
  const txId = uid();
  try {
    await store.update({
      [`coupons/${cid}`]: {
        id: cid,
        customerKey: c.key,
        title: t.title,
        discount: Number(t.discount) || 0,
        templateId: t.id,
        grantedAt: now,
        used: false,
      },
      [`transactions/${txId}`]: {
        id: txId,
        customerKey: c.key,
        type: 'coupon',
        ts: now,
        title: `${t.title} 발급`,
        desc: `${fmt(t.discount)}원 할인 쿠폰`,
        points: 0,
      },
    });
    toast(`🎟️ ${t.title} ${fmt(t.discount)}원을 드렸어요`);
    paint(true);
  } catch (e) {
    console.warn(e);
    toast('쿠폰 발급에 실패했어요.');
  }
}

async function adjustPoints(sign) {
  const c = customerOf(S.owner.key);
  const input = document.getElementById('adjust');
  const n = Math.abs(Number(digits(input ? input.value : '')) || 0);
  if (!c || !n) { toast('조정할 포인트를 입력해 주세요.'); return; }
  const delta = sign * n;
  const after = Math.max(0, (c.points || 0) + delta);
  if (after === (c.points || 0)) { toast('차감할 포인트가 부족해요.'); return; }
  const now = Date.now();
  const txId = uid();
  try {
    await store.update({
      [`customers/${nodeKey(c.key)}/points`]: after,
      [`customers/${nodeKey(c.key)}/updatedAt`]: now,
      [`transactions/${txId}`]: {
        id: txId,
        customerKey: c.key,
        type: 'adjust',
        ts: now,
        title: delta > 0 ? '포인트 수동 적립' : '포인트 수동 차감',
        desc: `사장님 조정 · 현재 ${fmt(after)}P`,
        points: delta,
        pointsAfter: after,
      },
    });
    toast(`${delta > 0 ? '+' : ''}${fmt(delta)}P 조정했어요`);
    paint(true);
  } catch (e) {
    console.warn(e);
    toast('저장에 실패했어요.');
  }
}

async function savePin(pin) {
  const clean = digits(pin);
  if (clean.length !== 4) { toast('숫자 4자리를 입력해 주세요.'); return; }
  const hash = await sha256(clean);
  await store.update({ 'settings/pinHash': hash, 'settings/pinEnabled': true });
  localStorage.setItem(LS_UNLOCK, hash);
  S.owner.pinEdit = false;
  toast('PIN을 저장했어요. 이 기기에서는 자동으로 열립니다.');
  paint(true);
}

async function tryUnlock() {
  const s = settings();
  const hash = await sha256(S.lock.input);
  const target = s.pinHash || '';
  if (hash === target) {
    localStorage.setItem(LS_UNLOCK, hash);
    S.lock.input = '';
    S.lock.error = false;
    paint(true);
    return;
  }
  if (!target && S.lock.input === '0000') {
    localStorage.setItem(LS_UNLOCK, hash);
    S.lock.input = '';
    paint(true);
    return;
  }
  S.lock.error = true;
  S.lock.input = '';
  paint(true);
  setTimeout(() => { S.lock.error = false; paint(false); }, 900);
}

/* ------------------------------------------------------------
   8. 태블릿 동작
   ------------------------------------------------------------ */
function ensureSession() {
  if (!S.tablet.sessionId) S.tablet.sessionId = uid();
}

function tabletStartTimer(ms, label) {
  clearInterval(S.tablet.timerId);
  S.tablet.deadline = Date.now() + ms;
  S.tablet.timerTotal = ms;
  S.tablet.timerLabel = label;
  S.tablet.timerId = setInterval(tabletTick, 400);
  tabletTick();
}

function tabletTick() {
  const left = Math.max(0, S.tablet.deadline - Date.now());
  const el = document.getElementById('t-timer');
  const bar = document.getElementById('t-bar');
  if (el) el.textContent = `${Math.ceil(left / 1000)}초 후 ${S.tablet.timerLabel}`;
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, (left / (S.tablet.timerTotal || 1)) * 100))}%`;
  if (left <= 0) {
    clearInterval(S.tablet.timerId);
    S.tablet.timerId = null;
    tabletReset();
  }
}

function tabletStopTimer() {
  clearInterval(S.tablet.timerId);
  S.tablet.timerId = null;
}

async function tabletSubmit() {
  ensureSession();
  const nameEl = document.getElementById('t-name');
  const phoneEl = document.getElementById('t-phone');
  const name = (nameEl ? nameEl.value : S.tablet.name).trim();
  const phone = phoneEl ? phoneEl.value : S.tablet.phone;
  const phoneDigits = digits(phone);

  if (!normName(name)) {
    S.tablet.error = '이름을 입력해 주세요.';
    paint(true);
    return;
  }
  if (phoneDigits.length < 10) {
    S.tablet.error = '전화번호를 정확히 입력해 주세요. (예: 010-1234-5678)';
    paint(true);
    return;
  }

  const key = normName(name) + phoneDigits;
  const nk = nodeKey(key);
  const existing = customerOf(key);
  const now = Date.now();
  const sid = S.tablet.sessionId;
  const patch = {};

  let isNew = false;
  if (!existing) {
    isNew = true;
    patch[`customers/${nk}`] = {
      key,
      name: name.trim(),
      phone: fmtPhone(phoneDigits),
      points: 0,
      visits: 0,
      totalSpent: 0,
      totalEarned: 0,
      createdAt: now,
      updatedAt: now,
      lastVisitAt: now,
    };
    const cid = uid();
    patch[`coupons/${cid}`] = {
      id: cid,
      customerKey: key,
      title: SIGNUP_TEMPLATE.title,
      discount: SIGNUP_TEMPLATE.discount,
      templateId: SIGNUP_TEMPLATE.id,
      grantedAt: now,
      used: false,
    };
    const txId = uid();
    patch[`transactions/${txId}`] = {
      id: txId,
      customerKey: key,
      type: 'signup',
      ts: now,
      title: '회원가입 쿠폰 발급',
      desc: `${SIGNUP_TEMPLATE.title} ${fmt(SIGNUP_TEMPLATE.discount)}원`,
      points: 0,
    };
  }

  patch[`checkins/${sid}`] = {
    sessionId: sid,
    customerKey: key,
    name: name.trim(),
    phone: fmtPhone(phoneDigits),
    at: now,
    active: true,
    couponId: '',
  };
  patch[`live/${sid}`] = null;
  patch[`done/${sid}`] = null;

  try {
    await store.update(patch);
  } catch (e) {
    console.warn(e);
    S.tablet.error = '저장에 실패했어요. 잠시 후 다시 시도해 주세요.';
    paint(true);
    return;
  }

  S.tablet.step = 'checkin';
  S.tablet.customerKey = key;
  S.tablet.selectedCouponId = null;
  S.tablet.isNew = isNew;
  S.tablet.error = '';
  S.tablet.name = normName(name);
  S.tablet.phone = fmtPhone(phoneDigits);
  tabletStartTimer(15000, '자동 초기화');
  paint(true);
}

async function tabletToggleCoupon(id) {
  const sid = S.tablet.sessionId;
  const c = customerOf(S.tablet.customerKey);
  if (!sid || !c) return;
  const owned = ownedCoupons(c).map((x) => x.id);
  if (!owned.includes(id)) return;
  const next = S.tablet.selectedCouponId === id ? null : id;
  S.tablet.selectedCouponId = next;
  try {
    await store.set(`checkins/${sid}/couponId`, next || '');
  } catch (e) { console.warn(e); }
  tabletStartTimer(15000, '자동 초기화');
  paint(true);
}

async function tabletReset() {
  const sid = S.tablet.sessionId;
  tabletStopTimer();
  if (sid) {
    try {
      await store.update({ [`checkins/${sid}`]: null, [`live/${sid}`]: null, [`done/${sid}`]: null });
    } catch (e) { console.warn(e); }
  }
  S.tablet.step = 'input';
  S.tablet.customerKey = null;
  S.tablet.selectedCouponId = null;
  S.tablet.name = '';
  S.tablet.phone = '';
  S.tablet.error = '';
  S.tablet.isNew = false;
  S.tablet.sessionId = uid();
  paint(true);
  const el = document.getElementById('t-name');
  if (el) el.focus();
}

/* ------------------------------------------------------------
   9. 이벤트
   ------------------------------------------------------------ */
let pointerHeld = false;

function bindEvents() {
  document.addEventListener('pointerdown', () => { pointerHeld = true; }, true);
  document.addEventListener('pointerup', () => {
    pointerHeld = false;
    if (S.pendingPaint) setTimeout(() => paint(false), 30);
  }, true);
  document.addEventListener('pointercancel', () => {
    pointerHeld = false;
    if (S.pendingPaint) setTimeout(() => paint(false), 30);
  }, true);

  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    // 입력 계열은 input 핸들러에서 처리
    if (['search', 'input-price', 'input-points', 'input-adjust', 't-name', 't-phone', 'toggle-pin', 'import-file'].includes(action)
      && el.tagName !== 'BUTTON') return;

    if (action === 'open-customer') openCustomer(el.dataset.key);
    else if (action === 'back-list') backToList();
    else if (action === 'open-settings') openSettings();
    else if (action === 'lock-now') {
      localStorage.removeItem(LS_UNLOCK);
      S.lock.input = '';
      paint(true);
    }
    else if (action === 'filter') { S.owner.filter = el.dataset.filter; paint(true); }
    else if (action === 'set-day') { S.owner.weekend = el.dataset.weekend === '1'; paint(true); }
    else if (action === 'pick-menu') {
      const id = el.dataset.id;
      if (S.owner.menuId === id) {
        S.owner.menuId = null;
      } else {
        S.owner.menuId = id;
        const m = MENUS.find((x) => x.id === id);
        if (m) S.owner.price = String(priceOf(m, !!S.owner.weekend));
      }
      paint(true);
    }
    else if (action === 'pick-coupon') {
      const id = el.dataset.id;
      S.owner.couponId = S.owner.couponId === id ? null : id;
      S.owner.usePoints = String(calcFor(customerOf(S.owner.key)).usePoints || '');
      paint(true);
    }
    else if (action === 'quick-points') {
      const c = customerOf(S.owner.key);
      if (!c) return;
      const calc = calcFor(c);
      const v = el.dataset.v === 'max' ? calc.cap : Math.min(Number(el.dataset.v) || 0, calc.cap);
      S.owner.usePoints = String(v || '');
      paint(true);
    }
    else if (action === 'clear-points') { S.owner.usePoints = ''; paint(true); }
    else if (action === 'pay') completePayment();
    else if (action === 'dismiss-done') { S.owner.done = null; paint(true); }
    else if (action === 'send-sms') openSms(S.owner.done?.phone, S.owner.done?.message || '');
    else if (action === 'copy-sms') copyText(S.owner.done?.message || '');
    else if (action === 'grant-coupon') grantCoupon(el.dataset.id);
    else if (action === 'adjust') adjustPoints(Number(el.dataset.sign) || 1);
    else if (action === 'save-store-name') {
      const input = document.getElementById('store-name');
      const name = (input ? input.value : '').trim() || '위드';
      await store.set('settings/storeName', name.slice(0, 20));
      toast('가게 이름을 저장했어요');
      paint(true);
    }
    else if (action === 'pin-edit') { S.owner.pinEdit = !S.owner.pinEdit; paint(true); }
    else if (action === 'save-pin') {
      const input = document.getElementById('pin-new');
      await savePin(input ? input.value : '');
    }
    else if (action === 'theme') {
      const t = el.dataset.theme;
      S.theme = t;
      localStorage.setItem(LS_THEME, t);
      document.documentElement.dataset.theme = t;
      paint(true);
    }
    else if (action === 'add-template') {
      const nameEl = document.getElementById('tpl-name');
      const amtEl = document.getElementById('tpl-amt');
      const title = (nameEl ? nameEl.value : '').trim();
      const amt = Number(digits(amtEl ? amtEl.value : '')) || 0;
      if (!title) { S.owner.tplError = '쿠폰 이름을 입력해 주세요.'; paint(true); return; }
      if (amt <= 0) { S.owner.tplError = '할인 금액을 입력해 주세요.'; paint(true); return; }
      const id = 'tpl_' + uid();
      await store.set(`templates/${id}`, { id, title: title.slice(0, 24), discount: amt });
      S.owner.tplError = '';
      toast('쿠폰 종류를 추가했어요');
      paint(true);
    }
    else if (action === 'delete-template') {
      const id = el.dataset.id;
      if (!id) return;
      if (!confirm('이 쿠폰 종류를 삭제할까요? 이미 발급된 쿠폰은 그대로 남습니다.')) return;
      await store.set(`templates/${id}`, null);
      paint(true);
    }
    else if (action === 'open-tablet') {
      location.hash = '#checkin';
    }
    else if (action === 'copy-tablet-link') {
      copyText(location.origin + location.pathname + '#checkin');
    }
    else if (action === 'export') {
      const data = { app: 'with-points', version: APP_VERSION, exportedAt: new Date().toISOString(), data: store.db };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      const d = new Date();
      a.href = URL.createObjectURL(blob);
      a.download = `위드포인트-백업-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      toast('백업 파일을 내려받았어요');
    }
    else if (action === 'import') {
      const f = document.getElementById('import-file');
      if (f) f.click();
    }
    else if (action === 'reset-data') {
      if (!confirm('손님·포인트·쿠폰 기록이 모두 삭제됩니다. 계속할까요?')) return;
      if (!confirm('정말 초기화할까요? 되돌릴 수 없습니다. 먼저 백업을 권장해요.')) return;
      await store.update({
        customers: null, coupons: null, transactions: null, checkins: null, live: null, done: null,
      });
      toast('데이터를 초기화했어요');
      paint(true);
    }
    else if (action === 'pin-key') {
      if (S.lock.input.length >= 4) return;
      S.lock.input += el.dataset.k;
      S.lock.error = false;
      paint(true);
      if (S.lock.input.length === 4) setTimeout(tryUnlock, 120);
    }
    else if (action === 'pin-del') { S.lock.input = S.lock.input.slice(0, -1); paint(true); }
    else if (action === 'pin-clear') { S.lock.input = ''; paint(true); }
    else if (action === 't-submit') tabletSubmit();
    else if (action === 't-coupon') tabletToggleCoupon(el.dataset.id);
    else if (action === 't-reset') tabletReset();
  });

  document.addEventListener('input', (ev) => {
    const el = ev.target;
    const action = el.dataset ? el.dataset.action : null;
    if (!action) return;

    if (action === 'search') {
      S.owner.search = el.value;
      const list = document.getElementById('customer-list');
      if (list) list.innerHTML = listItemsHTML();
      return;
    }
    if (action === 'input-price') {
      S.owner.price = digits(el.value);
      S.owner.menuId = null;
      refreshDetailCalc();
      return;
    }
    if (action === 'input-points') {
      S.owner.usePoints = digits(el.value);
      refreshDetailCalc();
      return;
    }
    if (action === 'input-adjust') { el.value = digits(el.value).slice(0, 9); return; }
    if (action === 't-name') { S.tablet.name = el.value; return; }
    if (action === 't-phone') {
      const formatted = formatPhoneLive(el.value);
      el.value = formatted;
      S.tablet.phone = formatted;
      return;
    }
    if (action === 'toggle-pin') { /* change 이벤트에서 처리 */ }
  });

  document.addEventListener('change', async (ev) => {
    const el = ev.target;
    if (!el || !el.dataset) return;
    if (el.dataset.action === 'toggle-pin') {
      const s = settings();
      if (el.checked) {
        if (!s.pinHash) {
          const hash = await sha256('0000');
          await store.update({ 'settings/pinEnabled': true, 'settings/pinHash': hash });
          localStorage.setItem(LS_UNLOCK, hash);
          toast('PIN 잠금을 켰어요 · 기본 PIN은 0000입니다');
        } else {
          await store.update({ 'settings/pinEnabled': true });
          const hash = await sha256('0000');
          if (s.pinHash === hash) localStorage.setItem(LS_UNLOCK, hash);
          toast('PIN 잠금을 켰어요');
        }
      } else {
        await store.update({ 'settings/pinEnabled': false });
        localStorage.removeItem(LS_UNLOCK);
        toast('PIN 잠금을 껐어요');
      }
      paint(true);
      return;
    }
    if (el.dataset.action === 'import-file') {
      const file = el.files && el.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const data = parsed.data || parsed;
        if (!data || typeof data !== 'object' || !data.customers) {
          toast('백업 파일 형식이 맞지 않아요.');
          return;
        }
        if (!confirm('백업 파일로 현재 데이터를 덮어쓸까요?')) return;
        await store.update({
          customers: data.customers || {},
          coupons: data.coupons || {},
          transactions: data.transactions || {},
          templates: data.templates || {},
          settings: data.settings || {},
        });
        toast('백업을 불러왔어요');
        paint(true);
      } catch (e) {
        console.warn(e);
        toast('파일을 읽지 못했어요.');
      }
      el.value = '';
    }
  });

  document.addEventListener('focusout', () => {
    if (S.pendingPaint) setTimeout(() => paint(false), 60);
  });

  window.addEventListener('hashchange', () => {
    if (isTablet()) {
      ensureSession();
      if (S.tablet.step === 'checkin' && !S.tablet.timerId) tabletStartTimer(15000, '자동 초기화');
    } else {
      tabletStopTimer();
    }
    paint(true);
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && S.view === 'tablet' && S.tablet.step === 'input') {
      ev.preventDefault();
      tabletSubmit();
    }
  });

  // 검색창 지우기 버튼
  document.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-clear-search]')) {
      S.owner.search = '';
      paint(true);
    }
  });
}

function refreshDetailCalc() {
  const c = customerOf(S.owner.key);
  if (!c) return;
  const calc = calcFor(c);

  const receipt = document.getElementById('receipt');
  if (receipt) receipt.innerHTML = receiptHTML(c, calc);

  const cap = document.getElementById('points-cap');
  if (cap) {
    cap.textContent = `최대 ${fmt(calc.cap)} P까지 사용할 수 있어요.`;
    cap.classList.toggle('warn', (Number(S.owner.usePoints) || 0) > calc.cap);
  }

  const payBtn = document.querySelector('[data-action="pay"]');
  if (payBtn) {
    payBtn.disabled = calc.price <= 0;
    payBtn.textContent = `결제 완료 · 적립${calc.price > 0 ? ` (${fmt(calc.final)}원)` : ''}`;
  }

  document.querySelectorAll('[data-action="pick-coupon"]').forEach((el) => {
    el.setAttribute('aria-pressed', String(el.dataset.id === S.owner.couponId));
  });
  document.querySelectorAll('[data-action="pick-menu"]').forEach((el) => {
    el.setAttribute('aria-pressed', String(el.dataset.id === S.owner.menuId));
  });
  document.querySelectorAll('[data-action="quick-points"]').forEach((el) => {
    const v = el.dataset.v === 'max' ? calc.cap : Number(el.dataset.v) || 0;
    el.setAttribute('aria-pressed', String(calc.usePoints > 0 && calc.usePoints === Math.min(v, calc.cap)));
  });

  scheduleLiveSync();
}

/* ------------------------------------------------------------
   10. 시작
   ------------------------------------------------------------ */
function initTheme() {
  const saved = localStorage.getItem(LS_THEME) || 'auto';
  S.theme = saved;
  document.documentElement.dataset.theme = saved;
}

async function ensureDefaults() {
  const s = db().settings;
  if (!s) {
    // 공개 주소이므로 첫 설정부터 잠금을 켜 둡니다 (기본 PIN 0000).
    const hash = await sha256('0000');
    await store.set('settings', { storeName: '위드', pinEnabled: true, pinHash: hash, createdAt: Date.now() });
  }
  if (!db().templates) {
    await store.set(`templates/${SIGNUP_TEMPLATE.id}`, SIGNUP_TEMPLATE);
  }
}

function updateClock() {
  const el = document.getElementById('t-clock');
  if (el) el.textContent = timeStr(Date.now());
}

async function boot() {
  initTheme();
  bindEvents();
  registerSW();
  await store.init();
  store.subscribe(schedulePaint);

  if (isTablet()) ensureSession();

  await ensureDefaults();
  paint(true);

  setInterval(updateClock, 30000);

  // 태블릿에서 완료/실시간 상태 전환
  store.subscribe(() => {
    if (!isTablet() || S.view !== 'tablet') return;
    const sid = S.tablet.sessionId;
    if (!sid) return;
    const done = getPath(store.db, `done/${sid}`);
    if (done && S.tablet.step === 'checkin') {
      S.tablet.step = 'done';
      tabletStartTimer(10000, '처음 화면으로');
      paint(true);
    }
    if (S.tablet.step === 'checkin') {
      const live = getPath(store.db, `live/${sid}`);
      if (live && Number(live.price) > 0) {
        if (!S.tablet.timerId || S.tablet.timerTotal !== 90000) tabletStartTimer(90000, '자동 초기화');
      }
    }
  });
}

function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  const register = () => navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch((e) => console.warn('SW 등록 실패', e));
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}

boot();
