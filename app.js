/* =========================================================
 * くまっぷ 野生動物 出没・捕獲記録マップ  app.js
 * ========================================================= */
(() => {
'use strict';

const CFG = window.APP_CONFIG;
const LS_SETTINGS = 'kumap_settings_v1';
const LS_SESSION = 'kumap_session_v1';
const LS_HELP_SEEN = 'kumap_help_seen_v1';

/* ---------------- 設定 ---------------- */
const Settings = {
  data: null,
  load() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}'); } catch (e) { s = {}; }
    this.data = Object.assign({
      gasUrl: CFG.GAS_URL || '',
      keys: ['', '', ''],
      profile: CFG.DEFAULT_PROFILE,
      thinking: CFG.DEFAULT_THINKING,
      budget: 4096,
      overrides: {},
      ttsModel: CFG.TTS_MODEL,
      voice: CFG.DEFAULT_VOICE
    }, s);
    if (!Array.isArray(this.data.keys)) this.data.keys = ['', '', ''];
    return this.data;
  },
  save() { localStorage.setItem(LS_SETTINGS, JSON.stringify(this.data)); },
  modelOf(profileKey) {
    const p = CFG.MODEL_PROFILES[profileKey];
    return (this.data.overrides[profileKey] || (p && p.model) || '').trim();
  }
};
Settings.load();

/* ---------------- 状態 ---------------- */
const VIS = {
  private: { icon: '🔒', label: '非公開（自分のみ）', short: '非公開', cls: '' },
  shared:  { icon: '👥', label: '指定会員に公開', short: '指定会員', cls: 'shared' },
  members: { icon: '🪪', label: '登録者全員に公開', short: '登録者全員', cls: 'members' },
  public:  { icon: '🌍', label: '全員に公開（未登録者含む）', short: '全員公開', cls: 'public' }
};
const VIS_NOTES = {
  private: '自分だけが見られます。',
  shared: '下で選んだ会員だけが、ログインして見られます。',
  members: 'くまっぷに会員登録してログインした人なら、誰でも見られます。',
  public: '⚠ 会員登録していない人も、リンクや「ゲスト閲覧」からログインなしで見られます。写真・動画・位置もすべて公開されます。'
};
const S = {
  token: null, user: null, guest: false,
  records: [], filtered: [],
  period: '30', from: '', to: '',
  types: new Set(Object.keys(CFG.TYPES)),
  animals: new Set(CFG.ANIMALS),
  picking: false,
  formMedia: [],          // {fileId,name,mimeType,status,preview}
  groups: [], userNames: {},
  visTarget: null, visGrantees: [], visMode: 'private',
  visBulkIds: null,       // 一括設定中の recordId 配列
  mySel: new Set(),       // マイページでチェックした recordId
  groupMembers: [],
  lastKey: null
};
const mediaCache = new Map();

/* ---------------- 汎用 ---------------- */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** テキスト中のURLをリンクに変換（それ以外はエスケープ） */
function linkify(text) {
  const s = String(text == null ? '' : text);
  const re = /https?:\/\/[^\s<>"'「」（）()、。]+/g;
  let out = '', last = 0, m;
  while ((m = re.exec(s))) {
    let url = m[0].replace(/[.,;:!?]+$/, '');
    out += esc(s.slice(last, m.index));
    let label = url;
    try { label = decodeURI(url); } catch (e) { }
    out += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="ext-link">${esc(label)}</a>`;
    last = m.index + url.length;
    re.lastIndex = last;
  }
  return out + esc(s.slice(last));
}
function toast(msg, isErr) {
  const t = $('#toast');
  t.textContent = msg; t.classList.toggle('err', !!isErr); t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), isErr ? 5000 : 2800);
}
function loading(on, text) {
  $('#loading').classList.toggle('hidden', !on);
  if (text) $('#loadingText').textContent = text;
}
function openModal(id) { const m = document.getElementById(id); m.classList.add('open'); m.setAttribute('aria-hidden', 'false'); }
function closeModal(id) { const m = document.getElementById(id); m.classList.remove('open'); m.setAttribute('aria-hidden', 'true'); }
function todayStr(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function nowTime() { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function animalName(r) { return r.animal === 'その他' ? (r.animalOther || 'その他') : (r.animal || '不明'); }
function typeInfo(t) { return CFG.TYPES[t] || { label: t, icon: '📍', color: '#555' }; }
function placeText(r) { return r.address || r.placeMemo || (Number(r.lat).toFixed(4) + ', ' + Number(r.lng).toFixed(4)); }
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('コピーしました'); }
  catch (e) {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove(); toast('コピーしました');
  }
}
function download(filename, text, mime) {
  const blob = new Blob([text], { type: mime || 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

/* ---------------- API ---------------- */
async function api(action, data = {}, opt = {}) {
  const url = Settings.data.gasUrl;
  if (!url) throw new Error('GAS WebアプリURLが未設定です（⚙設定から登録してください）');
  const body = Object.assign({ action }, data);
  if (S.token && !opt.noToken) body.token = S.token;
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow' });
  } catch (e) {
    throw new Error('サーバーに接続できません。通信状態とGAS URLを確認してください');
  }
  let json;
  try { json = await res.json(); } catch (e) { throw new Error('サーバー応答が不正です（GASのデプロイ設定を確認してください）'); }
  if (!json.ok) {
    if (/セッション|ログインが必要/.test(json.error || '')) { handleSessionExpired(); }
    throw new Error(json.error || 'エラーが発生しました');
  }
  return json;
}
function handleSessionExpired() {
  if (!S.token) return;
  S.token = null; S.user = null; S.guest = false;
  document.body.classList.remove('guest');
  localStorage.removeItem(LS_SESSION);
  showAuth('login');
  toast('ログインの有効期限が切れました。再ログインしてください', true);
}

/* ---------------- Gemini ---------------- */
function resolveModel(task, promptLen) {
  let p = Settings.data.profile;
  if (p === 'auto') {
    if (task === 'complex') p = 'carbon';
    else if (task === 'media' || task === 'analysis' || promptLen > 4000) p = 'neon';
    else p = 'hydrogen';
  }
  return { profile: p, model: Settings.modelOf(p) };
}
function updateKeyStatus(r) {
  const el = $('#keyStatus');
  if (!el || !r) return;
  const src = r.keySource === 'server' ? '（サーバー）' : '';
  el.textContent = `APIキー: 第${r.keyPriority}優先${src} 使用 ／ ${r.model}`;
  el.className = 'key-status k' + r.keyPriority;
  if (r.fallbackErrors && r.fallbackErrors.length) {
    toast('上位キーでエラー → 第' + r.keyPriority + '優先キーに自動切替しました');
  }
}
function requireMember() {
  if (S.guest || !S.token) throw new Error('この機能は会員ログインが必要です');
}
async function callAI({ prompt, systemPrompt, fileIds, task, json, temperature }) {
  requireMember();
  const { model } = resolveModel(task, (prompt || '').length);
  const thinking = Settings.data.thinking === 'custom' ? 'mid' : Settings.data.thinking;
  const r = await api('gemini', {
    keys: Settings.data.keys, model, thinking,
    thinkingBudget: Settings.data.thinking === 'custom' ? Number(Settings.data.budget) : undefined,
    prompt, systemPrompt, fileIds: fileIds || [], json: !!json, temperature
  });
  updateKeyStatus(r);
  return r.text;
}

/* ---------------- ナレーション / TTS ---------------- */
const NARRATION_SYSTEM = [
  'あなたは自治体の防災無線アナウンサーの「読み上げ本文」だけを出力する装置です。',
  '出力規則（厳守）:',
  '・出力の1文字目から読み上げる本文そのものを書く。',
  '・「はい」「承知しました」「以下に」「ナレーションを作成します」「読み上げてください」などの前置き・後書き・確認・説明を一切書かない。',
  '・見出し、箇条書き記号、Markdown記号（# * - > など）、括弧書きの演出指示（例：（間を置いて））、絵文字を書かない。',
  '・です・ます調、落ち着いた注意喚起の口調。',
  '・数字や日付は自然な読み方で書く（例：11月28日 午前9時ごろ）。'
].join('\n');

function cleanNarration(s) {
  let t = String(s || '').replace(/\r/g, '');
  t = t.replace(/```[\s\S]*?```/g, '');
  t = t.replace(/^[\s　]*(はい|承知(いた)?しました|かしこまりました|了解(です|しました)?|わかりました|OK)[、。！!\s　]*/i, '');
  const metaLine = /(ナレーション|読み上げ(用|原稿)?|原稿|以下|台本|スクリプト|音声).{0,20}(作成|生成|用意|示し|します|しました|です|になります)|読み上げてください|と読み上げ|で読んで|ナレーション[:：]|^#+\s|^(タイトル|見出し)[:：]/;
  t = t.split('\n').filter(line => !metaLine.test(line.trim())).join('\n');
  t = t.replace(/[*_#>`]/g, '').replace(/^\s*[-・●]\s*/gm, '');
  t = t.replace(/[（(][^）)]*(読み上げ|間を|ポーズ|声|トーン|BGM|効果音)[^）)]*[）)]/g, '');
  t = t.replace(/^[「『"]|[」』"]$/g, '');
  t = t.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

const Player = {
  audio: null, url: null,
  stop() {
    if (this.audio) { this.audio.pause(); this.audio = null; }
    if (this.url) { URL.revokeObjectURL(this.url); this.url = null; }
    $('#ttsBar').classList.add('hidden');
  },
  play(blob, label) {
    this.stop();
    this.url = URL.createObjectURL(blob);
    this.audio = new Audio(this.url);
    $('#ttsLabel').textContent = label || '🔊 読み上げ中…';
    $('#ttsBar').classList.remove('hidden');
    this.audio.onended = () => this.stop();
    this.audio.play().catch(() => toast('音声を再生できませんでした。画面をタップしてから再度お試しください', true));
  }
};
function pcmToWav(b64, mime) {
  const rateM = /rate=(\d+)/.exec(mime || '');
  const rate = rateM ? Number(rateM[1]) : 24000;
  const bin = atob(b64);
  const len = bin.length;
  const buf = new ArrayBuffer(44 + len);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + len, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, len, true);
  const out = new Uint8Array(buf, 44);
  for (let i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
  return new Blob([buf], { type: 'audio/wav' });
}
async function speak(text, label) {
  requireMember();
  const clean = cleanNarration(text);
  if (!clean) throw new Error('読み上げる内容がありません');
  const r = await api('tts', { keys: Settings.data.keys, model: Settings.data.ttsModel || CFG.TTS_MODEL, voice: Settings.data.voice, text: clean });
  updateKeyStatus(r);
  const blob = /wav|mpeg|mp3|ogg/.test(r.mimeType)
    ? new Blob([Uint8Array.from(atob(r.audioBase64), c => c.charCodeAt(0))], { type: r.mimeType })
    : pcmToWav(r.audioBase64, r.mimeType);
  Player.play(blob, label);
}
function recordLine(r) {
  const t = typeInfo(r.type).label;
  let s = `${r.date}${r.time ? ' ' + r.time : ''}、${placeText(r)}で${animalName(r)}の${t}`;
  if (r.type === 'capture' && r.capture) {
    const c = r.capture;
    s += `（${[c.size, c.sex, c.treatment].filter(Boolean).join('、')}）`;
  }
  if (r.description) s += '。状況：' + r.description.slice(0, 120);
  return s;
}
async function narrateRecords(recs, label) {
  if (!recs.length) { toast('読み上げる記録がありません'); return; }
  loading(true, 'AIが読み上げ原稿を作成中…');
  try {
    const list = recs.slice(0, 30).map((r, i) => (i + 1) + '. ' + recordLine(r)).join('\n');
    const prompt = `次の野生動物の出没・捕獲記録をもとに、地域住民向けの注意喚起アナウンスを日本語で${recs.length > 1 ? '350' : '200'}字以内で書いてください。` +
      `出没が多い動物・場所・時間帯の傾向と、取るべき行動（近づかない、音を出す、早朝夕方の外出注意など）を含めてください。\n\n【記録】\n${list}`;
    const text = await callAI({ prompt, systemPrompt: NARRATION_SYSTEM, task: 'narration', temperature: 0.4 });
    loading(true, '音声を合成中…');
    await speak(text, label);
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}

/* ---------------- 音声入力（途切れに強い連続認識） ---------------- */
const Speech = {
  rec: null, active: false, target: null, committed: '', btn: null,
  supported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); },
  start(textarea, btn) {
    if (!this.supported()) { toast('このブラウザは音声入力に対応していません（Chrome / Safari をお使いください）', true); return; }
    this.stop();
    this.active = true; this.target = textarea; this.btn = btn;
    this.committed = textarea.value ? textarea.value.replace(/\s+$/, '') + (textarea.value.trim() ? '\n' : '') : '';
    btn.classList.add('on'); btn.textContent = '⏹ 停止';
    $('#micStatus').classList.remove('hidden');
    this._spawn();
  },
  _spawn() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SR();
    rec.lang = 'ja-JP';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const tr = e.results[i][0].transcript;
        if (e.results[i].isFinal) this.committed += tr;
        else interim += tr;
      }
      this.target.value = this.committed + interim;
    };
    rec.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        toast('マイクの使用が許可されていません', true);
        this.stop();
      }
      // no-speech / aborted / network は onend で自動再起動
    };
    rec.onend = () => {
      if (this.active) {
        // 無音で終了しても、停止ボタンが押されるまで再起動して追記を続ける
        setTimeout(() => { if (this.active) { try { this._spawn(); } catch (err) { } } }, 250);
      }
    };
    this.rec = rec;
    try { rec.start(); } catch (e) { }
  },
  stop() {
    this.active = false;
    if (this.rec) { try { this.rec.onend = null; this.rec.stop(); } catch (e) { } this.rec = null; }
    if (this.btn) { this.btn.classList.remove('on'); this.btn.textContent = '🎙 音声入力'; }
    if (this.target) this.target.value = this.committed;
    $('#micStatus').classList.add('hidden');
  }
};

/* ---------------- Google Earth / Earth Studio ---------------- */
async function groundElevation(lat, lng) {
  // 国土地理院 標高API（日本国内）。失敗時は0m
  try {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=${lng}&lat=${lat}&outtype=JSON`, { signal: ctrl.signal });
    const j = await r.json();
    const e = Number(j.elevation);
    return isFinite(e) ? e : 0;
  } catch (e) { return 0; }
}
function earthWebUrl(lat, lng, ground = 0, range = 1500, tilt = 60, heading = 0) {
  return `https://earth.google.com/web/@${lat.toFixed(6)},${lng.toFixed(6)},${Math.round(ground)}a,${range}d,35y,${heading}h,${tilt}t,0r`;
}
function cameraFrom(target, headingDeg, tiltDeg, range) {
  const h = headingDeg * Math.PI / 180, t = tiltDeg * Math.PI / 180;
  const horiz = range * Math.sin(t);
  const dLat = -horiz * Math.cos(h) / 111320;
  const dLng = -horiz * Math.sin(h) / (111320 * Math.cos(target.lat * Math.PI / 180));
  return { lat: target.lat + dLat, lng: target.lng + dLng, alt: target.alt + range * Math.cos(t) };
}
/**
 * Google Earth Studio 用 .esp 互換プロジェクトを生成
 * 1地点：ターゲットを中心に周回 / 複数地点：時系列ルートを順に巡回
 */
function buildEsp(points, name) {
  const fps = 30;
  const isRoute = points.length > 1;
  const seconds = isRoute ? Math.min(90, Math.max(12, points.length * 6)) : 16;
  const frames = seconds * fps;
  const tilt = 62, range = 1400;
  const camKeys = [], tgtKeys = [];
  if (!isRoute) {
    const p = points[0];
    const steps = 8;
    for (let i = 0; i <= steps; i++) {
      const hd = (360 / steps) * i;
      camKeys.push({ t: i / steps, ...cameraFrom(p, hd, tilt, range) });
      tgtKeys.push({ t: i / steps, lat: p.lat, lng: p.lng, alt: p.alt });
    }
  } else {
    points.forEach((p, i) => {
      const next = points[Math.min(i + 1, points.length - 1)];
      const prev = points[Math.max(i - 1, 0)];
      const a = i < points.length - 1 ? p : prev, b = i < points.length - 1 ? next : p;
      const hd = (Math.atan2((b.lng - a.lng) * Math.cos(p.lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI + 360) % 360;
      const t = points.length === 1 ? 0 : i / (points.length - 1);
      camKeys.push({ t, ...cameraFrom(p, hd, tilt, range * 1.6) });
      tgtKeys.push({ t, lat: p.lat, lng: p.lng, alt: p.alt });
    });
  }
  const nLng = v => (v + 180) / 360;
  const nLat = v => (v + 89.9999) / 179.9998;
  const ALT_MAX = 65117481, ALT_MIN = 1;
  const nAlt = v => (Math.max(ALT_MIN, v) - ALT_MIN) / (ALT_MAX - ALT_MIN);
  const kf = (arr, key, fn) => arr.map(k => ({ time: +k.t.toFixed(6), value: fn(k[key]), transitionLinked: true }));
  const attr = (type, min, max, keys) => ({ type, value: { maxValueRange: max, minValueRange: min }, keyframes: keys });
  return {
    modelVersion: 16,
    settings: { name: name || 'kumap', frameRate: fps, dimensions: { width: 1920, height: 1080 }, duration: frames, timeFormat: 'frames' },
    scenes: [{
      animationModel: { roving: false, logarithmic: false, groupedPosition: true },
      duration: frames,
      attributes: [{
        type: 'cameraGroup',
        attributes: [
          {
            type: 'cameraPositionGroup',
            attributes: [{
              type: 'position', value: { relative: 0 },
              attributes: [
                attr('longitude', -180, 180, kf(camKeys, 'lng', nLng)),
                attr('latitude', -89.9999, 89.9999, kf(camKeys, 'lat', nLat)),
                attr('altitude', ALT_MIN, ALT_MAX, kf(camKeys, 'alt', nAlt))
              ]
            }]
          },
          {
            type: 'cameraTargetEffect', visible: true,
            attributes: [
              {
                type: 'poi', value: { relative: 0 },
                attributes: [
                  attr('longitudePOI', -180, 180, kf(tgtKeys, 'lng', nLng)),
                  attr('latitudePOI', -89.9999, 89.9999, kf(tgtKeys, 'lat', nLat)),
                  attr('altitudePOI', ALT_MIN, ALT_MAX, kf(tgtKeys, 'alt', nAlt))
                ]
              },
              { type: 'influence', value: { maxValueRange: 1, minValueRange: 0 }, keyframes: [{ time: 0, value: 1 }, { time: 1, value: 1 }] }
            ]
          }
        ]
      }]
    }]
  };
}
async function exportEarthStudio(recs) {
  if (!recs.length) return;
  loading(true, '標高を取得して書き出し中…');
  try {
    const sorted = recs.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    const pts = [];
    for (const r of sorted) {
      const g = await groundElevation(r.lat, r.lng);
      pts.push({ lat: Number(r.lat), lng: Number(r.lng), alt: g + 2, ground: g, recordId: r.recordId, label: `${r.date} ${animalName(r)} ${typeInfo(r.type).label}` });
    }
    const name = sorted.length > 1 ? `kumap_route_${sorted[0].date}_${sorted[sorted.length - 1].date}` : `kumap_${sorted[0].recordId}`;
    const esp = buildEsp(pts, name);
    download(name + '.esp', JSON.stringify(esp), 'application/json');
    // 参考用：カメラターゲット座標（緯度・経度・高度・チルト）
    const meta = {
      app: 'kumap', version: CFG.VERSION, generatedAt: new Date().toISOString(),
      camera: { tiltDeg: 62, rangeM: sorted.length > 1 ? 2240 : 1400, fps: 30 },
      targets: pts.map(p => ({ ...p, earthWebUrl: earthWebUrl(p.lat, p.lng, p.ground) }))
    };
    setTimeout(() => download(name + '_targets.json', JSON.stringify(meta, null, 2)), 600);
    toast('Earth Studio用ファイルを書き出しました');
  } finally { loading(false); }
}

/* ---------------- 地図 ---------------- */
let map, markerLayer, pickMarker;
function initMap() {
  if (map) return;
  map = L.map('map', { zoomControl: true }).setView([CFG.MAP_DEFAULT.lat, CFG.MAP_DEFAULT.lng], CFG.MAP_DEFAULT.zoom);
  const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
  const gsi = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>' });
  const photo = L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', { maxZoom: 18, attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>' });
  osm.addTo(map);
  L.control.layers({ 'OpenStreetMap': osm, '地理院 標準': gsi, '地理院 航空写真': photo }, null, { position: 'topleft' }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  map.on('click', e => {
    if (!S.picking) return;
    endPick();
    openRecordForm({ lat: e.latlng.lat, lng: e.latlng.lng });
  });
  map.getContainer().addEventListener('click', e => {
    const b = e.target.closest('[data-detail]');
    if (b) openDetail(b.dataset.detail);
  });
  setTimeout(() => map.invalidateSize(), 200);
}
function pinIcon(r) {
  const t = typeInfo(r.type);
  return L.divIcon({
    className: '', iconSize: [36, 36], iconAnchor: [18, 36], popupAnchor: [0, -32],
    html: `<div class="pin ${r.isOwner && r.visibility === 'private' ? 'private' : ''}" style="background:${t.color}"><span>${t.icon}</span></div>`
  });
}
function renderMarkers() {
  markerLayer.clearLayers();
  S.filtered.forEach(r => {
    const m = L.marker([r.lat, r.lng], { icon: pinIcon(r) });
    m.bindPopup(`<div class="pop-title">${typeInfo(r.type).icon} ${esc(animalName(r))}（${esc(typeInfo(r.type).label)}）</div>
      <div class="pop-sub">${esc(r.date)} ${esc(r.time || '')}<br>${esc(placeText(r))}</div>
      <button class="btn small primary" data-detail="${esc(r.recordId)}">詳細を見る</button>`);
    m.addTo(markerLayer);
  });
}
/** スマホ時の一覧パネル表示：map=地図を表示（一覧を畳む）/ half=半分 / list=一覧を広げる */
function isMobile() { return window.innerWidth <= 820; }
function currentPanel() {
  const p = $('#sidePanel');
  return p.classList.contains('collapsed') ? 'map' : p.classList.contains('expanded') ? 'list' : 'half';
}
function setPanel(view) {
  const p = $('#sidePanel');
  p.classList.toggle('collapsed', view === 'map');
  p.classList.toggle('expanded', view === 'list');
  $$('#viewToggle button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $('#backToMapBtn').classList.toggle('hidden', !(isMobile() && view === 'list'));
  if (view === 'list') $('#recList').scrollTop = 0;
  setTimeout(() => map && map.invalidateSize(), 300);
}
function startPick() {
  S.picking = true;
  $('#mapHint').classList.remove('hidden');
  map.getContainer().style.cursor = 'crosshair';
  if (isMobile()) setPanel('map');
}
function endPick() {
  S.picking = false;
  $('#mapHint').classList.add('hidden');
  map.getContainer().style.cursor = '';
}
function getGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('この端末は位置情報に対応していません'));
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      e => reject(new Error(e.code === 1 ? '位置情報の利用が許可されていません' : '現在地を取得できませんでした')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 });
  });
}
async function reverseGeocode(lat, lng) {
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&accept-language=ja&zoom=17`);
    const j = await r.json();
    const a = j.address || {};
    const parts = [a.province || a.state, a.county, a.city || a.town || a.village, a.city_district || a.suburb, a.quarter || a.neighbourhood, a.road]
      .filter((v, i, arr) => v && arr.indexOf(v) === i);
    return parts.join('') || j.display_name || '';
  } catch (e) { return ''; }
}

/* ---------------- 絞り込み・一覧 ---------------- */
function applyFilter() {
  let from = '', to = '';
  if (S.period === 'custom') { from = S.from; to = S.to; }
  else if (S.period !== 'all') { from = todayStr(-Number(S.period)); }
  S.filtered = S.records.filter(r => {
    if (from && r.date < from) return false;
    if (to && r.date > to) return false;
    if (!S.types.has(r.type)) return false;
    const an = CFG.ANIMALS.indexOf(r.animal) >= 0 ? r.animal : 'その他';
    if (!S.animals.has(an)) return false;
    return true;
  });
  renderMarkers();
  renderList();
}
function renderList() {
  const ul = $('#recList');
  $('#countText').textContent = `${S.filtered.length}件表示（全${S.records.length}件）`;
  if (!S.filtered.length) {
    ul.innerHTML = `<li class="empty">表示する記録がありません。<br>期間や条件を変えるか、右下のボタンから記録してください。</li>`;
    return;
  }
  ul.innerHTML = S.filtered.map(r => {
    const t = typeInfo(r.type);
    const v = VIS[r.visibility] || VIS.private;
    const badge = r.isOwner
      ? `<span class="badge ${v.cls}">${v.icon}${v.short}</span>`
      : `<span class="badge from">${esc(r.ownerName || '会員')}さん</span>${r.visibility !== 'shared' ? `<span class="badge ${v.cls}">${v.icon}${v.short}</span>` : ''}`;
    return `<li class="rec-item" data-id="${esc(r.recordId)}">
      <div class="rec-ico" style="background:${t.color}22">${t.icon}</div>
      <div class="rec-main">
        <div class="rec-title">${esc(animalName(r))} <small class="muted">${esc(t.label)}</small>${badge}</div>
        <div class="rec-sub">${esc(r.date)} ${esc(r.time || '')}・${esc(placeText(r))}</div>
      </div></li>`;
  }).join('');
}
function buildFilterChips() {
  $('#typeChips').innerHTML = Object.entries(CFG.TYPES).map(([k, v]) =>
    `<button class="chip on" data-type="${k}">${v.icon} ${esc(v.label.replace(/（.*）/, ''))}</button>`).join('');
  $('#animalChips').innerHTML = CFG.ANIMALS.map(a => `<button class="chip on" data-animal="${esc(a)}">${esc(a)}</button>`).join('');
}
async function loadRecords(silent) {
  if (!silent) loading(true, '記録を読み込み中…');
  try {
    const r = await api('listRecords', { scope: 'all' });
    S.records = r.records || [];
    applyFilter();
    if (!S.guest) await ensureNames(S.records.flatMap(x => x.grantees || []));
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
async function ensureNames(ids) {
  if (S.guest) return;
  const need = Array.from(new Set(ids)).filter(id => id && !S.userNames[id]);
  if (!need.length) return;
  try {
    const r = await api('getUsers', { userIds: need });
    (r.users || []).forEach(u => S.userNames[u.userId] = u.nickname);
  } catch (e) { }
}

/* ---------------- 記録フォーム ---------------- */
function buildFormStatic() {
  $('#typeRadios').innerHTML = Object.entries(CFG.TYPES).map(([k, v]) =>
    `<div class="radio-card" data-type="${k}"><span class="ri">${v.icon}</span>${esc(v.label)}</div>`).join('');
  $('#animalSelect').innerHTML = CFG.ANIMALS.map(a => `<option>${esc(a)}</option>`).join('');
  $$('.js-vmax').forEach(e => e.textContent = CFG.VIDEO_MAX_MB);
}
function setFormType(type) {
  $$('#typeRadios .radio-card').forEach(c => c.classList.toggle('on', c.dataset.type === type));
  $('#recordForm').dataset.type = type;
  $('#captureBox').classList.toggle('hidden', type !== 'capture');
}
async function openRecordForm(init = {}, existing = null) {
  const f = $('#recordForm');
  f.reset();
  S.formMedia = [];
  $('#aiBox').classList.add('hidden');
  $('#recordModalTitle').textContent = existing ? (existing.recordId ? '記録を編集' : '記録を登録（AI取り込み）') : '記録を登録';
  if (existing) {
    const r = existing;
    f.recordId.value = r.recordId || '';
    setFormType(r.type);
    f.animal.value = CFG.ANIMALS.indexOf(r.animal) >= 0 ? r.animal : 'その他';
    f.animalOther.value = r.animalOther || '';
    f.date.value = r.date; f.time.value = r.time || '';
    f.lat.value = r.lat != null ? r.lat : ''; f.lng.value = r.lng != null ? r.lng : '';
    f.address.value = r.address || ''; f.placeMemo.value = r.placeMemo || '';
    f.description.value = r.description || '';
    if (r.aiSummary) { f.aiSummary.value = r.aiSummary; $('#aiBox').classList.remove('hidden'); }
    const c = r.capture || {};
    f.cap_datetime.value = c.datetime || ''; f.cap_size.value = c.size || ''; f.cap_weight.value = c.weight || '';
    f.cap_sex.value = c.sex || ''; f.cap_treatment.value = c.treatment || ''; f.cap_permit.value = c.permit || ''; f.cap_division.value = c.division || '';
    S.formMedia = (r.media || []).map(m => ({ ...m, status: 'done' }));
  } else {
    f.recordId.value = '';
    setFormType('sighting');
    f.date.value = todayStr(); f.time.value = nowTime();
    if (init.lat != null) {
      f.lat.value = init.lat.toFixed(6); f.lng.value = init.lng.toFixed(6);
      f.address.value = '住所を取得中…';
      reverseGeocode(init.lat, init.lng).then(a => { if (f.address.value === '住所を取得中…') f.address.value = a; });
    }
  }
  $('#animalOtherWrap').classList.toggle('hidden', f.animal.value !== 'その他');
  renderFormMedia();
  openModal('recordModal');
  if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
  if (f.lat.value) pickMarker = L.circleMarker([+f.lat.value, +f.lng.value], { radius: 10, color: '#e8590c' }).addTo(map);
}
function renderFormMedia() {
  const g = $('#mediaGrid');
  g.innerHTML = S.formMedia.map((m, i) => {
    const isV = /^video/.test(m.mimeType);
    let inner = isV ? '🎬<br>' + esc(m.name || '動画') : '🖼';
    if (m.preview) inner = isV ? `<video src="${m.preview}" muted playsinline></video>` : `<img src="${m.preview}" alt="">`;
    const st = m.status === 'uploading' ? '<div class="st">アップロード中…</div>' : m.status === 'error' ? '<div class="st">失敗</div>' : '';
    return `<div class="media-cell" data-i="${i}">${inner}${st}<button type="button" class="rm" data-rm="${i}">×</button></div>`;
  }).join('');
  S.formMedia.forEach((m, i) => {
    if (!m.preview && m.fileId && m.status === 'done' && /^image/.test(m.mimeType)) {
      loadMediaUrl(m.fileId, true).then(u => { m.preview = u; const c = g.querySelector(`[data-i="${i}"]`); if (c && !c.querySelector('img')) c.insertAdjacentHTML('afterbegin', `<img src="${u}" alt="">`); }).catch(() => { });
    }
  });
  const busy = S.formMedia.some(m => m.status === 'uploading');
  $('#saveRecordBtn').disabled = busy;
  $('#aiAnalyzeBtn').disabled = busy;
}
function readAsDataURL(blob) {
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
}
async function compressImage(file) {
  const max = CFG.IMAGE_MAX_PX;
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
    let { width: w, height: h } = img;
    const sc = Math.min(1, max / Math.max(w, h));
    w = Math.round(w * sc); h = Math.round(h * sc);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85));
    return { blob, mimeType: 'image/jpeg', name: file.name.replace(/\.\w+$/, '') + '.jpg' };
  } catch (e) {
    return { blob: file, mimeType: file.type || 'image/jpeg', name: file.name };
  }
}
async function handleFiles(files) {
  for (const file of files) {
    if (S.formMedia.length >= 10) { toast('添付は10件までです', true); break; }
    const isVideo = /^video\//.test(file.type);
    const isImage = /^image\//.test(file.type);
    if (!isVideo && !isImage) { toast('写真または動画を選んでください', true); continue; }
    if (isVideo && file.size > CFG.VIDEO_MAX_MB * 1024 * 1024) { toast(`動画は${CFG.VIDEO_MAX_MB}MBまでです`, true); continue; }
    const item = { name: file.name, mimeType: file.type, status: 'uploading', preview: URL.createObjectURL(file) };
    S.formMedia.push(item);
    renderFormMedia();
    try {
      const c = isImage ? await compressImage(file) : { blob: file, mimeType: file.type, name: file.name };
      const dataUrl = await readAsDataURL(c.blob);
      const r = await api('uploadMedia', { name: c.name, mimeType: c.mimeType, base64: dataUrl.split(',')[1] });
      Object.assign(item, r.media, { status: 'done' });
    } catch (e) {
      item.status = 'error';
      toast('アップロード失敗: ' + e.message, true);
    }
    renderFormMedia();
  }
}
async function analyzeMedia() {
  const f = $('#recordForm');
  const ids = S.formMedia.filter(m => m.status === 'done' && m.fileId).map(m => m.fileId).slice(0, 4);
  if (!ids.length) { toast('先に写真・動画を添付してください'); return; }
  loading(true, 'AIが写真・動画を解析中…');
  try {
    const ctx = `記録種別: ${typeInfo(f.dataset.type).label}\n入力された動物: ${f.animal.value === 'その他' ? f.animalOther.value || 'その他' : f.animal.value}\n日時: ${f.date.value} ${f.time.value}\n場所: ${f.address.value || ''} ${f.placeMemo.value || ''}`;
    const prompt = `添付の写真・動画は野生動物の出没・痕跡・捕獲の現場記録です。以下の観点で、記録用の状況説明文を日本語の平文（Markdown記号なし）で300字程度で作成してください。\n` +
      `1) 写っている動物の推定種類と確信度 2) 頭数・推定サイズ・成獣/幼獣 3) 行動や痕跡の様子 4) 周辺環境（山林・農地・住宅地など） 5) 危険度と住民への注意点。\n` +
      `判別できない点は「不明」と書き、推測で断定しないこと。\n\n【入力情報】\n${ctx}`;
    const text = await callAI({ prompt, fileIds: ids, task: 'media', temperature: 0.3 });
    f.aiSummary.value = text.replace(/[*#]/g, '').trim();
    $('#aiBox').classList.remove('hidden');
    toast('AI解析が完了しました');
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
async function saveRecord(ev) {
  ev.preventDefault();
  Speech.stop();
  const f = ev.target;
  if (S.formMedia.some(m => m.status === 'uploading')) { toast('アップロード完了までお待ちください'); return; }
  const type = f.dataset.type;
  const rec = {
    recordId: f.recordId.value || undefined,
    type, animal: f.animal.value, animalOther: f.animal.value === 'その他' ? f.animalOther.value : '',
    lat: Number(f.lat.value), lng: Number(f.lng.value),
    address: f.address.value === '住所を取得中…' ? '' : f.address.value, placeMemo: f.placeMemo.value,
    date: f.date.value, time: f.time.value, description: f.description.value, aiSummary: f.aiSummary.value,
    media: S.formMedia.filter(m => m.status === 'done' && m.fileId).map(m => ({ fileId: m.fileId, name: m.name, mimeType: m.mimeType })),
    capture: type === 'capture' ? {
      datetime: f.cap_datetime.value, size: f.cap_size.value, weight: f.cap_weight.value, sex: f.cap_sex.value,
      treatment: f.cap_treatment.value, permit: f.cap_permit.value, division: f.cap_division.value
    } : {}
  };
  if (!isFinite(rec.lat) || !isFinite(rec.lng) || (!rec.lat && !rec.lng)) { toast('位置を指定してください', true); return; }
  loading(true, '保存中…');
  try {
    const r = await api('saveRecord', { record: rec });
    closeModal('recordModal');
    if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
    const i = S.records.findIndex(x => x.recordId === r.record.recordId);
    if (i >= 0) S.records[i] = r.record; else S.records.unshift(r.record);
    S.records.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
    applyFilter();
    toast(rec.recordId ? '更新しました' : '保存しました（非公開）');
    if (!rec.recordId && Imp.returnIdx !== null) {
      // AI取り込みから来た場合は結果一覧に戻る
      const it = Imp.items[Imp.returnIdx];
      if (it) { it.done = true; it.savedId = r.record.recordId; }
      Imp.returnIdx = null;
      renderImportResult(); openModal('importModal');
    } else if (!rec.recordId) openShare(r.record, true);
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}

/* ---------------- メディア表示 ---------------- */
async function loadMediaUrl(fileId, thumb) {
  const key = fileId + (thumb ? ':t' : '');
  if (mediaCache.has(key)) return mediaCache.get(key);
  const r = await api('getMedia', { fileId, thumb: !!thumb });
  const bytes = Uint8Array.from(atob(r.base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: r.mimeType }));
  mediaCache.set(key, url);
  return url;
}
function lightbox(url, isVideo) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML = isVideo ? `<video src="${url}" controls autoplay playsinline></video>` : `<img src="${url}" alt="">`;
  lb.addEventListener('click', e => { if (e.target === lb) lb.remove(); });
  document.body.appendChild(lb);
}

/* ---------------- 詳細 ---------------- */
function findRec(id) { return S.records.find(r => r.recordId === id); }
async function openDetail(id) {
  let r = findRec(id);
  if (!r) {
    loading(true, '記録を読み込み中…');
    try { r = (await api('getRecord', { recordId: id })).record; S.records.push(r); applyFilter(); }
    catch (e) { toast(e.message, true); return; }
    finally { loading(false); }
  }
  const t = typeInfo(r.type);
  $('#detailTitle').textContent = '記録詳細';
  const c = r.capture || {};
  const capHtml = r.type === 'capture' ? `
    <dt>捕獲日時</dt><dd>${esc((c.datetime || '').replace('T', ' ')) || '-'}</dd>
    <dt>個体サイズ</dt><dd>${esc(c.size || '-')} ${esc(c.weight || '')}</dd>
    <dt>性別</dt><dd>${esc(c.sex || '不明')}</dd>
    <dt>処置状況</dt><dd>${esc(c.treatment || '-')}</dd>
    <dt>捕獲許可</dt><dd>${esc(c.permit || '-')}</dd>
    <dt>担当区分</dt><dd>${esc(c.division || '-')}</dd>` : '';
  const vv = VIS[r.visibility] || VIS.private;
  let visText = `${vv.icon} ${vv.label}`;
  if (r.isOwner && r.visibility === 'shared') visText += `（${(r.grantees || []).map(g => esc(S.userNames[g] || g)).join('、') || 'なし'}）`;
  if (!r.isOwner) visText += `／${esc(r.ownerName || '会員')}さんの記録`;
  $('#detailBody').innerHTML = `
    <div class="detail-head">
      <div class="rec-ico" style="background:${t.color}22">${t.icon}</div>
      <div><div class="rec-title" style="font-size:1.15rem">${esc(animalName(r))}</div><div class="muted small">${esc(t.label)}</div></div>
    </div>
    <dl class="detail-grid">
      <dt>日時</dt><dd>${esc(r.date)} ${esc(r.time || '')}</dd>
      <dt>場所</dt><dd>${esc(r.address || '-')}<br><span class="muted small">${esc(r.placeMemo || '')}（${Number(r.lat).toFixed(5)}, ${Number(r.lng).toFixed(5)}）</span></dd>
      ${capHtml}
      <dt>公開範囲</dt><dd>${visText}</dd>
      <dt>記録者</dt><dd>${esc(r.ownerName || '')}</dd>
    </dl>
    ${r.description ? `<h4>状況説明</h4><div class="detail-text">${linkify(r.description)}</div>` : ''}
    ${r.aiSummary ? `<h4>AI解析</h4><div class="detail-text">${linkify(r.aiSummary)}</div>` : ''}
    ${(r.media || []).length ? `<div class="detail-media" id="detailMedia">${r.media.map((m, i) =>
      `<div class="media-cell" data-mi="${i}">${/^video/.test(m.mimeType) ? '▶ 動画をタップで再生' : '読み込み中…'}</div>`).join('')}</div>` : ''}`;
  const foot = $('#detailFoot');
  foot.innerHTML = `
    <button class="btn small" data-act="earth">🌍 Google Earthで開く</button>
    <button class="btn small" data-act="esp">🎬 Earth Studio書き出し</button>
    <button class="btn small member-only" data-act="tts">🔊 読み上げ</button>
    <button class="btn small" data-act="share">📤 共有</button>
    ${r.isOwner ? `<button class="btn small" data-act="vis">👥 公開範囲</button>
    <button class="btn small" data-act="edit">✏ 編集</button>
    <button class="btn small danger" data-act="del">🗑 削除</button>` : ''}`;
  foot.onclick = async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act;
    if (act === 'earth') {
      const g = await groundElevation(r.lat, r.lng);
      window.open(earthWebUrl(Number(r.lat), Number(r.lng), g), '_blank', 'noopener');
    } else if (act === 'esp') exportEarthStudio([r]);
    else if (act === 'tts') narrateRecords([r], '🔊 記録を読み上げ中…');
    else if (act === 'share') openShare(r);
    else if (act === 'vis') openVis(r);
    else if (act === 'edit') { closeModal('detailModal'); openRecordForm({}, r); }
    else if (act === 'del') {
      if (!confirm('この記録を削除します。添付ファイルも削除されます。よろしいですか？')) return;
      loading(true, '削除中…');
      try {
        await api('deleteRecord', { recordId: r.recordId });
        S.records = S.records.filter(x => x.recordId !== r.recordId);
        applyFilter(); closeModal('detailModal'); toast('削除しました');
      } catch (err) { toast(err.message, true); } finally { loading(false); }
    }
  };
  openModal('detailModal');
  map.setView([r.lat, r.lng], Math.max(map.getZoom(), 14));
  // メディア読み込み
  const dm = $('#detailMedia');
  if (dm) {
    r.media.forEach((m, i) => {
      const cell = dm.querySelector(`[data-mi="${i}"]`);
      const isV = /^video/.test(m.mimeType);
      if (!isV) loadMediaUrl(m.fileId, true).then(u => { cell.innerHTML = `<img src="${u}" alt="">`; }).catch(() => { cell.textContent = '表示できません'; });
      cell.onclick = async () => {
        cell.insertAdjacentHTML('beforeend', '<div class="st">読み込み中…</div>');
        try { const u = await loadMediaUrl(m.fileId, false); lightbox(u, isV); }
        catch (err) { toast(err.message, true); }
        finally { const st = cell.querySelector('.st'); if (st) st.remove(); }
      };
    });
  }
}

/* ---------------- AI取り込み（写真・Webニュース・記事） ---------------- */
const Imp = { tab: 'photo', photos: [], items: [], source: null, result: null, returnIdx: null };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function openImport() {
  if (!$('#importBaseDate').value) $('#importBaseDate').value = todayStr();
  renderImportPhotos();
  openModal('importModal');
}
function switchImportTab(t) {
  Imp.tab = t;
  $$('#importTabs button').forEach(b => b.classList.toggle('on', b.dataset.itab === t));
  ['photo', 'search', 'url', 'text'].forEach(k => $('#ipane-' + k).classList.toggle('hidden', k !== t));
  $('#importRunBtn').textContent = t === 'search' ? '🔎 AIでニュースを探す（Google検索）' : '✨ AIで読み取り・内容チェック';
  $('#newsResult').classList.toggle('hidden', t !== 'search' || !$('#newsResult').innerHTML);
  updateNewsPhotoCount();
}
function donePhotos() { return Imp.photos.filter(m => m.status === 'done'); }
function updateNewsPhotoCount() { const el = $('#newsPhotoCount'); if (el) el.textContent = donePhotos().length; }
function renderImportPhotos() {
  $('#importGrid').innerHTML = Imp.photos.map((m, i) => {
    const st = m.status === 'uploading' ? '<div class="st">アップロード中…</div>' : m.status === 'error' ? '<div class="st">失敗</div>' : '';
    return `<div class="media-cell"><img src="${m.preview}" alt="">${st}<button type="button" class="rm" data-irm="${i}">×</button></div>`;
  }).join('');
  $('#importRunBtn').disabled = Imp.photos.some(m => m.status === 'uploading');
  const ps = $('#photoToSearchBtn'); if (ps) ps.disabled = Imp.photos.some(m => m.status === 'uploading');
  updateNewsPhotoCount();
}
async function addImportPhotos(files) {
  for (const file of files) {
    if (!/^image\//.test(file.type)) { toast('画像ファイルを選んでください', true); continue; }
    if (Imp.photos.length >= 4) { toast('写真は4枚までです', true); break; }
    const item = { name: file.name, mimeType: file.type, status: 'uploading', preview: URL.createObjectURL(file) };
    Imp.photos.push(item); renderImportPhotos();
    try {
      const c = await compressImage(file);
      const dataUrl = await readAsDataURL(c.blob);
      const r = await api('uploadMedia', { name: c.name, mimeType: c.mimeType, base64: dataUrl.split(',')[1] });
      Object.assign(item, r.media, { status: 'done' });
    } catch (e) { item.status = 'error'; toast('アップロード失敗: ' + e.message, true); }
    renderImportPhotos();
  }
}
async function geocodeJP(q) {
  if (!q.trim()) return null;
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=jp&limit=1&accept-language=ja&q=${encodeURIComponent(q)}`);
    const j = await r.json();
    if (j && j[0]) return { lat: Number(j[0].lat), lng: Number(j[0].lon), name: j[0].display_name };
  } catch (e) { }
  return null;
}
function distKm(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function animalKey(r) { return r.animal === 'その他' ? (r.animalOther || 'その他') : r.animal; }
function normalizeItem(x, baseDate) {
  const it = Object.assign({}, x);
  it.warnings = Array.isArray(x.warnings) ? x.warnings.filter(Boolean) : [];
  if (!CFG.TYPES[it.type]) it.type = 'sighting';
  if (CFG.ANIMALS.indexOf(it.animal) < 0) { it.animalOther = it.animalOther || it.animal || ''; it.animal = 'その他'; }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date || '')) { it.date = baseDate; it.warnings.push('発生日が読み取れないため基準日を仮に設定'); }
  if (it.date > todayStr()) it.warnings.push('発生日が未来の日付です。確認してください');
  it.time = /^\d{1,2}:\d{2}$/.test(it.time || '') ? it.time.padStart(5, '0') : '';
  it.lat = isFinite(Number(it.lat)) && it.lat !== null && it.lat !== '' ? Number(it.lat) : null;
  it.lng = isFinite(Number(it.lng)) && it.lng !== null && it.lng !== '' ? Number(it.lng) : null;
  it.capture = it.capture || {};
  it.confidence = Math.max(0, Math.min(1, Number(it.confidence) || 0));
  it.address = [it.prefecture, it.city, it.place].filter(Boolean).join('');
  it.notes = [];
  return it;
}
function extractPayloadBase() {
  return {
    keys: Settings.data.keys, model: resolveModel('analysis', 0).model,
    thinking: Settings.data.thinking === 'custom' ? 'mid' : Settings.data.thinking,
    baseDate: $('#importBaseDate').value || todayStr(), sourceLabel: $('#importSource').value.trim()
  };
}
async function runImport() {
  if (Imp.tab === 'search') return runNewsSearch();
  try { requireMember(); } catch (e) { toast(e.message, true); return; }
  const payload = extractPayloadBase();
  if (Imp.tab === 'photo') {
    payload.fileIds = donePhotos().map(m => m.fileId);
    if (!payload.fileIds.length) { toast('写真を選んでください'); return; }
  } else if (Imp.tab === 'url') {
    payload.url = $('#importUrl').value.trim();
    if (!/^https?:\/\//.test(payload.url)) { toast('URLを入力してください'); return; }
  } else {
    payload.text = $('#importText').value.trim();
    if (payload.text.length < 20) { toast('記事の本文を貼り付けてください'); return; }
  }
  loading(true, Imp.tab === 'url' ? '記事を取得してAIが読み取り中…' : 'AIが読み取り・内容チェック中…');
  try {
    const r = await api('aiExtract', payload);
    await processExtract(r, { tab: Imp.tab, usedPhotos: Imp.tab === 'photo' });
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
/** aiExtract の結果 → 位置特定・重複チェック → 候補表示 */
async function processExtract(r, src) {
  updateKeyStatus(r);
  Imp.result = r.result || {}; Imp.source = Object.assign(r.source || {}, src);
  Imp.items = (Imp.result.items || []).map(x => normalizeItem(x, r.baseDate));
  for (let i = 0; i < Imp.items.length; i++) {
    const it = Imp.items[i];
    loading(true, `位置を確認中…（${i + 1}/${Imp.items.length}）`);
    let g = await geocodeJP([it.prefecture, it.city, it.place].filter(Boolean).join(' '));
    if (!g && it.place) { await sleep(1100); g = await geocodeJP([it.prefecture, it.city].filter(Boolean).join(' ')); if (g) it.notes.push({ t: '詳しい地点が見つからず、市区町村の中心で仮置き', c: '' }); }
    if (g) { it.lat = g.lat; it.lng = g.lng; it.notes.push({ t: '位置を住所から特定：' + g.name.split(',').slice(0, 4).join(','), c: 'ok' }); }
    else if (it.lat !== null) it.notes.push({ t: '位置はAIの推定座標です（要確認）', c: '' });
    else it.notes.push({ t: '位置を特定できませんでした。「確認・編集して登録」で地点を指定してください', c: 'dup' });
    if (it.lat !== null) {
      const dups = S.records.filter(rec => rec.date === it.date && animalKey(rec) === animalKey(it) && distKm(rec, it) < 5);
      dups.forEach(d => it.notes.push({ t: `重複の可能性：登録済み「${d.date} ${animalName(d)} ${placeText(d)}」`, c: 'dup', id: d.recordId }));
      for (let j = 0; j < i; j++) {
        const o = Imp.items[j];
        if (o.lat !== null && o.date === it.date && animalKey(o) === animalKey(it) && distKm(o, it) < 5) it.notes.push({ t: `候補${j + 1}と同じ出来事の可能性があります`, c: '' });
      }
    }
    if (i < Imp.items.length - 1) await sleep(1100); // Nominatimの利用規約（1秒1件）
  }
  renderImportResult();
  $('#importResult').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------------- ニュース探索（写真・キーワード → Google検索） ---------------- */
const News = { articles: [], refs: [], reading: {}, queries: [], note: '', usedPhotos: false, sel: new Set() };
const safeUrl = u => /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
async function runNewsSearch() {
  try { requireMember(); } catch (e) { toast(e.message, true); return; }
  const fileIds = $('#newsUsePhoto').checked ? donePhotos().map(m => m.fileId) : [];
  const keywords = $('#newsKeywords').value.trim();
  if (!fileIds.length && !keywords) { toast('📷タブで写真を選ぶか、キーワードを入力してください'); return; }
  const base = extractPayloadBase();
  loading(true, (fileIds.length ? '写真を読み取り、' : '') + 'Google検索でニュースを探しています…（30秒〜1分ほど）');
  try {
    const r = await api('newsSearch', {
      keys: base.keys, model: base.model, thinking: base.thinking, baseDate: base.baseDate,
      days: Number($('#newsDays').value), keywords, fileIds
    });
    updateKeyStatus(r);
    News.articles = r.articles || []; News.refs = r.references || [];
    News.reading = r.photoReading || {}; News.queries = r.queries || []; News.note = r.note || '';
    News.usedPhotos = fileIds.length > 0;
    News.sel = new Set();
    News.articles.forEach((a, i) => { if (a.url && a.match === 'same' && a.confidence >= 0.6 && a.verified !== false && News.sel.size < 3) News.sel.add('a' + i); });
    if (!News.sel.size && News.articles[0] && News.articles[0].url && News.articles[0].verified !== false) News.sel.add('a0');
    $('#importResult').classList.add('hidden');
    renderNewsResult();
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
function renderNewsResult() {
  const box = $('#newsResult');
  box.classList.remove('hidden');
  const rd = News.reading || {};
  const kws = (rd.keywords || []).filter(Boolean);
  let html = '';
  if (News.usedPhotos || kws.length) {
    html += `<div class="news-reading"><b>📷 写真から読み取った内容</b><br>
      ${rd.text ? esc(rd.text) + '<br>' : ''}
      ${[rd.broadcaster, rd.program].filter(Boolean).length ? `<span class="muted">媒体：${esc([rd.broadcaster, rd.program].filter(Boolean).join(' / '))}</span><br>` : ''}
      ${kws.map(k => `<span class="kw">${esc(k)}</span>`).join('')}
      ${News.queries.length ? `<div class="muted small" style="margin-top:4px">検索した語：${esc(News.queries.join('、'))}</div>` : ''}</div>`;
  }
  const card = (key, a, isRef) => {
    const url = safeUrl(a.url);
    const v = isRef ? '<span class="vtag ok">検索で参照</span>'
      : a.verified === true ? '<span class="vtag ok">✔ 記事を確認</span>'
      : a.verified === false ? '<span class="vtag ng">⚠ URL未確認</span>' : '<span class="vtag na">ⓘ 自動確認不可</span>';
    const m = isRef ? '' : `<span class="mtag ${a.match}">${{ same: '同じ出来事', related: '関連ニュース', unknown: '一致不明' }[a.match]}</span>`;
    const conf = isRef ? '' : `<span class="conf ${a.confidence >= 0.75 ? 'hi' : a.confidence >= 0.45 ? 'mid' : 'lo'}">一致度 ${Math.round(a.confidence * 100)}%</span>`;
    return `<label class="news-card ${News.sel.has(key) ? 'sel' : ''}">
      <input type="checkbox" data-nsel="${key}" ${News.sel.has(key) ? 'checked' : ''} ${url ? '' : 'disabled'}>
      <div class="nbody">
        <div class="ntitle">${esc(a.title || a.domain || '（タイトル不明）')}</div>
        <div class="nmeta">${m}${conf}${v}<span>${esc([a.media || a.domain, a.date].filter(Boolean).join(' ・ '))}</span></div>
        ${a.summary ? `<div class="nsum">${esc(a.summary)}</div>` : ''}
        ${a.reason ? `<div class="nreason">判断の根拠：${esc(a.reason)}</div>` : ''}
        ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">記事を開く ↗</a>` : '<span class="muted small">URL不明のため取り込みには使えません</span>'}
      </div></label>`;
  };
  if (!News.articles.length && !News.refs.length) {
    html += `<p class="empty">該当するニュースが見つかりませんでした。</p>${News.note ? `<p class="muted small">${esc(News.note)}</p>` : ''}
      <p class="muted small">キーワード（地名・動物・頭数など）を足すか、期間を「指定なし」にして再検索してください。</p>`;
    box.innerHTML = html; return;
  }
  if (News.articles.length) html += `<div class="news-sub">見つかったニュース（${News.articles.length}件）</div>` + News.articles.map((a, i) => card('a' + i, a, false)).join('');
  if (News.refs.length) html += `<div class="news-sub">検索で参照したそのほかのページ</div>` + News.refs.map((a, i) => card('r' + i, a, true)).join('');
  if (News.note) html += `<p class="muted small">ℹ ${esc(News.note)}</p>`;
  html += `<div class="news-actions"><button class="btn accent block" id="newsExtractBtn">✨ 選んだ記事（${News.sel.size}件）から記録候補を作る</button>
    <p class="muted small">記事を3件まで選べます。同じ出来事の記事を複数選ぶと、照らし合わせて1件にまとめます。</p></div>`;
  box.innerHTML = html;
}
function toggleNewsSel(key, on) {
  if (on && News.sel.size >= 3) { toast('選べる記事は3件までです'); renderNewsResult(); return; }
  on ? News.sel.add(key) : News.sel.delete(key);
  renderNewsResult();
}
function newsByKey(k) { return k[0] === 'a' ? News.articles[+k.slice(1)] : News.refs[+k.slice(1)]; }
async function runNewsExtract() {
  const picks = Array.from(News.sel).map(newsByKey).filter(a => a && safeUrl(a.url));
  if (!picks.length) { toast('記事を選んでください'); return; }
  const rd = News.reading || {};
  const context = [
    rd.text ? '写真の文字：' + rd.text + (rd.broadcaster ? `（${rd.broadcaster}${rd.program ? ' ' + rd.program : ''}）` : '') : '',
    ...picks.map(a => `・${a.title || ''}（${[a.media || a.domain, a.date].filter(Boolean).join(' ')}）${a.summary || ''}${a.place ? ' 場所：' + a.place : ''}\n  URL: ${a.url}`)
  ].filter(Boolean).join('\n');
  const payload = Object.assign(extractPayloadBase(), {
    urls: picks.map(a => a.url), context, mode: 'search',
    fileIds: News.usedPhotos ? donePhotos().map(m => m.fileId) : []
  });
  if (!payload.sourceLabel) payload.sourceLabel = picks.map(a => a.media || a.domain).filter(Boolean).filter((x, i, arr) => arr.indexOf(x) === i).join('・');
  loading(true, '選んだ記事を取得して、AIが場所・日時を読み取り中…');
  try {
    const r = await api('aiExtract', payload);
    await processExtract(r, { tab: 'search', usedPhotos: News.usedPhotos, picks: picks.map(a => ({ url: a.url, title: a.title, media: a.media || a.domain })) });
  } catch (e) { toast(e.message, true); }
  finally { loading(false); }
}
function sourceLine() {
  const s = Imp.source || {};
  if (s.tab === 'search') {
    const list = (s.urls && s.urls.length ? s.urls.map(u => ({ url: u.url, title: u.title, media: u.siteName })) : (s.picks || []));
    if (list.length) return '出典: ' + list.map(u => [u.media, u.title ? '「' + u.title + '」' : '', u.url].filter(Boolean).join(' ')).join('\n　　 ') +
      (s.usedPhotos ? '\n（写真からニュース探索で特定）' : '');
  }
  if (s.url) return '出典: ' + (s.label ? s.label + ' ' : '') + (s.title ? '「' + s.title + '」 ' : '') + s.url;
  return '出典: ' + (s.label || (s.tab === 'photo' ? '写真（ニュース画面等）' : '記事テキスト')) + `（基準日 ${$('#importBaseDate').value}）`;
}
function itemToRecord(it, idx) {
  const firstIdx = Imp.items.findIndex(x => !x.done);
  const attach = Imp.source && Imp.source.usedPhotos && $('#importAttach').checked && idx === firstIdx;
  const desc = [it.description, it.injuries ? 'けが人：' + it.injuries : ''].filter(Boolean).join('\n') +
    '\n' + sourceLine() + '\n※AI取り込みをもとに登録。座標は概略です。';
  return {
    type: it.type, animal: it.animal, animalOther: it.animalOther || '',
    lat: it.lat, lng: it.lng, address: it.address, placeMemo: it.placeMemo || '',
    date: it.date, time: it.time, description: desc.trim(), aiSummary: '',
    media: attach ? Imp.photos.filter(m => m.status === 'done').map(m => ({ fileId: m.fileId, name: m.name, mimeType: m.mimeType })) : [],
    capture: it.type === 'capture' ? it.capture : {}
  };
}
function renderImportResult() {
  const box = $('#importResult');
  const res = Imp.result || {};
  box.classList.remove('hidden');
  const checks = (res.checks || []).filter(Boolean);
  let html = `<div class="imp-summary"><b>AIの読み取り結果</b>${res.sourceTitle ? `：${esc(res.sourceTitle)}` : ''}<br>${esc(res.summary || '')}
    ${checks.length ? `<ul>${checks.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}</div>`;
  if (res.isWildlifeIncident === false || !Imp.items.length) {
    box.innerHTML = html + '<p class="empty">野生動物の出没・捕獲に関する情報は見つかりませんでした。</p>';
    return;
  }
  const remain = Imp.items.filter(x => !x.done && x.lat !== null).length;
  html += Imp.items.map((it, i) => {
    const t = typeInfo(it.type);
    const cl = it.confidence >= 0.75 ? 'hi' : it.confidence >= 0.45 ? 'mid' : 'lo';
    const c = it.capture || {};
    const capTxt = it.type === 'capture' ? [c.treatment, c.size, c.weight, c.sex, c.division].filter(Boolean).join('・') : '';
    const warns = it.warnings.map(w => `<li>⚠ ${esc(w)}</li>`).join('') +
      it.notes.map(n => `<li class="${n.c}">${n.c === 'ok' ? '✔' : n.c === 'dup' ? '⛔' : 'ℹ'} ${esc(n.t)}</li>`).join('');
    return `<div class="imp-card ${it.done ? 'done' : ''}">
      <div class="imp-head"><span class="rec-ico" style="background:${t.color}22;width:34px;height:34px;font-size:1.1rem">${t.icon}</span>
        <b>${esc(animalName(it))}</b><span class="muted small">${esc(t.label)}</span>
        <span class="conf ${cl}">信頼度 ${Math.round(it.confidence * 100)}%</span>${it.done ? '<span class="badge shared">✔ 登録済み</span>' : ''}</div>
      <dl class="imp-grid">
        <dt>日時</dt><dd>${esc(it.date)} ${esc(it.time || '（時刻不明）')}</dd>
        <dt>場所</dt><dd>${esc(it.address || '不明')} ${it.placeMemo ? `<span class="muted">（${esc(it.placeMemo)}）</span>` : ''}</dd>
        ${it.injuries ? `<dt>けが人</dt><dd>${esc(it.injuries)}</dd>` : ''}
        ${capTxt ? `<dt>捕獲</dt><dd>${esc(capTxt)}</dd>` : ''}
        <dt>内容</dt><dd>${esc(it.description || '')}</dd>
      </dl>
      ${warns ? `<ul class="imp-warn">${warns}</ul>` : ''}
      ${it.done ? '' : `<div class="imp-actions">
        <button class="btn small" data-iedit="${i}">✏ 確認・編集して登録</button>
        <button class="btn small primary" data-isave="${i}" ${it.lat === null ? 'disabled title="位置が未確定です"' : ''}>✅ そのまま登録</button></div>`}
    </div>`;
  }).join('');
  if (remain > 1) html += `<button class="btn primary block" id="importSaveAll">✅ 未登録の${remain}件をすべてそのまま登録</button>`;
  html += '<p class="muted small">※登録した記録は「非公開」になります。公開範囲は記録詳細またはマイページで変更できます。</p>';
  box.innerHTML = html;
}
async function saveImportItem(i, silent) {
  const it = Imp.items[i];
  if (!it || it.done) return;
  if (it.lat === null) { toast('位置が未確定です。「確認・編集して登録」で地点を指定してください', true); return; }
  const r = await api('saveRecord', { record: itemToRecord(it, i) });
  it.done = true; it.savedId = r.record.recordId;
  S.records.unshift(r.record);
  S.records.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  if (!silent) { applyFilter(); renderImportResult(); toast('登録しました（非公開）'); }
}
function editImportItem(i) {
  Imp.returnIdx = i;
  closeModal('importModal');
  const rec = itemToRecord(Imp.items[i], i);
  rec.recordId = '';
  openRecordForm({}, rec);
}

/* ---------------- 共有 ---------------- */
function recordUrl(r) {
  const base = (CFG.PUBLIC_URL || (location.origin + location.pathname)).replace(/[?#].*$/, '');
  return base + '?r=' + encodeURIComponent(r.recordId);
}
function shareSummary(r) {
  const t = typeInfo(r.type);
  return `【くまっぷ】${t.icon}${animalName(r)}の${t.label}\n日時：${r.date} ${r.time || ''}\n場所：${placeText(r)}${r.placeMemo && r.address ? '（' + r.placeMemo + '）' : ''}\n` +
    (r.description ? '状況：' + r.description.slice(0, 80) + (r.description.length > 80 ? '…' : '') + '\n' : '') +
    `詳細（会員ログインで閲覧）：${recordUrl(r)}`;
}
function openShare(r, afterSave) {
  const text = shareSummary(r);
  $('#shareText').value = text;
  $('#lineBtn').href = 'https://line.me/R/msg/text/?' + encodeURIComponent(text);
  const notes = {
    public: '🌍 全員に公開中：リンクを開いた人は、会員登録・ログインなしで詳細を見られます。',
    members: '🪪 登録者全員に公開中：リンクを開いた人は、会員ログインすると詳細を見られます。',
    shared: '👥 指定会員に公開中：リンクを開いた人のうち、公開相手に入っている会員だけがログインして見られます。',
    private: '⚠ この記録は現在「非公開」です。送る前に「👥公開範囲」で公開範囲を変更してください。' + (afterSave ? '（保存完了）' : '')
  };
  const note = notes[r.visibility] || notes.private;
  $('#shareNotice').textContent = note;
  $('#copyUrlBtn').onclick = () => copyText(recordUrl(r));
  $('#copyTextBtn').onclick = () => copyText(text);
  $('#webShareBtn').classList.toggle('hidden', !navigator.share);
  $('#webShareBtn').onclick = () => navigator.share({ title: 'くまっぷ', text, url: recordUrl(r) }).catch(() => { });
  openModal('shareModal');
}

/* ---------------- 公開範囲 ---------------- */
async function loadGroups() {
  try { S.groups = (await api('listGroups')).groups || []; } catch (e) { S.groups = []; }
  S.groups.forEach(g => g.members.forEach(m => S.userNames[m.userId] = m.nickname));
}
async function openVis(r, forceShared) {
  S.visTarget = r;
  S.visBulkIds = null;
  S.visGrantees = (r.grantees || []).slice();
  S.visMode = forceShared ? 'shared' : (r.visibility || 'private');
  $('#visRecordLabel').textContent = `${r.date} ${animalName(r)}（${typeInfo(r.type).label}）・${placeText(r)}`;
  $('#userSearchInput').value = ''; $('#userSearchResult').innerHTML = '';
  renderVis();
  openModal('visModal');
  await loadGroups();
  renderVis();
}
/** チェックした複数記録の公開範囲をまとめて設定（指定会員の選択用） */
async function openVisBulk(ids, mode) {
  S.visTarget = null;
  S.visBulkIds = ids.slice();
  // 選択記録すべてに共通する公開相手を初期値に
  const lists = ids.map(id => (findRec(id) || {}).grantees || []);
  S.visGrantees = lists.length ? lists.reduce((a, b) => a.filter(x => b.indexOf(x) >= 0)) : [];
  S.visMode = mode || 'shared';
  $('#visRecordLabel').innerHTML = `<b>チェックした${ids.length}件</b>の公開範囲をまとめて設定します。<br><span class="muted">※「指定会員」の場合、各記録の公開相手は下のリストに置き換わります。</span>`;
  $('#userSearchInput').value = ''; $('#userSearchResult').innerHTML = '';
  renderVis();
  openModal('visModal');
  await loadGroups();
  renderVis();
}
function renderVis() {
  $$('#visSeg button').forEach(b => b.classList.toggle('on', b.dataset.vis === S.visMode));
  $('#visShared').classList.toggle('hidden', S.visMode !== 'shared');
  const note = $('#visNote');
  note.textContent = VIS_NOTES[S.visMode] || '';
  note.classList.toggle('warn-note', S.visMode === 'public');
  $('#granteeTags').innerHTML = S.visGrantees.length
    ? S.visGrantees.map(id => `<span class="tag">${esc(S.userNames[id] || id)}<button data-rmg="${esc(id)}">×</button></span>`).join('')
    : '<span class="muted small">まだ追加されていません</span>';
  $('#groupChips').innerHTML = S.groups.length
    ? S.groups.map(g => `<button class="chip" data-addgroup="${esc(g.groupId)}">＋${esc(g.name)}（${g.members.length}人）</button>`).join('')
    : '<span class="muted small">グループはマイページで作成できます</span>';
}
async function searchUser(query, resultEl, onAdd) {
  if (!query.trim()) return;
  resultEl.textContent = '検索中…';
  try {
    const r = await api('searchUser', { query });
    if (!r.users.length) { resultEl.textContent = '該当する会員が見つかりません（ユーザーIDかメールアドレスを正確に入力してください）'; return; }
    resultEl.innerHTML = r.users.map(u => `<div class="search-hit"><span>${esc(u.nickname)} <span class="muted">(${esc(u.userId)})</span></span><button class="btn small" data-add="${esc(u.userId)}" data-name="${esc(u.nickname)}">追加</button></div>`).join('');
    resultEl.onclick = e => {
      const b = e.target.closest('[data-add]'); if (!b) return;
      S.userNames[b.dataset.add] = b.dataset.name;
      onAdd(b.dataset.add);
      resultEl.innerHTML = '';
    };
  } catch (e) { resultEl.textContent = e.message; }
}
async function setVisibility(rec, visibility, granteeIds) {
  const r = await api('setVisibility', { recordId: rec.recordId, visibility, granteeIds });
  const target = findRec(rec.recordId);
  if (target) { target.visibility = r.visibility; target.grantees = r.grantees; }
  return r;
}
async function setVisibilityBulk(ids, visibility, granteeIds) {
  const r = await api('setVisibilityBulk', { recordIds: ids, visibility, granteeIds: granteeIds || [] });
  (r.results || []).forEach(x => {
    const t = findRec(x.recordId);
    if (t) { t.visibility = x.visibility; t.grantees = x.grantees; }
  });
  return r;
}
const PUBLIC_CONFIRM = n => `${n > 1 ? `チェックした${n}件の記録` : 'この記録'}を、会員登録していない人も含めて誰でも見られるようにします（写真・動画・位置も公開）。よろしいですか？`;

/* ---------------- マイページ ---------------- */
async function openMyPage() {
  $('#myUserId').textContent = S.user.userId;
  $('#myNickname').value = S.user.nickname;
  switchTab('myRecords');
  openModal('myPageModal');
  await loadGroups();
  await ensureNames(S.records.flatMap(x => x.grantees || []));
  renderMyTable();
  renderGroups();
}
function switchTab(id) {
  $$('#myTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === id));
  $$('#myPageModal .tab-pane').forEach(p => p.classList.toggle('hidden', p.id !== id));
}
function renderMyTable() {
  const mine = myRecords();
  // 削除済みなど存在しないIDは選択から外す
  S.mySel.forEach(id => { if (!mine.some(r => r.recordId === id)) S.mySel.delete(id); });
  $('#myTableBody').innerHTML = mine.length ? mine.map(r => {
    const t = typeInfo(r.type);
    const tags = (r.grantees || []).map(id => `<span>${esc(S.userNames[id] || id)}</span>`).join('');
    const on = S.mySel.has(r.recordId);
    return `<tr data-id="${esc(r.recordId)}" class="${on ? 'sel' : ''}">
      <td><input type="checkbox" class="rowcheck" ${on ? 'checked' : ''} aria-label="選択"></td>
      <td>${esc(r.date)}<br><span class="muted small">${esc(r.time || '')}</span></td>
      <td>${t.icon} ${esc(t.label.replace(/（.*）/, ''))}</td>
      <td>${esc(animalName(r))}</td>
      <td class="small">${esc(placeText(r)).slice(0, 40)}</td>
      <td><select class="vis-select" data-prev="${esc(r.visibility || 'private')}">${Object.entries(VIS).map(([k, v]) =>
        `<option value="${k}" ${k === (r.visibility || 'private') ? 'selected' : ''}>${v.icon} ${v.short}</option>`).join('')}</select></td>
      <td class="grantees"><div class="mini-tags">${tags || '<span class="muted small" style="background:none">なし</span>'}</div><button class="btn small ghost" data-editvis>編集</button></td>
      <td><button class="btn small" data-showdetail>詳細</button></td>
    </tr>`;
  }).join('') : '<tr><td colspan="8" class="empty">まだ自分の記録がありません</td></tr>';
  updateSelUI();
}
function myRecords() { return S.records.filter(r => r.isOwner); }
function selectedMyIds() { return myRecords().map(r => r.recordId).filter(id => S.mySel.has(id)); }
/** 選択件数・全選択チェック（一部選択は中間表示）・ボタン活性を更新 */
function updateSelUI() {
  const total = myRecords().length;
  const n = selectedMyIds().length;
  const c = $('#selCount');
  c.textContent = `${n}件選択中（全${total}件）`;
  c.classList.toggle('has', n > 0);
  const all = $('#checkAll');
  all.checked = total > 0 && n === total;
  all.indeterminate = n > 0 && n < total;
  $('#bulkVisBtn').disabled = n === 0;
  $('#bulkEspBtn').disabled = n === 0;
  $('#selNoneBtn').disabled = n === 0;
  $('#selAllBtn').disabled = total === 0 || n === total;
}
function setAllSelected(on) {
  S.mySel.clear();
  if (on) myRecords().forEach(r => S.mySel.add(r.recordId));
  $$('#myTableBody tr[data-id]').forEach(tr => {
    tr.classList.toggle('sel', on);
    const cb = tr.querySelector('.rowcheck'); if (cb) cb.checked = on;
  });
  updateSelUI();
}
function toggleRowSelected(tr, on) {
  const id = tr.dataset.id;
  if (on) S.mySel.add(id); else S.mySel.delete(id);
  tr.classList.toggle('sel', on);
  const cb = tr.querySelector('.rowcheck'); if (cb) cb.checked = on;
  updateSelUI();
}
function renderGroups() {
  $('#groupList').innerHTML = S.groups.length ? S.groups.map(g => `
    <div class="group-card"><span class="gname">${esc(g.name)}</span>
      <span class="gmem">${g.members.map(m => esc(m.nickname)).join('、') || 'メンバーなし'}</span>
      <button class="btn small" data-editgroup="${esc(g.groupId)}">編集</button>
      <button class="btn small danger" data-delgroup="${esc(g.groupId)}">削除</button></div>`).join('')
    : '<p class="muted small">グループはまだありません</p>';
  renderGroupMembers();
}
function renderGroupMembers() {
  $('#groupMemberTags').innerHTML = S.groupMembers.length
    ? S.groupMembers.map(id => `<span class="tag">${esc(S.userNames[id] || id)}<button data-rmm="${esc(id)}">×</button></span>`).join('')
    : '<span class="muted small">メンバーを検索して追加してください</span>';
}
function resetGroupEdit() {
  $('#groupIdInput').value = ''; $('#groupNameInput').value = ''; S.groupMembers = [];
  $('#groupEditTitle').textContent = '新しいグループ'; $('#groupSearchResult').innerHTML = '';
  renderGroupMembers();
}

/* ---------------- 設定画面 ---------------- */
function modelBadgeText() {
  const p = Settings.data.profile;
  const prof = CFG.MODEL_PROFILES[p];
  const th = { low: '低', mid: '中', high: '高', custom: Settings.data.budget + 'tok' }[Settings.data.thinking];
  const model = p === 'auto' ? `自動（${Settings.modelOf('hydrogen')} / ${Settings.modelOf('neon')} / ${Settings.modelOf('carbon')}）` : `${prof.name}：${Settings.modelOf(p)}`;
  return `Gemini ${prof.label} ｜ ${model} ｜ 思考:${th}`;
}
function refreshBadges() {
  $$('.js-version').forEach(e => e.textContent = 'v' + CFG.VERSION);
  const t = modelBadgeText();
  const mb = $('#modelBadge'); if (mb) { mb.textContent = '🤖 ' + t; mb.title = t; }
  const am = $('#aboutModel'); if (am) am.textContent = t;
}
let tmpProfile, tmpThinking;
function openSettings() {
  const d = Settings.data;
  $('#gasUrlInput').value = d.gasUrl;
  $$('.api-key').forEach(i => i.value = d.keys[+i.dataset.idx] || '');
  tmpProfile = d.profile; tmpThinking = d.thinking;
  $('#budgetInput').value = d.budget;
  $$('.model-override').forEach(i => { i.value = d.overrides[i.dataset.p] || ''; i.placeholder = CFG.MODEL_PROFILES[i.dataset.p].model; });
  $('#ttsModelInput').value = d.ttsModel || ''; $('#ttsModelInput').placeholder = CFG.TTS_MODEL;
  $('#voiceSelect').innerHTML = CFG.TTS_VOICES.map(v => `<option ${v === d.voice ? 'selected' : ''}>${v}</option>`).join('');
  $('#gasTestResult').textContent = ''; $('#keyTestResult').textContent = '';
  renderProfileCards(); renderThinking();
  refreshBadges();
}
function renderProfileCards() {
  $('#profileCards').innerHTML = Object.entries(CFG.MODEL_PROFILES).map(([k, p]) => `
    <button type="button" class="pcard ${k === tmpProfile ? 'on' : ''}" data-profile="${k}">
      <b>${esc(p.label)}</b><small>${esc(p.sub)}${p.name !== 'Auto' ? ' ｜ ' + esc(p.name) : ''}</small>
      <span class="pm">${k === 'auto' ? 'タスクに応じて自動ルーティング' : esc(Settings.data.overrides[k] || p.model)}</span>
    </button>`).join('');
}
function renderThinking() {
  $$('#thinkingSeg button').forEach(b => b.classList.toggle('on', b.dataset.thinking === tmpThinking));
  $('#budgetWrap').classList.toggle('hidden', tmpThinking !== 'custom');
}
function collectSettings() {
  const d = Settings.data;
  d.gasUrl = $('#gasUrlInput').value.trim();
  d.keys = $$('.api-key').sort((a, b) => a.dataset.idx - b.dataset.idx).map(i => i.value.trim());
  d.profile = tmpProfile; d.thinking = tmpThinking;
  d.budget = Math.max(128, Math.min(32768, Number($('#budgetInput').value) || 4096));
  $$('.model-override').forEach(i => { const v = i.value.trim(); if (v) d.overrides[i.dataset.p] = v; else delete d.overrides[i.dataset.p]; });
  d.ttsModel = $('#ttsModelInput').value.trim() || CFG.TTS_MODEL;
  d.voice = $('#voiceSelect').value;
}

/* ---------------- 認証画面 ---------------- */
function showAuth(pane) {
  $('#appView').classList.add('hidden');
  $('#authView').classList.remove('hidden');
  ['loginForm', 'registerForm', 'tempPwPane', 'forgotForm', 'forceChangeForm'].forEach(id =>
    document.getElementById(id).classList.toggle('hidden', id !== ({ login: 'loginForm', register: 'registerForm', temp: 'tempPwPane', forgot: 'forgotForm', force: 'forceChangeForm' }[pane])));
}
function saveSession() { localStorage.setItem(LS_SESSION, JSON.stringify({ token: S.token, user: S.user })); }
/** ゲスト閲覧（ログインなし・一般公開の記録のみ） */
async function enterGuest(pendingId) {
  S.guest = true; S.token = null; S.user = null; S.records = [];
  document.body.classList.add('guest');
  $('#guestBadge').classList.remove('hidden');
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  initMap();
  refreshBadges();
  setTimeout(() => map.invalidateSize(), 100);
  // 一般公開は件数が少ない想定なので全期間表示
  S.period = 'all';
  $$('#periodSeg button').forEach(x => x.classList.toggle('on', x.dataset.period === 'all'));
  $('#customRange').classList.add('hidden');
  await loadRecords();
  if (pendingId) {
    sessionStorage.removeItem('kumap_pending_r');
    history.replaceState(null, '', location.pathname);
    try {
      const r = (await api('getRecord', { recordId: pendingId })).record;
      if (!findRec(r.recordId)) { S.records.push(r); applyFilter(); }
      openDetail(r.recordId);
    } catch (e) {
      sessionStorage.setItem('kumap_pending_r', pendingId);
      leaveGuest();
      toast('この記録を見るにはログインが必要です', true);
    }
  }
}
function leaveGuest() {
  S.guest = false; S.records = [];
  document.body.classList.remove('guest');
  $('#guestBadge').classList.add('hidden');
  if (markerLayer) markerLayer.clearLayers();
  $$('.modal.open').forEach(m => closeModal(m.id));
  showAuth('login');
}
async function enterApp() {
  if (S.user.mustChange) { showAuth('force'); return; }
  S.guest = false;
  document.body.classList.remove('guest');
  $('#guestBadge').classList.add('hidden');
  $('#authView').classList.add('hidden');
  $('#appView').classList.remove('hidden');
  initMap();
  refreshBadges();
  setTimeout(() => map.invalidateSize(), 100);
  await loadRecords();
  if (!localStorage.getItem(LS_HELP_SEEN)) { openModal('helpModal'); localStorage.setItem(LS_HELP_SEEN, '1'); }
  const pending = new URLSearchParams(location.search).get('r') || sessionStorage.getItem('kumap_pending_r');
  if (pending) {
    sessionStorage.removeItem('kumap_pending_r');
    history.replaceState(null, '', location.pathname);
    openDetail(pending);
  }
}
async function logout() {
  try { await api('logout'); } catch (e) { }
  S.token = null; S.user = null; S.records = []; S.guest = false;
  document.body.classList.remove('guest');
  localStorage.removeItem(LS_SESSION);
  mediaCache.forEach(u => URL.revokeObjectURL(u)); mediaCache.clear();
  Player.stop(); Speech.stop();
  showAuth('login');
}

/* ---------------- イベント結線 ---------------- */
function bind() {
  // パスワード表示切替（全欄共通）
  document.addEventListener('click', e => {
    const t = e.target.closest('.pw-toggle'); if (!t) return;
    const inp = t.parentElement.querySelector('input');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    t.classList.toggle('on', show);
    t.textContent = show ? '🙈' : '👁';
    t.setAttribute('aria-label', show ? 'パスワードを隠す' : 'パスワードを表示');
  });
  // モーダル開閉
  document.addEventListener('click', e => {
    const o = e.target.closest('[data-open]');
    if (o) { if (o.dataset.open === 'settingsModal') openSettings(); openModal(o.dataset.open); }
    const c = e.target.closest('[data-close]');
    if (c) {
      const m = c.closest('.modal'); closeModal(m.id);
      if (m.id === 'recordModal') {
        Speech.stop(); if (pickMarker) { map.removeLayer(pickMarker); pickMarker = null; }
        if (Imp.returnIdx !== null) { Imp.returnIdx = null; openModal('importModal'); } // 取り込み結果に戻る
      }
    }
    if (e.target.classList.contains('modal') && e.target.id !== 'recordModal') closeModal(e.target.id);
    const a = e.target.closest('[data-auth]');
    if (a) { e.preventDefault(); showAuth(a.dataset.auth); }
    if (e.target.closest('.js-logout')) { e.preventDefault(); logout(); }
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') $$('.modal.open').forEach(m => { if (m.id !== 'recordModal') closeModal(m.id); }); });

  // ログイン
  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const f = e.target;
    loading(true, 'ログイン中…');
    try {
      const r = await api('login', { email: f.email.value, password: f.password.value }, { noToken: true });
      S.token = r.token; S.user = r.user; saveSession();
      f.password.value = '';
      if (r.user.mustChange) { showAuth('force'); $('#forceChangeForm').currentPassword.focus(); }
      else await enterApp();
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });
  // 登録（同意チェックで活性化）
  const agrees = $$('#registerForm .agree');
  agrees.forEach(c => c.addEventListener('change', () => { $('#registerBtn').disabled = !agrees.every(x => x.checked); }));
  $('#registerForm').addEventListener('submit', async e => {
    e.preventDefault();
    if (!agrees.every(x => x.checked)) return;
    const f = e.target;
    loading(true, '登録中…');
    try {
      const r = await api('register', {
        email: f.email.value, nickname: f.nickname.value,
        agreements: { notice: f.notice.checked, disclaimer: f.disclaimer.checked, selfResponsibility: f.selfResponsibility.checked, betweenParties: f.betweenParties.checked }
      }, { noToken: true });
      $('#tempPwText').textContent = r.tempPassword;
      $('#tempUserId').textContent = r.userId;
      $('#tempMailNote').textContent = r.mailed ? '同じ内容を登録メールアドレスにも送信しました。' : '（メール送信に失敗しました。必ずメモしてください）';
      $('#loginForm').email.value = f.email.value;
      f.reset(); $('#registerBtn').disabled = true;
      showAuth('temp');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });
  $('#copyTempPw').addEventListener('click', () => copyText($('#tempPwText').textContent));
  $('#guestBtn').addEventListener('click', () => {
    if (!Settings.data.gasUrl) { openSettings(); openModal('settingsModal'); toast('先にGAS WebアプリURLを設定してください'); return; }
    enterGuest(sessionStorage.getItem('kumap_pending_r'));
  });
  $('#toLoginBtn').addEventListener('click', leaveGuest);
  // 再発行
  $('#forgotForm').addEventListener('submit', async e => {
    e.preventDefault();
    loading(true, '送信中…');
    try {
      const r = await api('forgotPassword', { email: e.target.email.value }, { noToken: true });
      toast(r.message);
      $('#loginForm').email.value = e.target.email.value;
      showAuth('login');
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  });
  // 強制パスワード変更
  const pwChange = async (f, after) => {
    if (f.newPassword.value !== f.newPassword2.value) { toast('確認用パスワードが一致しません', true); return; }
    loading(true, '変更中…');
    try {
      const r = await api('changePassword', { currentPassword: f.currentPassword.value, newPassword: f.newPassword.value });
      S.user = r.user; saveSession(); f.reset();
      toast('パスワードを変更しました');
      after && after();
    } catch (err) { toast(err.message, true); }
    finally { loading(false); }
  };
  $('#forceChangeForm').addEventListener('submit', e => { e.preventDefault(); pwChange(e.target, enterApp); });
  $('#changePwForm').addEventListener('submit', e => { e.preventDefault(); pwChange(e.target); });

  // フィルター
  $('#periodSeg').addEventListener('click', e => {
    const b = e.target.closest('[data-period]'); if (!b) return;
    $$('#periodSeg button').forEach(x => x.classList.toggle('on', x === b));
    S.period = b.dataset.period;
    $('#customRange').classList.toggle('hidden', S.period !== 'custom');
    if (S.period === 'custom' && !$('#fromDate').value) { $('#fromDate').value = todayStr(-30); $('#toDate').value = todayStr(); S.from = $('#fromDate').value; S.to = $('#toDate').value; }
    applyFilter();
  });
  ['fromDate', 'toDate'].forEach(id => $('#' + id).addEventListener('change', () => { S.from = $('#fromDate').value; S.to = $('#toDate').value; applyFilter(); }));
  $('#typeChips').addEventListener('click', e => {
    const b = e.target.closest('[data-type]'); if (!b) return;
    b.classList.toggle('on'); S.types[b.classList.contains('on') ? 'add' : 'delete'](b.dataset.type); applyFilter();
  });
  $('#animalChips').addEventListener('click', e => {
    const b = e.target.closest('[data-animal]'); if (!b) return;
    b.classList.toggle('on'); S.animals[b.classList.contains('on') ? 'add' : 'delete'](b.dataset.animal); applyFilter();
  });
  $('#recList').addEventListener('click', e => {
    const li = e.target.closest('[data-id]'); if (!li) return;
    if (isMobile() && currentPanel() === 'list') setPanel('half'); // 詳細を閉じたら地図で位置が見えるように
    openDetail(li.dataset.id);
  });
  $('#viewToggle').addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) setPanel(b.dataset.view); });
  $('#backToMapBtn').addEventListener('click', () => setPanel('map'));
  window.addEventListener('resize', () => $('#backToMapBtn').classList.toggle('hidden', !(isMobile() && currentPanel() === 'list')));
  $('#reloadBtn').addEventListener('click', () => loadRecords());
  $('#ttsReportBtn').addEventListener('click', () => narrateRecords(S.filtered, '🔊 出没状況を読み上げ中…'));
  $('#ttsStopBtn').addEventListener('click', () => Player.stop());
  $('#panelHandle').addEventListener('click', () => {
    setPanel({ map: 'half', half: 'list', list: 'map' }[currentPanel()]);
  });
  $('#modelBadge').addEventListener('click', () => { openSettings(); openModal('settingsModal'); });

  // 記録追加
  $('#mapAddBtn').addEventListener('click', () => { startPick(); toast('地図をタップして地点を選んでください'); });
  $('#cancelPick').addEventListener('click', endPick);
  // AI取り込み
  $('#importBtn').addEventListener('click', openImport);
  $('#importTabs').addEventListener('click', e => { const b = e.target.closest('[data-itab]'); if (b) switchImportTab(b.dataset.itab); });
  $('#importPickBtn').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', e => { const fs = Array.from(e.target.files || []); e.target.value = ''; addImportPhotos(fs); });
  $('#importGrid').addEventListener('click', e => { const b = e.target.closest('[data-irm]'); if (b) { Imp.photos.splice(+b.dataset.irm, 1); renderImportPhotos(); } });
  $('#importRunBtn').addEventListener('click', runImport);
  $('#photoToSearchBtn').addEventListener('click', () => {
    if (!donePhotos().length) { toast('先に写真を選んでください'); return; }
    switchImportTab('search'); $('#newsUsePhoto').checked = true; runNewsSearch();
  });
  $('#newsResult').addEventListener('change', e => { const c = e.target.closest('[data-nsel]'); if (c) toggleNewsSel(c.dataset.nsel, c.checked); });
  $('#newsResult').addEventListener('click', e => { if (e.target.closest('#newsExtractBtn')) runNewsExtract(); });
  $('#importResult').addEventListener('click', async e => {
    const ed = e.target.closest('[data-iedit]');
    if (ed) { editImportItem(+ed.dataset.iedit); return; }
    const sv = e.target.closest('[data-isave]');
    if (sv) {
      const it = Imp.items[+sv.dataset.isave];
      if (it.notes.some(n => n.c === 'dup' && n.id) && !confirm('登録済みの記録と重複している可能性があります。登録しますか？')) return;
      loading(true, '登録中…');
      try { await saveImportItem(+sv.dataset.isave); } catch (err) { toast(err.message, true); } finally { loading(false); }
      return;
    }
    if (e.target.closest('#importSaveAll')) {
      const idx = Imp.items.map((x, i) => i).filter(i => !Imp.items[i].done && Imp.items[i].lat !== null);
      if (!confirm(`${idx.length}件をそのまま登録します。よろしいですか？`)) return;
      loading(true, `${idx.length}件を登録中…`);
      let n = 0;
      try { for (const i of idx) { await saveImportItem(i, true); n++; } }
      catch (err) { toast(err.message, true); }
      finally { loading(false); applyFilter(); renderImportResult(); if (n) toast(`${n}件を登録しました（非公開）`); }
    }
  });
  $('#gpsAddBtn').addEventListener('click', async () => {
    loading(true, '現在地を取得中…');
    try { const p = await getGPS(); map.setView([p.lat, p.lng], 15); openRecordForm(p); }
    catch (e) { toast(e.message + '。地図で地点を選んでください', true); startPick(); }
    finally { loading(false); }
  });
  $('#typeRadios').addEventListener('click', e => { const c = e.target.closest('[data-type]'); if (c) setFormType(c.dataset.type); });
  $('#animalSelect').addEventListener('change', e => $('#animalOtherWrap').classList.toggle('hidden', e.target.value !== 'その他'));
  $('#formGpsBtn').addEventListener('click', async () => {
    const f = $('#recordForm');
    try {
      const p = await getGPS();
      f.lat.value = p.lat.toFixed(6); f.lng.value = p.lng.toFixed(6);
      f.address.value = await reverseGeocode(p.lat, p.lng);
      if (pickMarker) pickMarker.setLatLng([p.lat, p.lng]);
    } catch (e) { toast(e.message, true); }
  });
  ['lat', 'lng'].forEach(n => $('#recordForm')[n].addEventListener('change', async () => {
    const f = $('#recordForm'); const la = +f.lat.value, ln = +f.lng.value;
    if (isFinite(la) && isFinite(ln) && la && ln) { f.address.value = await reverseGeocode(la, ln); if (pickMarker) pickMarker.setLatLng([la, ln]); }
  }));
  $('#pickMediaBtn').addEventListener('click', () => $('#mediaInput').click());
  $('#mediaInput').addEventListener('change', e => { const files = Array.from(e.target.files || []); e.target.value = ''; handleFiles(files); });
  $('#mediaGrid').addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { S.formMedia.splice(+rm.dataset.rm, 1); renderFormMedia(); }
  });
  $('#aiAnalyzeBtn').addEventListener('click', analyzeMedia);
  $('#aiApplyBtn').addEventListener('click', () => {
    const f = $('#recordForm');
    f.description.value = (f.description.value ? f.description.value.trim() + '\n\n' : '') + '【AI解析】' + f.aiSummary.value.trim();
    toast('状況説明に反映しました');
  });
  $('#micBtn').addEventListener('click', e => {
    const btn = e.currentTarget;
    if (Speech.active) Speech.stop();
    else Speech.start($('#recordForm').description, btn);
  });
  $('#recordForm').addEventListener('submit', saveRecord);

  // 公開範囲モーダル
  $('#visSeg').addEventListener('click', e => { const b = e.target.closest('[data-vis]'); if (b) { S.visMode = b.dataset.vis; renderVis(); } });
  $('#granteeTags').addEventListener('click', e => { const b = e.target.closest('[data-rmg]'); if (b) { S.visGrantees = S.visGrantees.filter(x => x !== b.dataset.rmg); renderVis(); } });
  $('#groupChips').addEventListener('click', e => {
    const b = e.target.closest('[data-addgroup]'); if (!b) return;
    const g = S.groups.find(x => x.groupId === b.dataset.addgroup);
    g.members.forEach(m => { if (S.visGrantees.indexOf(m.userId) < 0) S.visGrantees.push(m.userId); });
    S.visMode = 'shared'; renderVis();
  });
  const doUserSearch = () => searchUser($('#userSearchInput').value, $('#userSearchResult'), id => {
    if (S.visGrantees.indexOf(id) < 0) S.visGrantees.push(id); S.visMode = 'shared'; renderVis(); $('#userSearchInput').value = '';
  });
  $('#userSearchBtn').addEventListener('click', doUserSearch);
  $('#userSearchInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doUserSearch(); } });
  $('#saveVisBtn').addEventListener('click', async () => {
    if (S.visMode === 'shared' && !S.visGrantees.length) { toast('公開する会員を1人以上追加してください', true); return; }
    if (S.visBulkIds) {
      const ids = S.visBulkIds;
      if (S.visMode === 'public' && !confirm(PUBLIC_CONFIRM(ids.length))) return;
      loading(true, `${ids.length}件を一括変更中…`);
      try {
        const r = await setVisibilityBulk(ids, S.visMode, S.visGrantees);
        closeModal('visModal'); applyFilter(); renderMyTable();
        toast(`${r.updated}件を「${VIS[S.visMode].label}」にしました` + (r.skipped ? `（${r.skipped}件は対象外）` : ''));
      } catch (e) { toast(e.message, true); }
      finally { loading(false); S.visBulkIds = null; }
      return;
    }
    if (S.visMode === 'public' && S.visTarget.visibility !== 'public' && !confirm(PUBLIC_CONFIRM(1))) return;
    loading(true, '保存中…');
    try {
      await setVisibility(S.visTarget, S.visMode, S.visGrantees);
      closeModal('visModal'); applyFilter();
      if ($('#myPageModal').classList.contains('open')) renderMyTable();
      if ($('#detailModal').classList.contains('open')) openDetail(S.visTarget.recordId);
      toast(S.visMode === 'shared' ? `${S.visGrantees.length}人に公開しました` : `「${VIS[S.visMode].label}」にしました`);
    } catch (e) { toast(e.message, true); }
    finally { loading(false); }
  });

  // マイページ
  $('#openMyPage').addEventListener('click', openMyPage);
  $('#myTabs').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) switchTab(b.dataset.tab); });
  $('#copyMyId').addEventListener('click', () => copyText(S.user.userId));
  $('#saveNickBtn').addEventListener('click', async () => {
    try { const r = await api('updateProfile', { nickname: $('#myNickname').value }); S.user = r.user; saveSession(); toast('ニックネームを保存しました'); }
    catch (e) { toast(e.message, true); }
  });
  // チェック：全選択・選択解除
  $('#checkAll').addEventListener('change', e => setAllSelected(e.target.checked));
  $('#selAllBtn').addEventListener('click', () => setAllSelected(true));
  $('#selNoneBtn').addEventListener('click', () => setAllSelected(false));
  $('#myTableBody').addEventListener('change', async e => {
    const sel = e.target;
    if (sel.classList.contains('rowcheck')) { toggleRowSelected(sel.closest('tr'), sel.checked); return; }
    if (!sel.classList.contains('vis-select')) return;
    const tr = sel.closest('tr'); const r = findRec(tr.dataset.id);
    const prev = sel.dataset.prev, next = sel.value;
    if (next === 'shared' && !(r.grantees || []).length) { sel.value = prev; openVis(r, true); return; }
    if (next === 'public' && !confirm(PUBLIC_CONFIRM(1))) { sel.value = prev; return; }
    sel.disabled = true;
    try {
      await setVisibility(r, next, r.grantees || []);
      sel.dataset.prev = next;
      applyFilter(); toast(`「${VIS[next].label}」にしました`);
    } catch (err) { sel.value = prev; toast(err.message, true); }
    finally { sel.disabled = false; }
  });
  $('#myTableBody').addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const r = findRec(tr.dataset.id);
    if (e.target.closest('[data-editvis]')) { openVis(r); return; }
    if (e.target.closest('[data-showdetail]')) { closeModal('myPageModal'); openDetail(r.recordId); return; }
    // 行のどこをタップしてもチェック切替（入力部品は除く）
    if (e.target.closest('input,select,button,a,label')) return;
    toggleRowSelected(tr, !S.mySel.has(tr.dataset.id));
  });
  // チェックした記録の公開範囲を一括変更
  $('#bulkVisBtn').addEventListener('click', async () => {
    const ids = selectedMyIds();
    const vis = $('#bulkVis').value;
    if (!ids.length) { toast('記録をチェックしてください'); return; }
    if (vis === 'shared') { openVisBulk(ids, 'shared'); return; }   // 公開相手を選ぶ画面へ
    if (vis === 'public' && !confirm(PUBLIC_CONFIRM(ids.length))) return;
    loading(true, `${ids.length}件を一括変更中…`);
    try {
      const r = await setVisibilityBulk(ids, vis, []);
      renderMyTable(); applyFilter();
      toast(`${r.updated}件を「${VIS[vis].label}」にしました` + (r.skipped ? `（${r.skipped}件は対象外）` : ''));
    } catch (e) { toast(e.message, true); } finally { loading(false); }
  });
  // チェックした記録からルート書き出し
  $('#bulkEspBtn').addEventListener('click', () => {
    const ids = selectedMyIds();
    if (!ids.length) { toast('記録を選択してください（2件以上でルートになります）'); return; }
    exportEarthStudio(ids.map(findRec));
  });
  // グループ
  $('#groupList').addEventListener('click', async e => {
    const ed = e.target.closest('[data-editgroup]');
    if (ed) {
      const g = S.groups.find(x => x.groupId === ed.dataset.editgroup);
      $('#groupIdInput').value = g.groupId; $('#groupNameInput').value = g.name;
      S.groupMembers = g.members.map(m => m.userId); $('#groupEditTitle').textContent = 'グループを編集';
      renderGroupMembers();
    }
    const del = e.target.closest('[data-delgroup]');
    if (del && confirm('このグループを削除しますか？（記録の公開設定はそのままです）')) {
      try { await api('deleteGroup', { groupId: del.dataset.delgroup }); await loadGroups(); renderGroups(); renderMyTable(); toast('削除しました'); }
      catch (err) { toast(err.message, true); }
    }
  });
  $('#groupMemberTags').addEventListener('click', e => { const b = e.target.closest('[data-rmm]'); if (b) { S.groupMembers = S.groupMembers.filter(x => x !== b.dataset.rmm); renderGroupMembers(); } });
  const doGroupSearch = () => searchUser($('#groupSearchInput').value, $('#groupSearchResult'), id => {
    if (S.groupMembers.indexOf(id) < 0) S.groupMembers.push(id); renderGroupMembers(); $('#groupSearchInput').value = '';
  });
  $('#groupSearchBtn').addEventListener('click', doGroupSearch);
  $('#groupSearchInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); doGroupSearch(); } });
  $('#groupResetBtn').addEventListener('click', resetGroupEdit);
  $('#saveGroupBtn').addEventListener('click', async () => {
    try {
      await api('saveGroup', { groupId: $('#groupIdInput').value || undefined, name: $('#groupNameInput').value, memberIds: S.groupMembers });
      await loadGroups(); resetGroupEdit(); renderGroups(); renderMyTable(); toast('グループを保存しました');
    } catch (e) { toast(e.message, true); }
  });

  // 設定
  $('#profileCards').addEventListener('click', e => { const b = e.target.closest('[data-profile]'); if (b) { tmpProfile = b.dataset.profile; renderProfileCards(); } });
  $('#thinkingSeg').addEventListener('click', e => { const b = e.target.closest('[data-thinking]'); if (b) { tmpThinking = b.dataset.thinking; renderThinking(); } });
  $('#saveSettingsBtn').addEventListener('click', () => {
    collectSettings(); Settings.save(); refreshBadges(); renderProfileCards();
    closeModal('settingsModal'); toast('設定を保存しました');
  });
  $('#testGasBtn').addEventListener('click', async () => {
    const url = $('#gasUrlInput').value.trim();
    $('#gasTestResult').textContent = '接続中…';
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'ping' }) });
      const j = await r.json();
      $('#gasTestResult').textContent = j.ok ? `✅ 接続OK（サーバー v${j.version}）` : '❌ ' + j.error;
    } catch (e) { $('#gasTestResult').textContent = '❌ 接続できません（URL・デプロイ設定「全員」を確認）'; }
  });
  $('#testKeyBtn').addEventListener('click', async () => {
    if (!S.token) { $('#keyTestResult').textContent = 'ログイン後にテストできます'; return; }
    collectSettings();
    $('#keyTestResult').textContent = 'テスト中…';
    try {
      const r = await api('gemini', { keys: Settings.data.keys, model: Settings.modelOf('hydrogen'), thinking: 'low', prompt: '「OK」とだけ返答してください。' });
      updateKeyStatus(r);
      $('#keyTestResult').textContent = `✅ 第${r.keyPriority}優先キーで応答OK（${r.model}）` + (r.fallbackErrors.length ? ' ／ ' + r.fallbackErrors.join(' / ') : '');
    } catch (e) { $('#keyTestResult').textContent = '❌ ' + e.message; }
  });
  $('#testTtsBtn').addEventListener('click', async () => {
    if (!S.token) { toast('ログイン後に試聴できます'); return; }
    collectSettings();
    loading(true, '音声を合成中…');
    try { await speak('こちらは、くまっぷです。クマを見かけたら、近づかずに、すぐに離れてください。', '🔊 試聴中…'); }
    catch (e) { toast(e.message, true); } finally { loading(false); }
  });
}

/* ---------------- 起動 ---------------- */
async function boot() {
  buildFilterChips();
  buildFormStatic();
  bind();
  refreshBadges();
  const pendingR = new URLSearchParams(location.search).get('r');
  if (pendingR) sessionStorage.setItem('kumap_pending_r', pendingR);
  let sess = null;
  try { sess = JSON.parse(localStorage.getItem(LS_SESSION) || 'null'); } catch (e) { }
  if (!Settings.data.gasUrl) {
    showAuth('login');
    setTimeout(() => { openSettings(); openModal('settingsModal'); toast('はじめにGAS WebアプリURLを設定してください'); }, 300);
    return;
  }
  if (sess && sess.token) {
    S.token = sess.token; S.user = sess.user;
    try {
      const r = await api('me');
      S.user = r.user; saveSession();
      await enterApp();
      return;
    } catch (e) { S.token = null; localStorage.removeItem(LS_SESSION); }
  }
  if (pendingR) {
    // 共有リンク：まずログインなしで開けるか（全員公開か）を試す
    await enterGuest(pendingR);
    return;
  }
  showAuth('login');
  if (!localStorage.getItem(LS_HELP_SEEN)) { openModal('helpModal'); localStorage.setItem(LS_HELP_SEEN, '1'); }
}
document.addEventListener('DOMContentLoaded', boot);
})();
