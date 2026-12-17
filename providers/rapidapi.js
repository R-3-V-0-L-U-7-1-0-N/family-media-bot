const axios = require('axios');

const MAX_BYTES = 49 * 1024 * 1024;

async function fetchFromRapidAPI(url, config) {
  const apiKey = (process.env.RAPIDAPI_KEY || '').trim();
  const host = (config.host || '').trim();
  const endpoint = (config.endpoint || '').trim();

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
  const videoUrl = extractBestVideoUrl(data);

  if (!videoUrl) {
    throw new Error(`${config.name} returned no playable MP4 URL`);
  }

  const rawTitle = data?.title || data?.data?.title || '';
  const cleanTitle = String(rawTitle).replace(/#\S+/g, '').trim();
  const author = data?.author || data?.data?.author?.nickname || '';

  return {
    videoUrl,
    caption: [author, cleanTitle.slice(0, 160)].filter(Boolean).join('\n'),
    source: config.name,
  };
}

function extractBestVideoUrl(payload) {
  if (!payload) return null;

  const list = payload.medias || payload.links || payload.data?.medias || [];
  if (Array.isArray(list) && list.length > 0) {
    const mp4Videos = list.filter((item) => {
      const ext = (item.extension || item.ext || '').toLowerCase();
      const type = (item.type || '').toLowerCase();
      const isVideo = type === 'video' || ext === 'mp4' || (!type && !/mp3|m4a|audio/i.test(ext));
      const isMuted =
        item.audioAvailable === false ||
        item.is_audio === false ||
        item.audio === false ||
        /video only/i.test(String(item.quality || item.label || ''));
      const size = Number(item.data_size || item.size || 0);
      const fitsTelegram = !size || size <= MAX_BYTES;
      return item.url && isVideo && !isMuted && fitsTelegram;
    });

    const preferred =
      mp4Videos.find((v) => /no_watermark|720|hd/i.test(String(v.quality || v.label || ''))) ||
      mp4Videos.find((v) => /360|480|sd|mp4/i.test(String(v.quality || v.label || ''))) ||
      mp4Videos[0];

    if (preferred?.url) return preferred.url;
  }

  return (
    payload.url ||
    payload.video_url ||
    payload.hd ||
    payload.sd ||
    payload.data?.hdplay ||
    payload.data?.play ||
    payload.data?.url ||
    null
  );
}

module.exports = { fetchFromRapidAPI };
