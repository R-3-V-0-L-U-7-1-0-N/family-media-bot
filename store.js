const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const DEFAULT_PREFS = {
  quality: 'hd',      // 'hd' | 'sd'
  autoClean: false,   // مسح رسالة اللينك الأصلية بعد التحميل
  showCaption: true,  // إظهار اسم صاحب الفيديو والعنوان
};

let state = {
  users: {},
  stats: {
    totalDownloads: 0,
    failedDownloads: 0,
    byPlatform: { tiktok: 0, instagram: 0, youtube: 0, facebook: 0, x: 0, other: 0 },
    lastError: null,
  },
};

function loadStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        state = {
          users: parsed.users || {},
          stats: {
            ...state.stats,
            ...(parsed.stats || {}),
            byPlatform: {
              ...state.stats.byPlatform,
              ...(parsed.stats?.byPlatform || {}),
            },
          },
        };
      }
    }
  } catch (err) {
    console.warn('Could not load store.json, starting fresh:', err.message);
  }
}

function saveStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STORE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not persist store.json:', err.message);
  }
}

function ensureUser(userId) {
  const key = String(userId);
  if (!state.users[key]) {
    state.users[key] = {
      prefs: { ...DEFAULT_PREFS },
      watchLater: [],
    };
  } else {
    state.users[key].prefs = { ...DEFAULT_PREFS, ...(state.users[key].prefs || {}) };
    state.users[key].watchLater = Array.isArray(state.users[key].watchLater)
      ? state.users[key].watchLater
      : [];
  }
  return state.users[key];
}

function getUserPrefs(userId) {
  return ensureUser(userId).prefs;
}

function updateUserPref(userId, field, value) {
  const user = ensureUser(userId);
  user.prefs[field] = value;
  saveStore();
  return user.prefs;
}

function getWatchLater(userId) {
  return ensureUser(userId).watchLater;
}

function addWatchLater(userId, url) {
  const user = ensureUser(userId);
  if (!user.watchLater.includes(url)) {
    user.watchLater.push(url);
    if (user.watchLater.length > 25) {
      user.watchLater.shift();
    }
    saveStore();
    return true;
  }
  return false;
}

function clearWatchLater(userId) {
  const user = ensureUser(userId);
  const items = [...user.watchLater];
  user.watchLater = [];
  saveStore();
  return items;
}

function recordSuccess(platform) {
  state.stats.totalDownloads += 1;
  const p = state.stats.byPlatform[platform] !== undefined ? platform : 'other';
  state.stats.byPlatform[p] += 1;
  saveStore();
}

function recordFailure(reason) {
  state.stats.failedDownloads += 1;
  state.stats.lastError = {
    time: new Date().toISOString(),
    reason: String(reason || '').slice(0, 220),
  };
  saveStore();
}

function getStats() {
  return state.stats;
}

loadStore();

module.exports = {
  getUserPrefs,
  updateUserPref,
  getWatchLater,
  addWatchLater,
  clearWatchLater,
  recordSuccess,
  recordFailure,
  getStats,
};
