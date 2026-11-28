// Bot configuration (IDs are not secrets; tokens live in .env)
module.exports = {
  // AI
  AI_MODEL: 'claude-haiku-5-5',
  AI_TIMEOUT_MS: 45 * 1000, // give up on a slow Claude request after 45 seconds
  // People & servers
  OWNER_ID: '466646594910027776',
  YOIGAN_GUILD_ID: '451760111417819146',

  // Where the bot keeps its data files (activity stats)
  DATA_DIR: process.env.DATA_DIR || require('node:path').join(__dirname, '..', 'data'),

  // Member of the Week (announced in #general every Monday 00:00 WIB)
  MOTW_ROLE_ID: '1122360570931314728', // "Member of the Week"
  ACTIVITY_MESSAGE_COOLDOWN_MS: 60 * 1000, // a user's messages count at most once per minute
  VOICE_MINUTES_PER_POINT: 5, // 1 point per 5 minutes in voice
  // /event reminders ping this role (1 hour and 10 minutes before)
  EVENTS_ROLE_ID: '1114869343507980338', // "Events"

  // Birthdays + join anniversaries are announced in #general every day at this hour (WIB)
  CELEBRATION_HOUR_WIB: 8,

  // /ingatkan limits
  MAX_REMINDERS_PER_USER: 10,
  MAX_REMINDER_DAYS: 30,

  ACTIVITY_EXCLUDED_CHANNEL_IDS: [
    '1182276020334768200', // #bump
    '451761499896283147', // #bots
    '1072702830282022993', // #bot
  ],

  // YoiGan! channels
  WELCOME_CHANNEL_ID: '475617095351009281', // #general (welcome, goodbye, weekly/monthly awards)
  RULES_CHANNEL_ID: '452508990425792512', // #rules (the bot reads it to answer questions)
  BUMP_CHANNEL_ID: '1182276020334768200', // #bump
  MINIGAMES_CHANNEL_ID: '1182279675192545340', // #minigames

  // Bump reminder (DISBOARD)
  DISBOARD_BOT_ID: '302050872383242240',
  BUMP_INTERVAL_MS: 2 * 60 * 60 * 1000, // 2 hours

  // Chat memory: how many recent channel messages the bot reads as context
  CHAT_HISTORY_LIMIT: 20,
  CHAT_HISTORY_MAX_AGE_MS: 3 * 60 * 60 * 1000, // ignore messages older than 3 hours

  // Image understanding
  MAX_IMAGES: 4,
  MAX_IMAGE_BYTES: 5 * 1024 * 1024, // Claude API limit per image
};
