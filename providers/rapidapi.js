const axios = require('axios');

const MAX_BYTES = 49 * 1024 * 1024;

function isGooglevideoUrl(u) {
  return /googlevideo\.com/i.test(String(u || ''));
}

async function fetchFromRapidAPI(url, config, options = {}) {
  const apiKey = (process.env.RAPIDAPI_KEY || '').trim();
  const host = (config.host || '').trim();
  const endpoint = (config.endpoint || '').trim();
  const quality = options.quality || 'hd';

  if (!apiKey || !host || !endpoint) {
    throw new Error(`${config.name} is not configured`);
  }

  const method = (config.method || 'POST').trim().toUpperCase();
  const requestConfig = {
    method,
    url: endpoint,
    timeout: 15000,
    headers: {
      'x-rapidapi-key': apiKey,
      'x-rapidapi-host': host,
      'Content-Type': 'application/json',
    },
  };

  if (method === 'GET') {
    requestConfig.params = { url };
  } else {
    requestConfig.data = { url };
  }

  const { data } = await axios(requestConfig);
  const { candidates, audioUrl } = extractMediaCandidates(data, quality);

  if (candidates.length === 0) {
    throw new Error(`${config.name} returned no playable MP4 URL`);
  }

  const rawTitle = data?.title || data?.data?.title || '';
  const cleanTitle = String(rawTitle).replace(/#\S+/g, '').trim();
  const author = data?.author || data?.data?.author?.nickname || '';

  return {
    videoUrl: candidates[0],
    candidates,
    audioUrl,
    caption: [author, cleanTitle.slice(0, 160)].filter(Boolean).join('\n'),
    source: config.name,
  };
}

function extractMediaCandidates(payload, quality = 'hd') {
  if (!payload) return { candidates: [], audioUrl: null };

  const list = payload.medias || payload.links || payload.data?.medias || [];
  let candidates = [];
  let audioUrl = null;

  if (Array.isArray(list) && list.length > 0) {
    const audioItem = list.find((item) => {
      const ext = (item.extension || item.ext || '').toLowerCase();
      const type = (item.type || '').toLowerCase();
      return (
        item.url &&
        (type === 'audio' || ext === 'mp3' || ext === 'm4a' || /audio/i.test(String(item.quality || '')))
      );
    });
    if (audioItem?.url) {
      audioUrl = audioItem.url;
    }

    const mp4Videos = list.filter((item) => {
      const ext = (item.extension || item.ext || '').toLowerCase();
      const type = (item.type || '').toLowerCase();
      const qLabel = String(item.quality || item.label || '');
      const isVideo = type === 'video' || ext === 'mp4' || (!type && !/mp3|m4a|audio/i.test(ext));
      const isMuted =
        item.audioAvailable === false ||
        item.is_audio === false ||
        item.audio === false ||
        /video only|no audio|mute/i.test(qLabel);
      const size = Number(item.data_size || item.size || 0);
      const fitsTelegram = !size || size <= MAX_BYTES;
      return item.url && isVideo && !isMuted && fitsTelegram;
    });

    const scored = mp4Videos.map((v) => {
      const label = String(v.quality || v.label || '').toLowerCase();
      let score = 0;

      // تفضيل الروابط غير googlevideo لأنها مش مقفولة بالـ IP
      if (!isGooglevideoUrl(v.url)) score += 100;
      if (/no_watermark|nowatermark/i.test(label)) score += 20;

      if (quality === 'sd') {
        if (/360|480|sd/i.test(label)) score += 30;
        else if (/720|hd/i.test(label)) score += 15;
      } else {
        if (/720|hd/i.test(label)) score += 30;
        else if (/1080/i.test(label)) score += 20;
        else if (/480|360|sd/i.test(label)) score += 10;
      }

      return { url: v.url, score };
    });

    scored.sort((a, b) => b.score - a.score);
    candidates = scored.map((s) => s.url);
  }

  const directFallbacks = [
    payload.url,
    payload.video_url,
    payload.hd,
    payload.sd,
    payload.data?.hdplay,
    payload.data?.play,
    payload.data?.url,
  ].filter(Boolean);

  candidates = [...new Set([...candidates, ...directFallbacks])];
  return { candidates, audioUrl };
}

module.exports = { fetchFromRapidAPI };
