require('dotenv').config();
const https = require('https');
const express = require('express');
const axios = require('axios');
const { Telegraf, Markup } = require('telegraf');
const { resolveAndDeliver } = require('./router');
const store = require('./store');

const BOT_TOKEN = (process.env.BOT_TOKEN || '').trim();
const ADMIN_ID = process.env.ADMIN_ID ? Number(process.env.ADMIN_ID.trim()) : null;
const ALLOWED_USERS = new Set(
  (process.env.ALLOWED_USERS || '')
    .split(',')
    .map((id) => Number(id.trim()))
    .filter(Boolean)
);

if (!BOT_TOKEN) {
  console.error('Missing BOT_TOKEN in .env');
  process.exit(1);
}

const telegramAgent = new https.Agent({ keepAlive: false });
const bot = new Telegraf(BOT_TOKEN, {
  telegram: { agent: telegramAgent },
  handlerTimeout: 120000,
});

const MAX_TELEGRAM_BYTES = 49 * 1024 * 1024;
const MAX_BATCH_URLS = 5;

// كاش مؤقت في الرام لروابط الصوت عشان نلتزم بحد 64 بايت لأزرار تليجرام
const audioCache = new Map();
let audioCounter = 1;
const awaitingWatchLater = new Set();

function cacheAudio(audioUrl, title) {
  if (!audioUrl) return null;
  const id = String(audioCounter++);
  audioCache.set(id, { audioUrl, title: title || 'audio' });
  if (audioCache.size > 200) {
    const oldestKey = audioCache.keys().next().value;
    audioCache.delete(oldestKey);
  }
  return id;
}

function isAdmin(userId) {
  return Boolean(ADMIN_ID && Number(userId) === ADMIN_ID);
}

// 1. قفل الخصوصية (Whitelist)
bot.use((ctx, next) => {
  const userId = ctx.from?.id;
  if (!userId || !ALLOWED_USERS.has(userId)) {
    return;
  }
  return next();
});

// 2. الكيبورد السفلي الثابت (سهل جداً للأسرة)
function buildMainReplyKeyboard(userId) {
  const rows = [
    ['🌙 سهرة بليل', '⚙️ إعداداتي'],
    ['🏠 القائمة الرئيسية', '❓ المساعدة'],
  ];
  if (isAdmin(userId)) {
    rows.push(['📊 لوحة الأدمن']);
  }
  return Markup.keyboard(rows).resize();
}

function buildMainMenuInline(userId) {
  const watchCount = store.getWatchLater(userId).length;
  const rows = [
    [
      Markup.button.callback(`🌙 سهرة بليل (${watchCount})`, 'menu:watchlater'),
      Markup.button.callback('⚙️ إعداداتي', 'menu:settings'),
    ],
    [Markup.button.callback('❓ المنصات المدعومة وطريقة الاستخدام', 'menu:help')],
  ];
  if (isAdmin(userId)) {
    rows.push([Markup.button.callback('📊 لوحة الأدمن والإحصائيات', 'menu:admin')]);
  }
  return Markup.inlineKeyboard(rows);
}

function buildSettingsTextAndKeyboard(userId) {
  const prefs = store.getUserPrefs(userId);
  const text =
    `⚙️ *إعداداتك الشخصية*\n\n` +
    `• *الجودة المفضلة:* ${prefs.quality === 'hd' ? 'HD (جودة عالية)' : 'SD (توفير باقة)'}\n` +
    `• *التنظيف التلقائي:* ${prefs.autoClean ? 'مفعّل (يمسح رسالة الرابط بعد التحميل)' : 'مغلق'}\n` +
    `• *وصف الفيديو (Caption):* ${prefs.showCaption ? 'مفعّل' : 'مخفي (فيديو فقط)'}`;

  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback(
        prefs.quality === 'hd' ? '🎬 الجودة: HD ✅' : '🎬 الجودة: توفير باقة ✅',
        'toggle:quality'
      ),
    ],
    [
      Markup.button.callback(
        prefs.autoClean ? '🧹 التنظيف التلقائي: شغال ✅' : '🧹 التنظيف التلقائي: مقفول ❌',
        'toggle:autoClean'
      ),
    ],
    [
      Markup.button.callback(
        prefs.showCaption ? '📝 وصف الفيديو: ظاهر ✅' : '📝 وصف الفيديو: مخفي ❌',
        'toggle:showCaption'
      ),
    ],
    [Markup.button.callback('⬅️ رجوع للقائمة', 'menu:home')],
  ]);

  return { text, keyboard };
}

function buildWatchLaterTextAndKeyboard(userId) {
  const list = store.getWatchLater(userId);
  const text =
    list.length === 0
      ? `🌙 *قائمة سهرة بليل فاضية حالياً*\n\nلو جالك فيديو وقت الشغل ومش فاضي تشوفه، اضغط "➕ حفظ رابط" وابعتلهولي وهحوشهولك لحد بليل.`
      : `🌙 *قائمة سهرة بليل (${list.length} فيديو محفوظ)*\n\n` +
        list.map((u, i) => `${i + 1}. ${u}`).join('\n');

  const rows = [[Markup.button.callback('➕ حفظ رابط جديد للمشاهدة لاحقاً', 'wl:add')]];
  if (list.length > 0) {
    rows.push([
      Markup.button.callback('▶️ نزّل الكل دلوقتي', 'wl:download_all'),
      Markup.button.callback('🧹 تفريغ القائمة', 'wl:clear'),
    ]);
  }
  rows.push([Markup.button.callback('⬅️ رجوع للقائمة', 'menu:home')]);

  return { text, keyboard: Markup.inlineKeyboard(rows) };
}

function buildAdminTextAndKeyboard() {
  const stats = store.getStats();
  const hasKey = Boolean((process.env.RAPIDAPI_KEY || '').trim());
  const r1 = hasKey && Boolean((process.env.RAPIDAPI_1_URL || '').trim());
  const r2 = hasKey && Boolean((process.env.RAPIDAPI_2_URL || '').trim());
  const mode = (process.env.WEBHOOK_URL || '').trim() ? 'Webhook' : 'Polling';
  const uptimeMin = Math.floor(process.uptime() / 60);

  let text =
    `📊 *لوحة تحكم الأدمن*\n\n` +
    `• *الوضع:* ${mode} (شغال منذ ${uptimeMin} دقيقة)\n` +
    `• *المسموح لهم:* ${ALLOWED_USERS.size} مستخدمين\n` +
    `• *إجمالي التحميلات الناجحة:* ${stats.totalDownloads}\n` +
    `• *المحاولات الفاشلة:* ${stats.failedDownloads}\n` +
    `• *التوزيع:* TikTok (${stats.byPlatform.tiktok}) | IG (${stats.byPlatform.instagram}) | YT (${stats.byPlatform.youtube}) | FB (${stats.byPlatform.facebook}) | X (${stats.byPlatform.x})\n\n` +
    `*حالة المزودين:*\n` +
    `• TikWM (TikTok): مفعل\n` +
    `• FxTwitter (X): مفعل\n` +
    `• RapidAPI-1: ${r1 ? 'مفعل' : 'غير مضبوط'}\n` +
    `• RapidAPI-2 (الاحتياطي): ${r2 ? 'مفعل' : 'غير مضبوط'}`;

  if (stats.lastError) {
    const safeReason = String(stats.lastError.reason || '').replace(/[_*`[\]]/g, '');
    text += `\n\n⚠️ *آخر خطأ:* ${safeReason}`;
  }

  const keyboard = Markup.inlineKeyboard([
    [Markup.button.callback('🔄 تحديث الحالة', 'menu:admin')],
    [Markup.button.callback('⬅️ رجوع للقائمة', 'menu:home')],
  ]);

  return { text, keyboard };
}

function getHelpText() {
  return (
    `❓ *طريقة الاستخدام والمنصات المدعومة*\n\n` +
    `ابعت رابط أي فيديو أو Reel أو Short في الشات وهينزلك فوراً.\n` +
    `• *المنصات:* TikTok، Instagram Reels، YouTube Shorts، Facebook Reels، X (Twitter).\n` +
    `• *التحميل المجمّع:* تقدر تبعت لحد ${MAX_BATCH_URLS} روابط في رسالة واحدة.\n` +
    `• *سهرة بليل:* اكتب \`/later\` وجنبه الرابط (أو استخدم الزر) لحفظ الفيديو وتشوفه بليل.\n` +
    `• *أزرار تحت الفيديو:* تقدر تحوّل الفيديو لصوت (MP3) أو تمسحه بضغطة واحدة.`
  );
}

// 3. الأوامر الرئيسية
bot.start((ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  const name = ctx.from.first_name || 'يا أهلاً';
  return ctx.reply(
    `أهلاً بيك يا ${name} 👋\n\nابعتلي رابط أي Reel أو Short وهنزّلهولك فوراً، أو استخدم الأزرار تحت للتحكم في البوت:`,
    buildMainReplyKeyboard(ctx.from.id)
  );
});

bot.command('menu', (ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  return ctx.reply('🏠 *القائمة الرئيسية* — اختار اللي محتاجه:', {
    parse_mode: 'Markdown',
    ...buildMainMenuInline(ctx.from.id),
  });
});

bot.command('settings', (ctx) => {
  const { text, keyboard } = buildSettingsTextAndKeyboard(ctx.from.id);
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

bot.command('help', (ctx) => {
  return ctx.reply(getHelpText(), { parse_mode: 'Markdown' });
});

bot.command('status', (ctx) => {
  if (!isAdmin(ctx.from?.id)) return;
  const { text, keyboard } = buildAdminTextAndKeyboard();
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

bot.command('later', (ctx) => {
  const urls = extractUrls(ctx.message.text);
  if (urls.length > 0) {
    let added = 0;
    for (const u of urls) {
      if (store.addWatchLater(ctx.from.id, u)) added += 1;
    }
    return ctx.reply(
      `🌙 تم حفظ ${added > 0 ? added : urls.length} رابط في قائمة "سهرة بليل". افتحها في أي وقت من الزر تحت.`,
      buildMainMenuInline(ctx.from.id)
    );
  }
  const { text, keyboard } = buildWatchLaterTextAndKeyboard(ctx.from.id);
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

// 4. أزرار الكيبورد السفلي
bot.hears('🏠 القائمة الرئيسية', (ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  return ctx.reply('🏠 *القائمة الرئيسية* — اختار اللي محتاجه:', {
    parse_mode: 'Markdown',
    ...buildMainMenuInline(ctx.from.id),
  });
});

bot.hears('⚙️ إعداداتي', (ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  const { text, keyboard } = buildSettingsTextAndKeyboard(ctx.from.id);
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

bot.hears('🌙 سهرة بليل', (ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  const { text, keyboard } = buildWatchLaterTextAndKeyboard(ctx.from.id);
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

bot.hears('❓ المساعدة', (ctx) => {
  awaitingWatchLater.delete(ctx.from.id);
  return ctx.reply(getHelpText(), { parse_mode: 'Markdown' });
});

bot.hears('📊 لوحة الأدمن', (ctx) => {
  if (!isAdmin(ctx.from?.id)) return;
  awaitingWatchLater.delete(ctx.from.id);
  const { text, keyboard } = buildAdminTextAndKeyboard();
  return ctx.reply(text, { parse_mode: 'Markdown', ...keyboard });
});

// 5. أزرار الـ Inline التفاعلية
bot.action('menu:home', async (ctx) => {
  await ctx.answerCbQuery();
  awaitingWatchLater.delete(ctx.from.id);
  await ctx
    .editMessageText('🏠 *القائمة الرئيسية* — اختار اللي محتاجه:', {
      parse_mode: 'Markdown',
      ...buildMainMenuInline(ctx.from.id),
    })
    .catch(() => {});
});

bot.action('menu:settings', async (ctx) => {
  await ctx.answerCbQuery();
  const { text, keyboard } = buildSettingsTextAndKeyboard(ctx.from.id);
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard }).catch(() => {});
});

bot.action('menu:watchlater', async (ctx) => {
  await ctx.answerCbQuery();
  const { text, keyboard } = buildWatchLaterTextAndKeyboard(ctx.from.id);
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard }).catch(() => {});
});

bot.action('menu:help', async (ctx) => {
  await ctx.answerCbQuery();
  await ctx
    .editMessageText(getHelpText(), {
      parse_mode: 'Markdown',
      ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ رجوع للقائمة', 'menu:home')]]),
    })
    .catch(() => {});
});

bot.action('menu:admin', async (ctx) => {
  if (!isAdmin(ctx.from?.id)) return ctx.answerCbQuery('للأدمن فقط');
  await ctx.answerCbQuery('تم التحديث');
  const { text, keyboard } = buildAdminTextAndKeyboard();
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard }).catch(() => {});
});

bot.action(/^toggle:(quality|autoClean|showCaption)$/, async (ctx) => {
  const field = ctx.match[1];
  const current = store.getUserPrefs(ctx.from.id);
  const nextVal = field === 'quality' ? (current.quality === 'hd' ? 'sd' : 'hd') : !current[field];
  store.updateUserPref(ctx.from.id, field, nextVal);
  await ctx.answerCbQuery('تم حفظ الإعداد ✅');

  const { text, keyboard } = buildSettingsTextAndKeyboard(ctx.from.id);
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard }).catch(() => {});
});

bot.action('wl:add', async (ctx) => {
  await ctx.answerCbQuery();
  awaitingWatchLater.add(ctx.from.id);
  await ctx.reply(
    '🌙 ابعتلي دلوقتي الرابط (أو الروابط) اللي عايز تحفظها في "سهرة بليل"، وهخزنها من غير ما أنزلها دلوقتي.'
  );
});

bot.action('wl:clear', async (ctx) => {
  store.clearWatchLater(ctx.from.id);
  await ctx.answerCbQuery('تم تفريغ القائمة 🧹');
  const { text, keyboard } = buildWatchLaterTextAndKeyboard(ctx.from.id);
  await ctx.editMessageText(text, { parse_mode: 'Markdown', ...keyboard }).catch(() => {});
});

bot.action('wl:download_all', async (ctx) => {
  const urls = store.clearWatchLater(ctx.from.id);
  if (urls.length === 0) {
    return ctx.answerCbQuery('القائمة فاضية');
  }
  await ctx.answerCbQuery(`جاري تحميل ${urls.length} فيديو...`);
  await ctx
    .editMessageText(`▶️ جاري تحميل ${urls.length} فيديو من قائمة سهرة بليل...`)
    .catch(() => {});

  for (let i = 0; i < urls.length; i += 1) {
    await processSingleUrl(ctx, urls[i], {
      batchLabel: urls.length > 1 ? ` (${i + 1}/${urls.length})` : '',
      skipAutoClean: true,
    });
  }
});

// زر استخراج الصوت تحت الفيديو
bot.action(/^audio:(\d+)$/, async (ctx) => {
  const item = audioCache.get(ctx.match[1]);
  if (!item) {
    return ctx.answerCbQuery('انتهت صلاحية رابط الصوت، ابعت رابط الفيديو تاني.', {
      show_alert: true,
    });
  }

  await ctx.answerCbQuery('⏳ جاري استخراج الصوت...');
  await ctx.sendChatAction('upload_voice');

  try {
    await ctx.replyWithAudio(item.audioUrl, { title: item.title });
  } catch {
    try {
      const response = await axios.get(item.audioUrl, {
        responseType: 'arraybuffer',
        timeout: 30000,
        maxContentLength: MAX_TELEGRAM_BYTES,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        },
      });
      await ctx.replyWithAudio(
        { source: Buffer.from(response.data), filename: 'audio.mp3' },
        { title: item.title }
      );
    } catch (err) {
      await ctx.reply('معلش، مقدرتش أسحب الصوت من الفيديو ده حالياً.').catch(() => {});
      console.error('Audio send failed:', err.message);
    }
  }
});

// زر حذف الفيديو بضغطة واحدة
bot.action('msg:delete', async (ctx) => {
  await ctx.answerCbQuery('تم الحذف');
  await ctx.deleteMessage().catch(() => {});
});

// 6. استقبال الرسائل النصية والروابط
function extractUrls(text) {
  const matches = String(text || '').match(/https?:\/\/[^\s]+/gi) || [];
  return [...new Set(matches.map((u) => u.replace(/[),.!?]+$/, '')))].slice(0, MAX_BATCH_URLS);
}

bot.on('text', async (ctx) => {
  const urls = extractUrls(ctx.message.text);
  if (urls.length === 0) return;

  if (awaitingWatchLater.has(ctx.from.id)) {
    awaitingWatchLater.delete(ctx.from.id);
    for (const u of urls) {
      store.addWatchLater(ctx.from.id, u);
    }
    return ctx.reply(
      `🌙 تم حفظ ${urls.length} رابط في "سهرة بليل" بنجاح!`,
      buildMainMenuInline(ctx.from.id)
    );
  }

  let anySuccess = false;
  for (let i = 0; i < urls.length; i += 1) {
    const ok = await processSingleUrl(ctx, urls[i], {
      batchLabel: urls.length > 1 ? ` (${i + 1}/${urls.length})` : '',
      originalMessageId: ctx.message.message_id,
    });
    if (ok) anySuccess = true;
  }

  const prefs = store.getUserPrefs(ctx.from.id);
  if (anySuccess && prefs.autoClean) {
    await ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id).catch(() => {});
  }
});

async function processSingleUrl(ctx, targetUrl, opts = {}) {
  const prefs = store.getUserPrefs(ctx.from.id);
  let statusMsg = null;

  try {
    const replyOpts =
      opts.originalMessageId && !prefs.autoClean
        ? { reply_parameters: { message_id: opts.originalMessageId } }
        : {};
    statusMsg = await ctx.reply(`⏳ جاري تجهيز الفيديو${opts.batchLabel || ''}...`, replyOpts);
    await ctx.sendChatAction('upload_video');

    const { platform } = await resolveAndDeliver(
      targetUrl,
      { quality: prefs.quality },
      async (result) => {
        await sendVideoReliably(ctx, result, targetUrl, prefs);
      }
    );

    store.recordSuccess(platform);
    return true;
  } catch (err) {
    console.error('Download failed:', err.message);
    store.recordFailure(err.message);

    const isYtIpLock = /googlevideo\.com/i.test(err.message) && /403/.test(err.message);
    const userMsg = isYtIpLock
      ? 'معلش، يوتيوب رفض التحميل المباشر من السيرفر حالياً (حماية 403). جرّب تيك توك أو إنستجرام أو أضف مزود يوتيوب احتياطي.'
      : 'معلش، الفيديو ده مش متاح للتحميل حالياً أو الرابط غير مدعوم.';

    await ctx.reply(userMsg).catch(() => {});

    if (ADMIN_ID) {
      const sender = ctx.from.first_name || ctx.from.id;
      const hint = isYtIpLock
        ? '\n💡 ملحوظة: رابط googlevideo مقفول على IP سيرفر RapidAPI-1. أضف مزود احتياطي في RAPIDAPI_2 يرجّع رابط Proxy.'
        : '';
      const alertText =
        `⚠️ فشل تحميل فيديو\n` +
        `المستخدم: ${sender} (${ctx.from.id})\n` +
        `الرابط: ${targetUrl}\n` +
        `السبب: ${err.message}${hint}`;
      await bot.telegram.sendMessage(ADMIN_ID, alertText).catch(() => {});
    }
    return false;
  } finally {
    if (statusMsg) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id).catch(() => {});
    }
  }
}

// 7. شريط الأزرار تحت كل فيديو
function buildVideoActionBar(originalUrl, audioUrl, caption) {
  const buttons = [];
  if (audioUrl) {
    const audioId = cacheAudio(audioUrl, (caption || 'Audio').split('\n')[0].slice(0, 40));
    if (audioId) {
      buttons.push(Markup.button.callback('🎵 صوت فقط', `audio:${audioId}`));
    }
  }
  buttons.push(Markup.button.url('🔗 الأصلي', originalUrl));
  buttons.push(Markup.button.callback('🗑️ حذف', 'msg:delete'));
  return Markup.inlineKeyboard([buttons]);
}

function getDownloadHeaders(platform) {
  const referers = {
    youtube: 'https://www.youtube.com/',
    instagram: 'https://www.instagram.com/',
    tiktok: 'https://www.tiktok.com/',
    facebook: 'https://www.facebook.com/',
    x: 'https://x.com/',
  };
  const headers = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
  };
  if (referers[platform]) {
    headers.Referer = referers[platform];
  }
  return headers;
}

function getHostLabel(u) {
  try {
    return new URL(u).hostname;
  } catch {
    return 'unknown-host';
  }
}

// 8. الإرسال الذكي: يجرب كل الروابط المرشحة بـ Headers مناسبة، ويرمي الخطأ بوضوح لو فشل عشان الـ Router يحوّل للمزود التاني
async function sendVideoReliably(ctx, result, originalUrl, prefs) {
  const { candidates, caption, audioUrl, platform } = result;
  const extra = {
    caption: prefs.showCaption && caption ? caption : undefined,
    supports_streaming: true,
    ...buildVideoActionBar(originalUrl, audioUrl, caption),
  };

  const candidateErrors = [];

  for (const videoUrl of candidates) {
    const host = getHostLabel(videoUrl);

    try {
      await ctx.replyWithVideo(videoUrl, extra);
      return;
    } catch (directErr) {
      console.warn(`Direct URL failed (${host}), downloading buffer:`, directErr.message);
    }

    try {
      const response = await axios({
        method: 'GET',
        url: videoUrl,
        responseType: 'arraybuffer',
        timeout: 45000,
        maxContentLength: MAX_TELEGRAM_BYTES,
        maxBodyLength: MAX_TELEGRAM_BYTES,
        headers: getDownloadHeaders(platform),
      });

      const contentType = String(response.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(`Host (${host}) returned HTML instead of MP4`);
      }

      const buffer = Buffer.from(response.data);
      if (buffer.length > MAX_TELEGRAM_BYTES) {
        await sendTooLargeFallback(ctx, videoUrl);
        return;
      }

      const media = { source: buffer, filename: 'video.mp4' };
      try {
        await ctx.replyWithVideo(media, extra);
      } catch (uploadErr) {
        if (/socket hang up|ECONNRESET|ETIMEDOUT/i.test(String(uploadErr.message || ''))) {
          await new Promise((r) => setTimeout(r, 1500));
          await ctx.replyWithVideo(media, extra);
        } else {
          throw uploadErr;
        }
      }
      return;
    } catch (err) {
      const msg = String(err.message || '');
      if (/maxContentLength|maxBodyLength/i.test(msg)) {
        await sendTooLargeFallback(ctx, videoUrl);
        return;
      }
      const status = err.response?.status;
      candidateErrors.push(status ? `${host} -> HTTP ${status}` : `${host} -> ${msg}`);
    }
  }

  throw new Error(candidateErrors.join('; ') || 'All video candidates failed');
}

async function sendTooLargeFallback(ctx, videoUrl) {
  await ctx.reply(
    'الفيديو حجمه أكبر من الحد الأقصى لرفع تليجرام (50 ميجا). تقدر تشوفه أو تحمّله مباشرة من الزر ده:',
    Markup.inlineKeyboard([Markup.button.url('📥 تحميل الفيديو مباشرة', videoUrl)])
  );
}

// 9. تسجيل قائمة أوامر تليجرام الرسمية (زر Menu جنب خانة الكتابة)
async function registerBotMenu() {
  try {
    await bot.telegram.setMyCommands([
      { command: 'menu', description: '🏠 القائمة الرئيسية والأزرار' },
      { command: 'later', description: '🌙 قائمة سهرة بليل (المحفوظات)' },
      { command: 'settings', description: '⚙️ إعداداتي (الجودة والتنظيف)' },
      { command: 'help', description: '❓ المنصات المدعومة وطريقة الاستخدام' },
      { command: 'status', description: '📊 لوحة الأدمن والحالة' },
    ]);
  } catch (err) {
    console.warn('Could not register bot commands menu:', err.message);
  }
}

// 10. إعداد Express (Webhook على Render أو Polling على الجهاز)
const app = express();
app.use(express.json());

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', uptime: Math.floor(process.uptime()) });
});

const PORT = process.env.PORT || 3000;
const WEBHOOK_URL = (process.env.WEBHOOK_URL || '').trim().replace(/\/$/, '');
const WEBHOOK_SECRET = (process.env.WEBHOOK_SECRET || 'default_secret_change_me').trim();

let server = null;
let isPolling = false;

if (WEBHOOK_URL) {
  app.post('/webhook', (req, res) => {
    const token = req.headers['x-telegram-bot-api-secret-token'];
    if (token !== WEBHOOK_SECRET) {
      return res.sendStatus(403);
    }

    res.sendStatus(200);

    bot.handleUpdate(req.body).catch((err) => {
      console.error('Webhook handleUpdate error:', err);
    });
  });

  server = app.listen(PORT, async () => {
    console.log(`Server running on port ${PORT} (Webhook mode)`);
    await registerBotMenu();
    try {
      await bot.telegram.setWebhook(`${WEBHOOK_URL}/webhook`, {
        secret_token: WEBHOOK_SECRET,
        drop_pending_updates: true,
      });
      console.log(`Webhook registered: ${WEBHOOK_URL}/webhook`);
    } catch (err) {
      console.error('Failed to register webhook:', err.message);
    }
  });
} else {
  server = app.listen(PORT, () =>
    console.log(`Health server running on port ${PORT} (Polling mode)`)
  );
  bot.launch({ dropPendingUpdates: true }).then(async () => {
    isPolling = true;
    await registerBotMenu();
    console.log('Bot started in local Polling mode (v2.0)');
  });
}

function shutdown(signal) {
  if (isPolling) {
    bot.stop(signal);
  }
  if (server) {
    server.close(() => process.exit(0));
  } else {
    process.exit(0);
  }
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
