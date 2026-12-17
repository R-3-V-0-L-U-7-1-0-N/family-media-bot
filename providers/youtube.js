const ytdl = require('@distube/ytdl-core');

const MAX_BYTES = 49 * 1024 * 1024;

async function fetchYouTube(url, options = {}) {
  if (!ytdl.validateURL(url)) {
    throw new Error('Invalid YouTube URL');
  }

  const info = await ytdl.getInfo(url);
  const title = info.videoDetails?.title || '';
  const author = info.videoDetails?.author?.name || '';

  // اختيار صيغة MP4 مدمجة بالصوت والصورة معاً (تشتغل مباشرة على تليجرام)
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
  const stream = ytdl.downloadFromInfo(info, { format: chosen });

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

module.exports = { fetchYouTube };
