/**
 * くまっぷ 設定ファイル
 * ここで既定値を設定します。設定画面で保存した値（LocalStorage）が優先されます。
 */
window.APP_CONFIG = {
  APP_NAME: 'くまっぷ',
  APP_SUBTITLE: '野生動物 出没・捕獲記録マップ',
  VERSION: '1.2.2',

  // GAS WebアプリURL（https://script.google.com/macros/s/xxxx/exec）
  GAS_URL: 'https://script.google.com/macros/s/AKfycbzEd1fkXCCS8uIB3Tlxk1XFlERGClWko7CFgTu9jweEDT2QEgGouCS_UHRuQ0rVh6_x7w/exec',

  // 公開URL（LINE共有リンクの基点。空なら現在のURLを使用）
  PUBLIC_URL: 'https://kenken6291.github.io/kumap/',

  // 地図の初期表示（東北地方中心）
  MAP_DEFAULT: { lat: 39.7, lng: 140.6, zoom: 8 },

  // Gemini モデルプロファイル（UI表示名 → 実モデルID）
  // モデルIDは設定画面の「詳細：モデルID上書き」で変更できます
  MODEL_PROFILES: {
    auto:     { label: '自動モード',            sub: 'ユーザーのニーズに適応', name: 'Auto',        model: '' },
    hydrogen: { label: '日々の暮らしをサポート', sub: '軽量・高速応答',         name: '4 Hydrogen',  model: 'gemini-3.5-flash-lite' },
    neon:     { label: '詳細な分析（New）',      sub: '高精度分析',             name: '4 Neon',      model: 'gemini-3.8-flash' },
    carbon:   { label: 'コードと複雑な作業',      sub: '高度推論',               name: '4 Carbon',    model: 'gemini-4-argon' }
  },
  DEFAULT_PROFILE: 'auto',
  DEFAULT_THINKING: 'mid',           // low / mid / high

  // Gemini TTS
  TTS_MODEL: 'gemini-3.8-flash-tts',
  TTS_VOICES: ['Kore', 'Puck', 'Charon', 'Aoede', 'Fenrir', 'Leda', 'Orus', 'Zephyr'],
  DEFAULT_VOICE: 'Kore',

  // アップロード制限
  IMAGE_MAX_PX: 1600,
  VIDEO_MAX_MB: 20,

  // 動物の種類
  ANIMALS: ['ツキノワグマ', 'ヒグマ', 'イノシシ', 'シカ', 'サル', 'その他'],

  // 記録種別
  TYPES: {
    sighting: { label: '目撃・出没確認', icon: '⚠️', color: '#e8590c' },
    trace:    { label: '痕跡（足跡・フン等）', icon: '🐾', color: '#9c6b30' },
    capture:  { label: '捕獲情報', icon: '🪤', color: '#1c7ed6' }
  }
};
