const { fetchTikTok } = require('./providers/tikwm');
const { fetchX } = require('./providers/fxtwitter');
const { fetchYouTube } = require('./providers/youtube');
const { fetchFromCobalt } = require('./providers/cobalt');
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

function getProviderChain(url, options = {}) {
  const platform = detectPlatform(url);

  const cobalt = () => fetchFromCobalt(url, options);
  const ytDirect = () => fetchYouTube(url, options);
  const rapid1 = () =>
    fetchFromRapidAPI(
      url,
      {
        name: 'RapidAPI-1',
        host: process.env.RAPIDAPI_1_HOST,
        endpoint: process.env.RAPIDAPI_1_URL,
        method: process.env.RAPIDAPI_1_METHOD,
      },
      options
    );

  const rapid2 = () =>
    fetchFromRapidAPI(
      url,
      {
        name: 'RapidAPI-2',
        host: process.env.RAPIDAPI_2_HOST,
        endpoint: process.env.RAPIDAPI_2_URL,
        method: process.env.RAPIDAPI_2_METHOD,
      },
      options
    );

  const chains = {
    tiktok: [
      { name: 'TikWM', fn: () => fetchTikTok(url, options) },
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    x: [
      { name: 'FxTwitter', fn: () => fetchX(url, options) },
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    youtube: [
      { name: 'Cobalt', fn: cobalt },
      { name: 'YouTube-Direct', fn: ytDirect },
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    instagram: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'Cobalt', fn: cobalt },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    facebook: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
    other: [
      { name: 'RapidAPI-1', fn: rapid1 },
      { name: 'Cobalt', fn: cobalt },
      { name: 'RapidAPI-2', fn: rapid2 },
    ],
  };

  return {
    platform,
    chain: chains[platform] || chains.other,
  };
}

async function resolveAndDeliver(url, options, deliverFn) {
  const { platform, chain } = getProviderChain(url, options);
  const errors = [];

  for (const provider of chain) {
    try {
      const result = await provider.fn();
      const hasMedia = Boolean(
        result &&
          (Buffer.isBuffer(result.buffer) || (result.candidates && result.candidates.length > 0))
      );
      if (!hasMedia) {
        throw new Error('No playable media returned');
      }
      await deliverFn({ ...result, platform, usedProvider: provider.name });
      return { platform, usedProvider: provider.name };
    } catch (err) {
      errors.push(`${provider.name}: ${err.message}`);
    }
  }

  const finalErr = new Error(errors.join(' | '));
  finalErr.platform = platform;
  throw finalErr;
}

module.exports = { detectPlatform, resolveAndDeliver };
