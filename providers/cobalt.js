const axios = require('axios');

async function fetchFromCobalt(url, options = {}) {
  const rawBase = (process.env.COBALT_URL || '').trim().replace(/\/+$/, '');
  if (!rawBase) {
    throw new Error('COBALT_URL is not configured');
  }

  const endpoint = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const body = {
    url,
    videoQuality: options.quality === 'sd' ? '480' : '720',
  };

  const { data } = await axios.post(endpoint, body, {
    timeout: 20000,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'User-Agent': 'FamilyMediaBot/2.3',
    },
  });

  if (!data || data.status === 'error') {
    const errText =
      data?.error?.code || data?.error || data?.text || 'Cobalt returned error status';
    throw new Error(`Cobalt failed: ${errText}`);
  }

  const candidates = [];
  if (data.url) candidates.push(data.url);
  if (Array.isArray(data.picker)) {
    for (const item of data.picker) {
      if (item?.url) candidates.push(item.url);
    }
  }

  const uniqueCandidates = [...new Set(candidates.filter(Boolean))];
  if (uniqueCandidates.length === 0) {
    throw new Error(`Cobalt status (${data.status || 'unknown'}) returned no media URL`);
  }

  return {
    videoUrl: uniqueCandidates[0],
    candidates: uniqueCandidates,
    audioUrl: data.audio || null,
    caption: '',
    source: 'Cobalt',
  };
}

module.exports = { fetchFromCobalt };
