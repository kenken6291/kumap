/**
 * 野生動物 出没・捕獲記録マップ（くまっぷ）バックエンド
 * Google Apps Script (Webアプリ) / Google スプレッドシート / Google Drive / Gemini API
 *
 * 初回のみ: エディタで setup() を実行 → 権限を承認 → ログに表示されたIDを確認
 * デプロイ: 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」
 *           実行ユーザー: 自分 / アクセスできるユーザー: 全員
 */

const APP_VERSION = '1.1.0';
const APP_NAME = 'くまっぷ 野生動物出没・捕獲記録';
const SESSION_DAYS = 14;
const MAX_FAIL = 5;            // 連続失敗でロック
const LOCK_MINUTES = 15;
const HASH_ITER = 300;
const MAX_INLINE_BYTES = 19 * 1024 * 1024; // Gemini inline_data 上限目安

const PROPS = PropertiesService.getScriptProperties();
function prop_(k, d) { const v = PROPS.getProperty(k); return v === null || v === '' ? d : v; }

/* ---------- シート定義 ---------- */
const SHEETS = {
  Users: ['userId', 'email', 'nickname', 'passwordHash', 'salt', 'mustChange', 'failCount', 'lockedUntil', 'status', 'createdAt', 'lastLogin', 'agreedAt'],
  Sessions: ['token', 'userId', 'expiresAt', 'createdAt'],
  Records: ['recordId', 'ownerId', 'type', 'animal', 'animalOther', 'lat', 'lng', 'address', 'placeMemo', 'date', 'time',
    'description', 'aiSummary', 'captureJson', 'mediaJson', 'visibility', 'createdAt', 'updatedAt', 'deleted'],
  Permissions: ['recordId', 'granteeId', 'grantedBy', 'grantedAt'],
  Groups: ['groupId', 'ownerId', 'name', 'memberIdsJson', 'createdAt', 'updatedAt'],
  Logs: ['at', 'userId', 'action', 'detail']
};

/* ========== 初期設定 ========== */
function setup() {
  let ssId = prop_('SPREADSHEET_ID', '');
  let ss;
  if (ssId) {
    ss = SpreadsheetApp.openById(ssId);
  } else {
    try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
    if (!ss) ss = SpreadsheetApp.create('くまっぷDB');
    PROPS.setProperty('SPREADSHEET_ID', ss.getId());
  }
  Object.keys(SHEETS).forEach(n => sheet_(n, ss));
  const def = ss.getSheetByName('シート1') || ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);

  let folderId = prop_('DRIVE_FOLDER_ID', '');
  if (!folderId) {
    const f = DriveApp.createFolder('くまっぷ_メディア');
    folderId = f.getId();
    PROPS.setProperty('DRIVE_FOLDER_ID', folderId);
  }
  Logger.log('SPREADSHEET_ID = ' + ss.getId());
  Logger.log('DRIVE_FOLDER_ID = ' + folderId);
  Logger.log('APP_URL（任意）をスクリプトプロパティに設定すると、メール本文にアプリURLが入ります。');
}

/* ========== HTTP エントリ ========== */
function doGet(e) {
  return json_({ ok: true, app: APP_NAME, version: APP_VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  let req = {};
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: '不正なリクエストです' });
  }
  const action = String(req.action || '');
  try {
    const fn = ROUTES[action];
    if (!fn) throw new Error('不明なアクション: ' + action);
    const result = fn(req) || {};
    result.ok = true;
    result.version = APP_VERSION;
    return json_(result);
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err), version: APP_VERSION });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

const ROUTES = {
  ping: () => ({ pong: true }),
  register: register_,
  login: login_,
  logout: logout_,
  me: me_,
  changePassword: changePassword_,
  forgotPassword: forgotPassword_,
  updateProfile: updateProfile_,
  listRecords: listRecords_,
  getRecord: getRecord_,
  saveRecord: saveRecord_,
  deleteRecord: deleteRecord_,
  uploadMedia: uploadMedia_,
  getMedia: getMedia_,
  setVisibility: setVisibility_,
  searchUser: searchUser_,
  getUsers: getUsers_,
  listGroups: listGroups_,
  saveGroup: saveGroup_,
  deleteGroup: deleteGroup_,
  gemini: gemini_,
  tts: tts_
};

/* ========== シート・行ヘルパー ========== */
let SS_CACHE = null;
function ss_() {
  if (SS_CACHE) return SS_CACHE;
  const id = prop_('SPREADSHEET_ID', '');
  if (!id) throw new Error('サーバー未設定です（setup()を実行してください）');
  SS_CACHE = SpreadsheetApp.openById(id);
  return SS_CACHE;
}
function sheet_(name, ss) {
  ss = ss || ss_();
  let sh = ss.getSheetByName(name);
  const headers = SHEETS[name];
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < headers.length) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  }
  // 文字列として扱う（先頭0や日付の自動変換を防ぐ）
  return sh;
}
function readAll_(name) {
  const sh = sheet_(name);
  const last = sh.getLastRow();
  const headers = SHEETS[name];
  if (last < 2) return [];
  const values = sh.getRange(2, 1, last - 1, headers.length).getDisplayValues();
  return values.map((r, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => o[h] = r[j]);
    return o;
  });
}
function append_(name, obj) {
  const sh = sheet_(name);
  const headers = SHEETS[name];
  const row = headers.map(h => obj[h] === undefined || obj[h] === null ? '' : String(obj[h]));
  sh.appendRow(row);
  const r = sh.getLastRow();
  sh.getRange(r, 1, 1, headers.length).setNumberFormat('@').setValues([row]);
  return r;
}
function update_(name, rowNum, obj) {
  const sh = sheet_(name);
  const headers = SHEETS[name];
  const row = headers.map(h => obj[h] === undefined || obj[h] === null ? '' : String(obj[h]));
  sh.getRange(rowNum, 1, 1, headers.length).setNumberFormat('@').setValues([row]);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function log_(userId, action, detail) {
  try { append_('Logs', { at: now_(), userId: userId || '', action, detail: String(detail || '').slice(0, 300) }); } catch (e) { }
}
function now_() { return new Date().toISOString(); }
function uid_(prefix) { return (prefix || '') + Utilities.getUuid().replace(/-/g, '').slice(0, 16); }

/* ========== 暗号ユーティリティ ========== */
function hex_(bytes) { return bytes.map(b => ('0' + (b & 0xff).toString(16)).slice(-2)).join(''); }
function hash_(pw, salt) {
  let h = salt + ':' + pw;
  for (let i = 0; i < HASH_ITER; i++) {
    h = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + ':' + salt, Utilities.Charset.UTF_8));
  }
  return h;
}
function tempPassword_() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Math.random() + Date.now());
  let s = '';
  for (let i = 0; i < 10; i++) s += chars[(bytes[i] & 0xff) % chars.length];
  return s;
}
function normEmail_(e) { return String(e || '').trim().toLowerCase(); }
function validEmail_(e) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e); }
function validPassword_(p) {
  return typeof p === 'string' && p.length >= 8 && /[A-Za-z]/.test(p) && /[0-9]/.test(p);
}

/* ========== 認証 ========== */
function findUserByEmail_(email) { return readAll_('Users').find(u => u.email === email) || null; }
function findUserById_(id) { return readAll_('Users').find(u => u.userId === id) || null; }
function publicUser_(u) {
  return { userId: u.userId, email: u.email, nickname: u.nickname, mustChange: u.mustChange === 'TRUE' };
}

function auth_(req) {
  const token = String(req.token || '');
  if (!token) throw new Error('ログインが必要です');
  const cache = CacheService.getScriptCache();
  let userId = cache.get('s_' + token);
  if (!userId) {
    const s = readAll_('Sessions').find(x => x.token === token);
    if (!s || new Date(s.expiresAt) < new Date()) throw new Error('セッションの有効期限が切れました。再ログインしてください');
    userId = s.userId;
    cache.put('s_' + token, userId, 21600);
  }
  const u = findUserById_(userId);
  if (!u || u.status === 'disabled') throw new Error('アカウントが無効です');
  return u;
}
function authReady_(req) {
  const u = auth_(req);
  if (u.mustChange === 'TRUE') throw new Error('パスワード変更が必要です');
  return u;
}

function sendMail_(to, subject, body) {
  try {
    MailApp.sendEmail({ to, subject: '【くまっぷ】' + subject, body, name: 'くまっぷ' });
    return true;
  } catch (e) {
    log_('', 'mailError', e.message);
    return false;
  }
}

function register_(req) {
  const email = normEmail_(req.email);
  const nickname = String(req.nickname || '').trim().slice(0, 30);
  const ag = req.agreements || {};
  if (!(ag.notice && ag.disclaimer && ag.selfResponsibility && ag.betweenParties)) {
    throw new Error('すべての規約への同意が必要です');
  }
  if (!validEmail_(email)) throw new Error('メールアドレスの形式が正しくありません');
  if (!nickname) throw new Error('ニックネームを入力してください');
  return withLock_(() => {
    if (findUserByEmail_(email)) throw new Error('このメールアドレスは登録済みです');
    const temp = tempPassword_();
    const salt = uid_('');
    const userId = 'U' + Utilities.getUuid().replace(/-/g, '').slice(0, 8).toUpperCase();
    append_('Users', {
      userId, email, nickname, passwordHash: hash_(temp, salt), salt, mustChange: 'TRUE',
      failCount: '0', lockedUntil: '', status: 'active', createdAt: now_(), lastLogin: '', agreedAt: now_()
    });
    const appUrl = prop_('APP_URL', '');
    const mailed = sendMail_(email, '仮パスワードのお知らせ',
      nickname + ' 様\n\nくまっぷへのご登録ありがとうございます。\n\n' +
      'ユーザーID: ' + userId + '\n仮パスワード: ' + temp + '\n\n' +
      '初回ログイン時にパスワードの変更が必要です。\n' + (appUrl ? 'アプリ: ' + appUrl + '\n' : '') +
      '\n※このメールに心当たりがない場合は破棄してください。');
    log_(userId, 'register', email);
    return { userId, tempPassword: temp, mailed };
  });
}

function login_(req) {
  const email = normEmail_(req.email);
  const pw = String(req.password || '');
  return withLock_(() => {
    const u = findUserByEmail_(email);
    if (!u) throw new Error('メールアドレスまたはパスワードが違います');
    if (u.status === 'disabled') throw new Error('このアカウントは利用停止中です');
    if (u.lockedUntil && new Date(u.lockedUntil) > new Date()) {
      throw new Error('ログイン失敗が続いたため一時ロック中です。しばらくしてから再試行してください');
    }
    if (hash_(pw, u.salt) !== u.passwordHash) {
      const fc = Number(u.failCount || 0) + 1;
      u.failCount = String(fc);
      if (fc >= MAX_FAIL) { u.lockedUntil = new Date(Date.now() + LOCK_MINUTES * 60000).toISOString(); u.failCount = '0'; }
      update_('Users', u._row, u);
      throw new Error('メールアドレスまたはパスワードが違います');
    }
    u.failCount = '0'; u.lockedUntil = ''; u.lastLogin = now_();
    update_('Users', u._row, u);
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    append_('Sessions', { token, userId: u.userId, expiresAt: new Date(Date.now() + SESSION_DAYS * 86400000).toISOString(), createdAt: now_() });
    CacheService.getScriptCache().put('s_' + token, u.userId, 21600);
    cleanupSessions_();
    return { token, user: publicUser_(u) };
  });
}

function cleanupSessions_() {
  if (Math.random() > 0.1) return;
  const sh = sheet_('Sessions');
  const rows = readAll_('Sessions');
  const nowD = new Date();
  for (let i = rows.length - 1; i >= 0; i--) {
    if (new Date(rows[i].expiresAt) < nowD) sh.deleteRow(rows[i]._row);
  }
}

function logout_(req) {
  const token = String(req.token || '');
  if (!token) return {};
  CacheService.getScriptCache().remove('s_' + token);
  withLock_(() => {
    const s = readAll_('Sessions').find(x => x.token === token);
    if (s) sheet_('Sessions').deleteRow(s._row);
  });
  return {};
}

function me_(req) { return { user: publicUser_(auth_(req)) }; }

function changePassword_(req) {
  const u = auth_(req);
  const cur = String(req.currentPassword || '');
  const next = String(req.newPassword || '');
  if (hash_(cur, u.salt) !== u.passwordHash) throw new Error('現在のパスワードが違います');
  if (!validPassword_(next)) throw new Error('新しいパスワードは8文字以上で英字と数字を含めてください');
  if (cur === next) throw new Error('現在と異なるパスワードを設定してください');
  return withLock_(() => {
    const fresh = findUserById_(u.userId);
    fresh.salt = uid_('');
    fresh.passwordHash = hash_(next, fresh.salt);
    fresh.mustChange = 'FALSE';
    update_('Users', fresh._row, fresh);
    log_(u.userId, 'changePassword', '');
    return { user: publicUser_(fresh) };
  });
}

function forgotPassword_(req) {
  const email = normEmail_(req.email);
  // 登録有無は応答で区別しない（アカウント列挙対策）
  withLock_(() => {
    const u = findUserByEmail_(email);
    if (!u || u.status === 'disabled') return;
    const temp = tempPassword_();
    u.salt = uid_('');
    u.passwordHash = hash_(temp, u.salt);
    u.mustChange = 'TRUE';
    u.failCount = '0'; u.lockedUntil = '';
    update_('Users', u._row, u);
    sendMail_(email, 'パスワード再発行のお知らせ',
      u.nickname + ' 様\n\n新しい仮パスワードを発行しました。\n\n仮パスワード: ' + temp +
      '\n\n次回ログイン時にパスワードの変更が必要です。\n※心当たりがない場合は、このメールの仮パスワードでログインしてパスワードを変更してください。');
    log_(u.userId, 'forgotPassword', '');
  });
  return { message: '登録されているメールアドレスであれば、仮パスワードを送信しました' };
}

function updateProfile_(req) {
  const u = authReady_(req);
  const nickname = String(req.nickname || '').trim().slice(0, 30);
  if (!nickname) throw new Error('ニックネームを入力してください');
  return withLock_(() => {
    const fresh = findUserById_(u.userId);
    fresh.nickname = nickname;
    update_('Users', fresh._row, fresh);
    return { user: publicUser_(fresh) };
  });
}

/* ========== 記録 CRUD・権限 ========== */
function permsFor_(recordId, all) {
  return (all || readAll_('Permissions')).filter(p => p.recordId === recordId).map(p => p.granteeId);
}
const VISIBILITIES = ['private', 'shared', 'members', 'public'];
/** 公開範囲の判定
 *  private: 本人のみ / shared: 指定会員 / members: ログイン会員全員 / public: 未登録者を含む全員 */
function canView_(rec, userId, perms) {
  if (rec.deleted === 'TRUE') return false;
  if (rec.visibility === 'public') return true;
  if (!userId) return false;
  if (rec.ownerId === userId) return true;
  if (rec.visibility === 'members') return true;
  if (rec.visibility !== 'shared') return false;
  return perms.some(p => p.recordId === rec.recordId && p.granteeId === userId);
}
/** トークンがあれば会員として認証、無ければゲスト（null） */
function optUser_(req) {
  if (!req.token) return null;
  return authReady_(req);
}
function toClient_(rec, userId, perms, nameMap) {
  const isOwner = !!userId && rec.ownerId === userId;
  return {
    recordId: rec.recordId, ownerId: rec.ownerId, ownerName: nameMap[rec.ownerId] || '', isOwner,
    type: rec.type, animal: rec.animal, animalOther: rec.animalOther,
    lat: Number(rec.lat), lng: Number(rec.lng), address: rec.address, placeMemo: rec.placeMemo,
    date: rec.date, time: rec.time, description: rec.description, aiSummary: rec.aiSummary,
    capture: safeJson_(rec.captureJson, {}), media: safeJson_(rec.mediaJson, []),
    visibility: rec.visibility || 'private',
    grantees: isOwner ? perms.filter(p => p.recordId === rec.recordId).map(p => p.granteeId) : [],
    createdAt: rec.createdAt, updatedAt: rec.updatedAt
  };
}
function safeJson_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function nameMap_() {
  const m = {};
  readAll_('Users').forEach(u => m[u.userId] = u.nickname);
  return m;
}

function listRecords_(req) {
  const u = optUser_(req);
  const uid = u ? u.userId : null;
  const perms = readAll_('Permissions');
  const names = nameMap_();
  const scope = req.scope || 'all';
  let recs = readAll_('Records').filter(r => canView_(r, uid, perms));
  if (scope === 'mine' && uid) recs = recs.filter(r => r.ownerId === uid);
  if (req.from) recs = recs.filter(r => r.date >= req.from);
  if (req.to) recs = recs.filter(r => r.date <= req.to);
  recs.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  if (!uid) recs = recs.slice(0, 1000); // ゲストは上限あり
  return { records: recs.map(r => toClient_(r, uid, perms, names)), guest: !uid };
}

function getRecord_(req) {
  const u = optUser_(req);
  const uid = u ? u.userId : null;
  const perms = readAll_('Permissions');
  const rec = readAll_('Records').find(r => r.recordId === req.recordId);
  if (!rec || !canView_(rec, uid, perms)) {
    throw new Error(uid ? '記録が見つからないか、閲覧権限がありません' : 'この記録を見るにはログインが必要です');
  }
  return { record: toClient_(rec, uid, perms, nameMap_()), guest: !uid };
}

const TYPES = ['sighting', 'trace', 'capture'];
function saveRecord_(req) {
  const u = authReady_(req);
  const r = req.record || {};
  if (TYPES.indexOf(r.type) < 0) throw new Error('記録種別が不正です');
  const lat = Number(r.lat), lng = Number(r.lng);
  if (!isFinite(lat) || !isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new Error('位置情報が不正です');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.date || ''))) throw new Error('発生日を入力してください');
  const media = (Array.isArray(r.media) ? r.media : []).slice(0, 10).map(m => ({
    fileId: String(m.fileId || ''), name: String(m.name || '').slice(0, 100), mimeType: String(m.mimeType || '')
  })).filter(m => m.fileId);
  // 添付ファイルの所有者確認
  media.forEach(m => {
    const f = DriveApp.getFileById(m.fileId);
    if (f.getDescription() !== 'owner:' + u.userId) {
      // 既存記録に元々含まれていたファイルなら許可
      if (!r.recordId) throw new Error('添付ファイルの権限がありません');
    }
  });
  const capture = r.type === 'capture' ? {
    datetime: String(r.capture && r.capture.datetime || ''),
    size: String(r.capture && r.capture.size || '').slice(0, 100),
    weight: String(r.capture && r.capture.weight || '').slice(0, 50),
    sex: String(r.capture && r.capture.sex || ''),
    treatment: String(r.capture && r.capture.treatment || '').slice(0, 200),
    permit: String(r.capture && r.capture.permit || '').slice(0, 200),
    division: String(r.capture && r.capture.division || '').slice(0, 100)
  } : {};
  return withLock_(() => {
    const base = {
      type: r.type, animal: String(r.animal || '').slice(0, 30), animalOther: String(r.animalOther || '').slice(0, 50),
      lat: lat.toFixed(6), lng: lng.toFixed(6), address: String(r.address || '').slice(0, 200),
      placeMemo: String(r.placeMemo || '').slice(0, 300), date: r.date, time: String(r.time || '').slice(0, 5),
      description: String(r.description || '').slice(0, 3000), aiSummary: String(r.aiSummary || '').slice(0, 3000),
      captureJson: JSON.stringify(capture), mediaJson: JSON.stringify(media), updatedAt: now_()
    };
    let rec;
    if (r.recordId) {
      rec = readAll_('Records').find(x => x.recordId === r.recordId && x.deleted !== 'TRUE');
      if (!rec) throw new Error('記録が見つかりません');
      if (rec.ownerId !== u.userId) throw new Error('編集権限がありません');
      const oldIds = safeJson_(rec.mediaJson, []).map(m => m.fileId);
      media.forEach(m => {
        const f = DriveApp.getFileById(m.fileId);
        if (oldIds.indexOf(m.fileId) < 0 && f.getDescription() !== 'owner:' + u.userId) throw new Error('添付ファイルの権限がありません');
      });
      // 削除された添付はゴミ箱へ
      oldIds.filter(id => !media.some(m => m.fileId === id)).forEach(id => { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) { } });
      Object.assign(rec, base);
      update_('Records', rec._row, rec);
    } else {
      rec = Object.assign({
        recordId: 'R' + Utilities.getUuid().replace(/-/g, '').slice(0, 12), ownerId: u.userId,
        visibility: 'private', createdAt: now_(), deleted: 'FALSE'
      }, base);
      append_('Records', rec);
    }
    log_(u.userId, 'saveRecord', rec.recordId);
    const perms = readAll_('Permissions');
    return { record: toClient_(rec, u.userId, perms, nameMap_()) };
  });
}

function deleteRecord_(req) {
  const u = authReady_(req);
  return withLock_(() => {
    const rec = readAll_('Records').find(x => x.recordId === req.recordId && x.deleted !== 'TRUE');
    if (!rec) throw new Error('記録が見つかりません');
    if (rec.ownerId !== u.userId) throw new Error('削除権限がありません');
    rec.deleted = 'TRUE'; rec.updatedAt = now_();
    update_('Records', rec._row, rec);
    safeJson_(rec.mediaJson, []).forEach(m => { try { DriveApp.getFileById(m.fileId).setTrashed(true); } catch (e) { } });
    const sh = sheet_('Permissions');
    const ps = readAll_('Permissions');
    for (let i = ps.length - 1; i >= 0; i--) if (ps[i].recordId === rec.recordId) sh.deleteRow(ps[i]._row);
    log_(u.userId, 'deleteRecord', rec.recordId);
    return {};
  });
}

function setVisibility_(req) {
  const u = authReady_(req);
  const vis = VISIBILITIES.indexOf(req.visibility) >= 0 ? req.visibility : 'private';
  const users = readAll_('Users');
  const ids = Array.from(new Set((req.granteeIds || []).map(String)))
    .filter(id => id !== u.userId && users.some(x => x.userId === id && x.status !== 'disabled')).slice(0, 100);
  return withLock_(() => {
    const rec = readAll_('Records').find(x => x.recordId === req.recordId && x.deleted !== 'TRUE');
    if (!rec) throw new Error('記録が見つかりません');
    if (rec.ownerId !== u.userId) throw new Error('権限がありません');
    rec.visibility = vis; rec.updatedAt = now_();
    update_('Records', rec._row, rec);
    const sh = sheet_('Permissions');
    const ps = readAll_('Permissions');
    for (let i = ps.length - 1; i >= 0; i--) if (ps[i].recordId === rec.recordId) sh.deleteRow(ps[i]._row);
    ids.forEach(id => append_('Permissions', { recordId: rec.recordId, granteeId: id, grantedBy: u.userId, grantedAt: now_() }));
    log_(u.userId, 'setVisibility', rec.recordId + ':' + vis + ':' + ids.length);
    return { recordId: rec.recordId, visibility: vis, grantees: ids };
  });
}

/* ========== 会員検索・グループ ========== */
function searchUser_(req) {
  const u = authReady_(req);
  const q = String(req.query || '').trim();
  if (!q) return { users: [] };
  const qe = q.toLowerCase();
  // 完全一致のみ（会員一覧の流出防止）
  const hit = readAll_('Users').filter(x => x.status !== 'disabled' && x.userId !== u.userId &&
    (x.email === qe || x.userId.toUpperCase() === q.toUpperCase()));
  return { users: hit.map(x => ({ userId: x.userId, nickname: x.nickname })) };
}
function getUsers_(req) {
  authReady_(req);
  const ids = (req.userIds || []).map(String).slice(0, 200);
  const users = readAll_('Users').filter(x => ids.indexOf(x.userId) >= 0);
  return { users: users.map(x => ({ userId: x.userId, nickname: x.nickname })) };
}
function listGroups_(req) {
  const u = authReady_(req);
  const names = nameMap_();
  const gs = readAll_('Groups').filter(g => g.ownerId === u.userId).map(g => {
    const ids = safeJson_(g.memberIdsJson, []);
    return { groupId: g.groupId, name: g.name, members: ids.map(id => ({ userId: id, nickname: names[id] || '(退会済み)' })) };
  });
  return { groups: gs };
}
function saveGroup_(req) {
  const u = authReady_(req);
  const name = String(req.name || '').trim().slice(0, 30);
  if (!name) throw new Error('グループ名を入力してください');
  const users = readAll_('Users');
  const ids = Array.from(new Set((req.memberIds || []).map(String)))
    .filter(id => id !== u.userId && users.some(x => x.userId === id)).slice(0, 100);
  return withLock_(() => {
    if (req.groupId) {
      const g = readAll_('Groups').find(x => x.groupId === req.groupId && x.ownerId === u.userId);
      if (!g) throw new Error('グループが見つかりません');
      g.name = name; g.memberIdsJson = JSON.stringify(ids); g.updatedAt = now_();
      update_('Groups', g._row, g);
      return { groupId: g.groupId };
    }
    const groupId = uid_('G');
    append_('Groups', { groupId, ownerId: u.userId, name, memberIdsJson: JSON.stringify(ids), createdAt: now_(), updatedAt: now_() });
    return { groupId };
  });
}
function deleteGroup_(req) {
  const u = authReady_(req);
  return withLock_(() => {
    const g = readAll_('Groups').find(x => x.groupId === req.groupId && x.ownerId === u.userId);
    if (g) sheet_('Groups').deleteRow(g._row);
    return {};
  });
}

/* ========== Google Drive メディア ========== */
function folder_() {
  const id = prop_('DRIVE_FOLDER_ID', '');
  if (!id) throw new Error('DRIVE_FOLDER_ID が未設定です');
  return DriveApp.getFolderById(id);
}
function userFolder_(userId) {
  const root = folder_();
  const it = root.getFoldersByName(userId);
  return it.hasNext() ? it.next() : root.createFolder(userId);
}
const ALLOWED_MIME = /^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|3gpp|x-m4v))$/;

function uploadMedia_(req) {
  const u = authReady_(req);
  const mime = String(req.mimeType || '');
  if (!ALLOWED_MIME.test(mime)) throw new Error('対応していないファイル形式です: ' + mime);
  const b64 = String(req.base64 || '').replace(/^data:[^,]+,/, '');
  const bytes = Utilities.base64Decode(b64);
  if (bytes.length > 30 * 1024 * 1024) throw new Error('ファイルサイズが大きすぎます（30MBまで）');
  const name = (String(req.name || 'media').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80)) || 'media';
  const blob = Utilities.newBlob(bytes, mime, Date.now() + '_' + name);
  const f = userFolder_(u.userId).createFile(blob);
  f.setDescription('owner:' + u.userId);
  // 共有はしない（非公開のまま）。閲覧は getMedia で権限確認して配信
  log_(u.userId, 'uploadMedia', f.getId());
  return { media: { fileId: f.getId(), name, mimeType: mime, size: bytes.length } };
}

function canAccessFile_(fileId, userId) {
  const f = DriveApp.getFileById(fileId);
  if (userId && f.getDescription() === 'owner:' + userId) return f;
  const perms = readAll_('Permissions');
  const ok = readAll_('Records').some(r => r.mediaJson.indexOf(fileId) >= 0 &&
    safeJson_(r.mediaJson, []).some(m => m.fileId === fileId) && canView_(r, userId, perms));
  if (!ok) throw new Error('このファイルの閲覧権限がありません');
  return f;
}

function getMedia_(req) {
  const u = optUser_(req);
  const f = canAccessFile_(String(req.fileId || ''), u ? u.userId : null);
  const blob = f.getBlob();
  if (req.thumb && /^image\//.test(blob.getContentType())) {
    try {
      const t = f.getThumbnail();
      if (t) return { mimeType: t.getContentType(), base64: Utilities.base64Encode(t.getBytes()) };
    } catch (e) { }
  }
  return { mimeType: blob.getContentType(), name: f.getName(), base64: Utilities.base64Encode(blob.getBytes()) };
}

/* ========== Gemini プロキシ（キー自動フォールバック） ========== */
function keyList_(req) {
  const list = [];
  const client = Array.isArray(req.keys) ? req.keys : [];
  for (let i = 0; i < 3; i++) {
    const k = String(client[i] || '').trim();
    if (k) list.push({ priority: i + 1, key: k, source: 'client' });
  }
  if (!list.length) {
    for (let i = 1; i <= 3; i++) {
      const k = prop_('GEMINI_API_KEY_' + i, i === 1 ? prop_('GEMINI_API_KEY', '') : '');
      if (k) list.push({ priority: i, key: k, source: 'server' });
    }
  }
  if (!list.length) throw new Error('Gemini APIキーが設定されていません（設定画面で登録してください）');
  return list;
}

function callGemini_(req, model, body) {
  const keys = keyList_(req);
  const errors = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    let res;
    try {
      res = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-goog-api-key': k.key }, payload: JSON.stringify(body)
      });
    } catch (e) {
      errors.push('第' + k.priority + '優先: 通信エラー');
      continue;
    }
    const code = res.getResponseCode();
    const text = res.getContentText();
    if (code === 200) {
      return { json: JSON.parse(text), keyPriority: k.priority, keySource: k.source, fallbackErrors: errors };
    }
    let msg = '';
    try { msg = JSON.parse(text).error.message; } catch (e) { msg = text.slice(0, 200); }
    errors.push('第' + k.priority + '優先: ' + code + ' ' + msg.slice(0, 120));
    // キー起因・混雑起因のエラーは次のキーへ。それ以外（リクエスト内容の誤り）は即終了
    const keyIssue = code === 429 || code === 401 || code === 403 || code >= 500 ||
      (code === 400 && /api key|API_KEY|expired|invalid.*key/i.test(msg));
    if (!keyIssue) throw new Error('Geminiリクエストエラー(' + code + '): ' + msg);
  }
  throw new Error('すべてのAPIキーで失敗しました → ' + errors.join(' / '));
}

function thinkingConfig_(model, level, budget) {
  if (/tts|image|live/i.test(model)) return null;
  const lv = ['low', 'mid', 'high'].indexOf(level) >= 0 ? level : 'mid';
  if (/^gemini-2\.5/.test(model)) {
    const b = Number(budget) > 0 ? Number(budget) : { low: 1024, mid: 8192, high: 24576 }[lv];
    return { thinkingBudget: b };
  }
  if (/^gemini-[3-9]/.test(model)) {
    return { thinkingLevel: { low: 'low', mid: 'medium', high: 'high' }[lv] };
  }
  return null;
}

function gemini_(req) {
  const u = authReady_(req);
  const model = String(req.model || '').trim();
  if (!/^[a-z0-9.\-]+$/i.test(model)) throw new Error('モデルIDが不正です');
  const parts = [];
  // Drive上のファイル（自分 or 閲覧権限あり）を解析対象に
  (req.fileIds || []).slice(0, 4).forEach(id => {
    const f = canAccessFile_(String(id), u.userId);
    const blob = f.getBlob();
    if (blob.getBytes().length > MAX_INLINE_BYTES) throw new Error('解析するファイルが大きすぎます（約19MBまで）');
    parts.push({ inline_data: { mime_type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) } });
  });
  (req.inline || []).slice(0, 4).forEach(m => {
    parts.push({ inline_data: { mime_type: String(m.mimeType), data: String(m.base64).replace(/^data:[^,]+,/, '') } });
  });
  parts.push({ text: String(req.prompt || '').slice(0, 20000) });
  const body = { contents: [{ role: 'user', parts }], generationConfig: { temperature: req.temperature != null ? Number(req.temperature) : 0.6 } };
  if (req.systemPrompt) body.systemInstruction = { parts: [{ text: String(req.systemPrompt).slice(0, 8000) }] };
  if (req.json) body.generationConfig.responseMimeType = 'application/json';
  const tc = thinkingConfig_(model, req.thinking, req.thinkingBudget);
  if (tc) body.generationConfig.thinkingConfig = tc;

  let r;
  try {
    r = callGemini_(req, model, body);
  } catch (e) {
    // thinkingConfig 非対応モデルの場合は外して再試行
    if (tc && /thinking/i.test(e.message)) {
      delete body.generationConfig.thinkingConfig;
      r = callGemini_(req, model, body);
    } else throw e;
  }
  const cand = (r.json.candidates || [])[0];
  const text = cand && cand.content && cand.content.parts ? cand.content.parts.filter(p => p.text && !p.thought).map(p => p.text).join('') : '';
  if (!text) throw new Error('AIの応答が空でした' + (cand && cand.finishReason ? '（' + cand.finishReason + '）' : ''));
  log_(u.userId, 'gemini', model + ' key#' + r.keyPriority);
  return { text, model, keyPriority: r.keyPriority, keySource: r.keySource, fallbackErrors: r.fallbackErrors, usage: r.json.usageMetadata || null };
}

function tts_(req) {
  const u = authReady_(req);
  const model = String(req.model || 'gemini-3.8-flash-tts').trim();
  if (!/^[a-z0-9.\-]+$/i.test(model)) throw new Error('モデルIDが不正です');
  const text = cleanNarration_(String(req.text || '')).slice(0, 4000);
  if (!text) throw new Error('読み上げるテキストがありません');
  const voice = String(req.voice || 'Kore').replace(/[^A-Za-z]/g, '');
  const body = {
    contents: [{ parts: [{ text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } }
    }
  };
  const r = callGemini_(req, model, body);
  const cand = (r.json.candidates || [])[0];
  const part = cand && cand.content && cand.content.parts && cand.content.parts.find(p => p.inlineData || p.inline_data);
  const inline = part && (part.inlineData || part.inline_data);
  if (!inline) throw new Error('音声データを取得できませんでした');
  log_(u.userId, 'tts', model + ' key#' + r.keyPriority);
  return { audioBase64: inline.data, mimeType: inline.mimeType || inline.mime_type || 'audio/L16;rate=24000', model, keyPriority: r.keyPriority, keySource: r.keySource, fallbackErrors: r.fallbackErrors };
}

/** メタ発言・前置きを除去（フロントと同等のサーバー側二重フィルタ） */
function cleanNarration_(s) {
  let t = String(s || '').replace(/\r/g, '');
  t = t.replace(/```[\s\S]*?```/g, '');
  t = t.replace(/^[\s　]*(はい|承知(いた)?しました|かしこまりました|了解(です|しました)?|わかりました|OK)[、。！!\s　]*/i, '');
  const metaLine = /(ナレーション|読み上げ(用|原稿)?|原稿|以下|台本|スクリプト|音声).{0,20}(作成|生成|用意|示し|します|しました|です|になります)|読み上げてください|と読み上げ|で読んで|ナレーション[:：]|^#+\s|^(タイトル|見出し)[:：]/;
  t = t.split('\n').filter(line => !metaLine.test(line.trim())).join('\n');
  t = t.replace(/[*_#>`]/g, '').replace(/^\s*[-・●]\s*/gm, '');
  t = t.replace(/[（(][^）)]*(読み上げ|間を|ポーズ|声|トーン|BGM|効果音)[^）)]*[）)]/g, '');
  t = t.replace(/^[「『"]|[」』"]$/g, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}
