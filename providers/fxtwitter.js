const axios = require('axios');

async function fetchX(url, options = {}) {
  const quality = options.quality || 'hd';
  const match = url.match(/(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!match) {
    throw new Error('Invalid X/Twitter status URL');
  }

  const [, user, tweetId] = match;
  const apiUrl = `https://api.fxtwitter.com/${user}/status/${tweetId}`;

  const { data } = await axios.get(apiUrl, {
    timeout: 12000,
    headers: {
      'User-Agent': 'FamilyMediaBot/2.0',
    },
  });

  const tweet = data?.tweet;
  const videos = tweet?.media?.videos;

  if (!videos || videos.length === 0) {
    throw new Error('No video found in this X post');
  }

  const primaryVideo = videos[0];
  const variants = Array.isArray(primaryVideo.variants)
    ? primaryVideo.variants
        .filter((v) => v.url && (!v.content_type || v.content_type.includes('mp4')))
        .sort((a, b) =>
          quality === 'sd'
            ? (a.bitrate || 0) - (b.bitrate || 0)
            : (b.bitrate || 0) - (a.bitrate || 0)
        )
        .map((v) => v.url)
    : [];

  const candidates = [...new Set([primaryVideo.url, ...variants].filter(Boolean))];
  if (candidates.length === 0) {
    throw new Error('No playable MP4 URL in X post');
  }

  const author = tweet.author?.name || `@${user}`;
  const cleanText = (tweet.text || '').replace(/https?:\/\/\S+/g, '').trim();
  const shortText = cleanText.length > 160 ? `${cleanText.slice(0, 157)}...` : cleanText;

  return {
    videoUrl: candidates[0],
    candidates,
    audioUrl: null,
    caption: shortText ? `${author}\n${shortText}` : author,
    source: 'X',
  };
}

module.exports = { fetchX };
