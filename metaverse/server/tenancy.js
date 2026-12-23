// 塾ごとのデータの切りかえ（全国の塾で使うためのしくみ）
//
// 1つのアプリの中で、塾ごとに別のデータベース（入れ物）を使う。
// - 三浦塾（main）は、今までのデータベースをそのまま使う
// - ほかの塾は、塾ごとに別のファイルのデータベースを使う（中身は空から始まる）
// どの塾のデータを使うかは、ログインのときにサーバーが作るセッション（Cookie）だけで決める。
// 画面から送られてくる塾ID・生徒IDは信じない。
//
// しくみ：いま処理している塾を AsyncLocalStorage に入れておき、
// db（データベース）や、入室中の人の一覧などのメモリの中身は、そのときの塾のものに自動で切りかわる。
const { AsyncLocalStorage } = require('node:async_hooks');

const als = new AsyncLocalStorage();
// 三浦塾。今までのデータベース（db.js が開く）を使う
const MAIN = { id: 'main', num: 0, code: 'miura', name: '三浦塾', db: null, locals: new Map() };
const stores = new Map([['main', MAIN]]); // id -> 塾（開いているもの）

// 調べるとき用（TENANT_STRICT=1）：サーバーが動き出したあとに、塾が決まっていない処理があればエラーにする
const STRICT = process.env.TENANT_STRICT === '1';
if (STRICT) Error.stackTraceLimit = 40;
let ready = false;
function current() {
  const s = als.getStore();
  if (s) return s;
  if (STRICT && ready) { const e = new Error('TENANT_STRICT: 塾が決まっていない処理'); console.error(e.stack.split('\n').slice(0, 30).join('\n')); throw e; }
  return MAIN;
}
const isMain = () => current() === MAIN;
function run(store, fn) { return als.run(store || MAIN, fn); }
function get(id) { return stores.get(id) || null; }
function add(store) { store.locals = store.locals || new Map(); stores.set(store.id, store); return store; }
function all() { return [...stores.values()]; }

// 塾ごとに1つずつ持つメモリの中身（Map・Set・オブジェクト）。
// 使う側はふつうの Map と同じように書けて、中身は「いまの塾」のものになる。
function local(name, init) {
  const target = () => {
    const s = current();
    if (!s.locals.has(name)) s.locals.set(name, init());
    return s.locals.get(name);
  };
  return new Proxy({}, {
    get(_, k) { const o = target(); const v = Reflect.get(o, k, o); return typeof v === 'function' ? v.bind(o) : v; },
    set(_, k, v) { return Reflect.set(target(), k, v); },
    has(_, k) { return Reflect.has(target(), k); },
    deleteProperty(_, k) { return Reflect.deleteProperty(target(), k); },
    ownKeys() { return Reflect.ownKeys(target()); },
    getOwnPropertyDescriptor(_, k) { const d = Reflect.getOwnPropertyDescriptor(target(), k); if (d) d.configurable = true; return d; },
  });
}

// 定期の仕事：開いているすべての塾で、1つずつ順番に動かす（1つの塾の失敗で、ほかの塾を止めない）
function eachTenant(fn, label) {
  for (const s of stores.values()) {
    try { als.run(s, fn); } catch (e) { console.error(`${label || '定期の仕事'}に失敗（${s.name}）:`, e && e.message); }
  }
}

// ── Cookie・合いことばに塾の印をつける ──
// 三浦塾は今までのまま（印なし）。ほかの塾は「t<番号>~」を前につける。
const TAG_RE = /^t(\d{1,9})~(.*)$/s;
function tag(value, store = current()) { return store === MAIN ? value : `t${store.num}~${value}`; }
/** @returns {{ store, value }|null} 印のついた値から塾をさがす（知らない塾なら null） */
function untag(raw) {
  const m = TAG_RE.exec(String(raw == null ? '' : raw));
  if (!m) return { store: MAIN, value: raw == null ? '' : String(raw) };
  const s = stores.get('t' + Number(m[1]));
  return s ? { store: s, value: m[2] } : null;
}

// ── Express：すべてのミドルウェア・処理を、req.tenant の塾の中で動かす ──
// （本文の読みこみなどで AsyncLocalStorage がとぎれても、毎回 req.tenant から入りなおす）
function patchExpress() {
  const Layer = require('express/lib/router/layer');
  if (Layer.prototype.__tenantPatched) return;
  const hr = Layer.prototype.handle_request, he = Layer.prototype.handle_error;
  Layer.prototype.handle_request = function (req, res, next) {
    return req && req.tenant ? als.run(req.tenant, () => hr.call(this, req, res, next)) : hr.call(this, req, res, next);
  };
  Layer.prototype.handle_error = function (err, req, res, next) {
    return req && req.tenant ? als.run(req.tenant, () => he.call(this, err, req, res, next)) : he.call(this, err, req, res, next);
  };
  Layer.prototype.__tenantPatched = true;
}

module.exports = { setReady: () => { ready = true; }, MAIN, current, isMain, run, get, add, all, local, eachTenant, tag, untag, patchExpress, _als: als };
