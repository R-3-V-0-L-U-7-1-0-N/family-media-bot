const axios = require('axios');

function normalizeUrl(u) {
  if (!u) return null;
  return u.startsWith('/') ? `https://www.tikwm.com${u}` : u;
}

async function fetchTikTok(url, options = {}) {
  const quality = options.quality || 'hd';
  const params = new URLSearchParams({ url, hd: '1' });

  const { data } = await axios.post('https://www.tikwm.com/api/', params, {
    timeout: 12000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'FamilyMediaBot/2.0',
    },
  });

  if (!data || data.code !== 0 || !data.data) {
    throw new Error(`TikWM failed: ${data?.msg || 'Empty response'}`);
  }

  const hdUrl = normalizeUrl(data.data.hdplay);
  const sdUrl = normalizeUrl(data.data.play);
  const wmUrl = normalizeUrl(data.data.wmplay);
  const audioUrl = normalizeUrl(data.data.music || data.data.music_info?.play);

  const rawCandidates =
    quality === 'sd' ? [sdUrl, hdUrl, wmUrl] : [hdUrl, sdUrl, wmUrl];
  const candidates = [...new Set(rawCandidates.filter(Boolean))];

  if (candidates.length === 0) {
    throw new Error('TikWM returned no video URL (might be a photo slideshow)');
  }

  const author = data.data.author?.nickname || data.data.author?.unique_id || '';
  const cleanTitle = (data.data.title || '').replace(/#\S+/g, '').trim();

  return {
    videoUrl: candidates[0],
    candidates,
    audioUrl,
    caption: buildCaption(author, cleanTitle),
    source: 'TikTok',
  };
}

function buildCaption(author, text) {
  const shortText = text.length > 160 ? `${text.slice(0, 157)}...` : text;
  if (author && shortText) return `${author}\n${shortText}`;
  return author || shortText || '';
}

module.exports = { fetchTikTok };
