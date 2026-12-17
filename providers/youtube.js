const fs = require('fs');
const path = require('path');
const ytdl = require('@distube/ytdl-core');

const MAX_BYTES = 49 * 1024 * 1024;
const SESSION_PATH = path.join(__dirname, '..', 'data', 'yt-session.json');

let runtimeSession = {
  email: (process.env.YT_EMAIL || '').trim(),
  password: (process.env.YT_PASSWORD || '').trim(),
  cookie: (process.env.YOUTUBE_COOKIES || '').trim(),
  updatedAt: null,
};

function loadSavedSession() {
  try {
    if (fs.existsSync(SESSION_PATH)) {
      const raw = fs.readFileSync(SESSION_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        runtimeSession = {
          email: (parsed.email || runtimeSession.email || '').trim(),
          password: (parsed.password || runtimeSession.password || '').trim(),
          cookie: (parsed.cookie || runtimeSession.cookie || '').trim(),
          updatedAt: parsed.updatedAt || null,
        };
      }
    }
  } catch (err) {
    console.warn('Could not load saved YouTube session:', err.message);
  }
}

function saveSession({ email, password, cookie }) {
  if (typeof email === 'string' && email.trim()) {
    runtimeSession.email = email.trim();
  }
  if (typeof password === 'string' && password.trim()) {
    runtimeSession.password = password.trim();
  }
  if (typeof cookie === 'string') {
    runtimeSession.cookie = cookie.trim();
  }
  runtimeSession.updatedAt = new Date().toISOString();

  try {
    const dir = path.dirname(SESSION_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(SESSION_PATH, JSON.stringify(runtimeSession, null, 2), 'utf8');
  } catch (err) {
    console.warn('Could not persist YouTube session:', err.message);
  }
}

function getSessionInfo() {
  return {
    hasEmail: Boolean(runtimeSession.email),
    email: runtimeSession.email || '',
    hasPassword: Boolean(runtimeSession.password),
    hasCookie: Boolean(runtimeSession.cookie),
    updatedAt: runtimeSession.updatedAt,
  };
}

function buildYtdlOptions() {
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  };
  if (runtimeSession.cookie) {
    headers.Cookie = runtimeSession.cookie;
  }
  return {
    requestOptions: { headers },
  };
}

async function fetchYouTube(url, options = {}) {
  if (!ytdl.validateURL(url)) {
    throw new Error('Invalid YouTube URL');
  }

  const ytdlOpts = buildYtdlOptions();
  const info = await ytdl.getInfo(url, ytdlOpts);
  const title = info.videoDetails?.title || '';
  const author = info.videoDetails?.author?.name || '';

  const combined = ytdl
    .filterFormats(info.formats, 'audioandvideo')
    .filter((f) => f.container === 'mp4' || (f.mimeType && f.mimeType.includes('mp4')));

  if (combined.length === 0) {
    throw new Error('No combined MP4 format found on YouTube');
  }

  combined.sort((a, b) => {
    const aH = a.height || 0;
    const bH = b.height || 0;
    return options.quality === 'sd' ? aH - bH : bH - aH;
  });

  const chosen = combined[0];
  const stream = ytdl.downloadFromInfo(info, {
    format: chosen,
    requestOptions: ytdlOpts.requestOptions,
  });

  const chunks = [];
  let totalBytes = 0;

  const buffer = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stream.destroy(new Error('YouTube download timed out'));
    }, 45000);

    stream.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BYTES) {
        clearTimeout(timer);
        stream.destroy(new Error('Video exceeds 49MB Telegram limit'));
        return;
      }
      chunks.push(chunk);
    });

    stream.on('end', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks));
    });

    stream.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const cleanTitle = title.replace(/#\S+/g, '').trim();
  const shortTitle = cleanTitle.length > 160 ? `${cleanTitle.slice(0, 157)}...` : cleanTitle;

  return {
    buffer,
    videoUrl: chosen.url,
    candidates: [chosen.url],
    audioUrl: null,
    caption: [author, shortTitle].filter(Boolean).join('\n'),
    source: 'YouTube-Direct',
  };
}

loadSavedSession();

module.exports = {
  fetchYouTube,
  saveSession,
  getSessionInfo,
};
