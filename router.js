const { fetchTikTok } = require('./providers/tikwm');
const { fetchX } = require('./providers/fxtwitter');
const { fetchFromRapidAPI } = require('./providers/rapidapi');

function detectPlatform(url) {
  const lower = url.toLowerCase();
  if (lower.includes('tiktok.com')) return 'tiktok';
  if (lower.includes('twitter.com') || lower.includes('x.com')) return 'x';
  if (lower.includes('instagram.com')) return 'instagram';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) return 'youtube';
  if (lower.includes('facebook.com') || lower.includes('fb.watch')) return 'facebook';
  return 'other';
}

async function resolveVideo(url) {
  const platform = detectPlatform(url);

  const rapid1 = () =>
    fetchFromRapidAPI(url, {
      name: 'RapidAPI-1',
      host: process.env.RAPIDAPI_1_HOST,
      endpoint: process.env.RAPIDAPI_1_URL,
      method: process.env.RAPIDAPI_1_METHOD,
    });

  const rapid2 = () =>
    fetchFromRapidAPI(url, {
      name: 'RapidAPI-2',
      host: process.env.RAPIDAPI_2_HOST,
      endpoint: process.env.RAPIDAPI_2_URL,
      method: process.env.RAPIDAPI_2_METHOD,
    });

  const chains = {
    tiktok: [
      { name: 'TikWM', fn: () => fetchTikTok(url) },
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    x: [
      { name: 'FxTwitter', fn: () => fetchX(url) },
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    instagram: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    youtube: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    facebook: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    other: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
  };

  const chain = chains[platform] || chains.other;
  const errors = [];

  for (const provider of chain) {
    try {
      const result = await provider.fn();
      if (result && result.videoUrl) {
        return { ...result, platform, usedProvider: provider.name };
      }
    } catch (err) {
      errors.push(`${provider.name}: ${err.message}`);
    }
  }

  throw new Error(errors.join(' | '));
}

module.exports = { resolveVideo };
