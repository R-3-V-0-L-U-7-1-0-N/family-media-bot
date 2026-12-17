require('dotenv').config();
const https = require('https');
const express = require('express');
const axios = require('axios');
const { Telegraf, Markup } = require('telegraf');
const { resolveVideo } = require('./router');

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

// منع مشكلة socket hang up في Node 18+ مع Telegram API عبر تعطيل Keep-Alive القديم
const telegramAgent = new https.Agent({ keepAlive: false });
const bot = new Telegraf(BOT_TOKEN, {
  telegram: { agent: telegramAgent },
  handlerTimeout: 120000,
});

const MAX_TELEGRAM_BYTES = 49 * 1024 * 1024; // 49MB هامش أمان تحت حد 50MB

// 1. قفل الخصوصية (Whitelist) - يتجاهل أي شخص غير مسجل بصمت تام
bot.use((ctx, next) => {
  const userId = ctx.from?.id;
  if (!userId || !ALLOWED_USERS.has(userId)) {
    return;
  }
  return next();
});

bot.start((ctx) => {
  ctx.reply(
    'أهلاً بيك 👋\nابعتلي رابط أي Reel أو Short من تيك توك، إنستجرام، يوتيوب، فيسبوك، أو X وهنزّلهولك فوراً.'
  );
});

// أمر خاص بالأدمن فقط للتأكد من حالة البوت والمزودين
bot.command('status', (ctx) => {
  if (!ADMIN_ID || ctx.from?.id !== ADMIN_ID) return;

  const hasKey = Boolean((process.env.RAPIDAPI_KEY || '').trim());
  const r1 = hasKey && Boolean((process.env.RAPIDAPI_1_URL || '').trim());
  const r2 = hasKey && Boolean((process.env.RAPIDAPI_2_URL || '').trim());
  const mode = (process.env.WEBHOOK_URL || '').trim() ? 'Webhook' : 'Polling';
  const uptimeMin = Math.floor(process.uptime() / 60);

  ctx.reply(
    `✅ البوت شغال\n` +
      `• الوضع: ${mode}\n` +
      `• مدة التشغيل: ${uptimeMin} دقيقة\n` +
      `• عدد المسموح لهم: ${ALLOWED_USERS.size}\n` +
      `• TikWM (TikTok): مفعل\n` +
      `• FxTwitter (X): مفعل\n` +
      `• RapidAPI-1: ${r1 ? 'مفعل' : 'غير مضبوط'}\n` +
      `• RapidAPI-2: ${r2 ? 'مفعل' : 'غير مضبوط'}`
  );
});

// 2. استقبال أي رسالة نصية واستخراج أول رابط منها
bot.on('text', async (ctx) => {
  const urlMatch = ctx.message.text.match(/https?:\/\/[^\s]+/i);
  if (!urlMatch) return;

  const targetUrl = urlMatch[0].replace(/[),.!?]+$/, '');
  let statusMsg = null;

  try {
    statusMsg = await ctx.reply('⏳ جاري تجهيز الفيديو...', {
      reply_parameters: { message_id: ctx.message.message_id },
    });
    await ctx.sendChatAction('upload_video');

    const result = await resolveVideo(targetUrl);
    await sendVideoReliably(ctx, result);
  } catch (err) {
    console.error('Download failed:', err.message);

    await ctx
      .reply('معلش، الفيديو ده مش متاح للتحميل حالياً أو الرابط غير مدعوم.')
      .catch(() => {});

    if (ADMIN_ID) {
      const sender = ctx.from.first_name || ctx.from.id;
      const alertText =
        `⚠️ فشل تحميل فيديو\n` +
        `المستخدم: ${sender} (${ctx.from.id})\n` +
        `الرابط: ${targetUrl}\n` +
        `السبب: ${err.message}`;
      await bot.telegram.sendMessage(ADMIN_ID, alertText).catch(() => {});
    }
  } finally {
    if (statusMsg) {
      await ctx.telegram.deleteMessage(ctx.chat.id, statusMsg.message_id).catch(() => {});
    }
  }
});

// 3. إرسال ذكي ومستقر: رابط مباشر أولاً، ثم تحميل كـ Buffer كامل ورفعه مع إعادة محاولة تلقائية
async function sendVideoReliably(ctx, { videoUrl, caption }) {
  const extra = {
    caption: caption || undefined,
    supports_streaming: true,
  };

  // المحاولة 1: إرسال الرابط مباشرة لتليجرام (أسرع لو الرابط متاح لتليجرام)
  try {
    await ctx.replyWithVideo(videoUrl, extra);
    return;
  } catch (directErr) {
    console.warn('Direct URL send failed, downloading buffer:', directErr.message);
  }

  // المحاولة 2: تحميل الفيديو كاملاً في الرام كـ Buffer مع فحص الحجم
  let buffer;
  try {
    const response = await axios({
      method: 'GET',
      url: videoUrl,
      responseType: 'arraybuffer',
      timeout: 45000,
      maxContentLength: MAX_TELEGRAM_BYTES,
      maxBodyLength: MAX_TELEGRAM_BYTES,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });

    const contentType = String(response.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error('Video host returned HTML instead of MP4');
    }

    buffer = Buffer.from(response.data);
  } catch (downloadErr) {
    const msg = String(downloadErr.message || '');
    if (/maxContentLength|maxBodyLength/i.test(msg)) {
      await sendTooLargeFallback(ctx, videoUrl);
      return;
    }
    throw downloadErr;
  }

  if (buffer.length > MAX_TELEGRAM_BYTES) {
    await sendTooLargeFallback(ctx, videoUrl);
    return;
  }

  // المحاولة 3: رفع الـ Buffer لتليجرام مع إعادة محاولة مرة واحدة لو حصل socket hang up
  const media = { source: buffer, filename: 'video.mp4' };
  try {
    await ctx.replyWithVideo(media, extra);
  } catch (uploadErr) {
    if (/socket hang up|ECONNRESET|ETIMEDOUT/i.test(String(uploadErr.message || ''))) {
      console.warn('Transient upload error, retrying once:', uploadErr.message);
      await new Promise((r) => setTimeout(r, 1500));
      await ctx.replyWithVideo(media, extra);
    } else {
      throw uploadErr;
    }
  }
}

async function sendTooLargeFallback(ctx, videoUrl) {
  await ctx.reply(
    'الفيديو حجمه أكبر من الحد الأقصى لرفع تليجرام (50 ميجا). تقدر تشوفه أو تحمّله مباشرة من الزر ده:',
    Markup.inlineKeyboard([Markup.button.url('📥 تحميل الفيديو مباشرة', videoUrl)])
  );
}

// 4. إعداد Express واختيار Webhook على Render أو Polling على الجهاز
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

    // رد فوري لتليجرام لمنع تكرار الرسائل
    res.sendStatus(200);

    bot.handleUpdate(req.body).catch((err) => {
      console.error('Webhook handleUpdate error:', err);
    });
  });

  server = app.listen(PORT, async () => {
    console.log(`Server running on port ${PORT} (Webhook mode)`);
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
  bot.launch({ dropPendingUpdates: true }).then(() => {
    isPolling = true;
    console.log('Bot started in local Polling mode');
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
