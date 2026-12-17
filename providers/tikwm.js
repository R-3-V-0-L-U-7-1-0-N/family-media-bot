const axios = require('axios');

async function fetchTikTok(url) {
  const params = new URLSearchParams({ url, hd: '1' });

  const { data } = await axios.post('https://www.tikwm.com/api/', params, {
    timeout: 12000,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'FamilyMediaBot/1.1',
    },
  });

  if (!data || data.code !== 0 || !data.data) {
    throw new Error(`TikWM failed: ${data?.msg || 'Empty response'}`);
  }

  let videoUrl = data.data.hdplay || data.data.play;
  if (!videoUrl) {
    throw new Error('TikWM returned no video URL (might be a photo slideshow)');
  }

  if (videoUrl.startsWith('/')) {
    videoUrl = `https://www.tikwm.com${videoUrl}`;
  }

  const author = data.data.author?.nickname || data.data.author?.unique_id || '';
  const cleanTitle = (data.data.title || '').replace(/#\S+/g, '').trim();

  return {
    videoUrl,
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
