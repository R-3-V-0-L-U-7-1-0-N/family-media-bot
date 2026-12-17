const axios = require('axios');

async function fetchX(url) {
  const match = url.match(/(?:twitter\.com|x\.com)\/([^/]+)\/status\/(\d+)/i);
  if (!match) {
    throw new Error('Invalid X/Twitter status URL');
  }

  const [, user, tweetId] = match;
  const apiUrl = `https://api.fxtwitter.com/${user}/status/${tweetId}`;

  const { data } = await axios.get(apiUrl, {
    timeout: 12000,
    headers: {
      'User-Agent': 'FamilyMediaBot/1.1',
    },
  });

  const tweet = data?.tweet;
  const videos = tweet?.media?.videos;

  if (!videos || videos.length === 0 || !videos[0].url) {
    throw new Error('No video found in this X post');
  }

  const author = tweet.author?.name || `@${user}`;
  const cleanText = (tweet.text || '').replace(/https?:\/\/\S+/g, '').trim();
  const shortText = cleanText.length > 160 ? `${cleanText.slice(0, 157)}...` : cleanText;

  return {
    videoUrl: videos[0].url,
    caption: shortText ? `${author}\n${shortText}` : author,
    source: 'X',
  };
}

module.exports = { fetchX };
