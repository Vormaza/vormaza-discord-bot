// Bot configuration (IDs are not secrets; tokens live in .env)
module.exports = {
  // AI
  AI_MODEL: 'claude-haiku-5-5',
  AI_TIMEOUT_MS: 45 * 1000, // give up on a slow Claude request after 45 seconds
  // The credit is meant to be used: no per-person limits (null = off). Only budgets guard against a
  // bug burning the whole credit. Set the per-person numbers again if spam ever becomes a problem.
  AI_USER_PER_MINUTE: null,
  AI_USER_PER_HOUR: null,
  AI_MONTHLY_BUDGET_USD: 195, // of the $200/month credit; AI pauses until the 1st above this
  AI_MONTHLY_WARN_USD: 190, // owner gets a DM when the month's spend reaches this
  AI_DAILY_BUDGET_USD: 60, // only catches a runaway bug (even heavy normal use stays far below this)
  // DM the owner when spend jumps far above normal (normal YoiGan use is a few cents a day)
  AI_SPIKE_ALERTS: [
    { hours: 1, usd: 1 },
    { hours: 24, usd: 5 },
    { hours: 72, usd: 12 },
  ],
  // Claude Haiku 5.5 price per 1M tokens (prompts up to 100K tokens), used to estimate spend
  AI_PRICE_PER_MTOK: { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  AI_LONG_PROMPT_TOKENS: 100000, // above this, Haiku 5.5 costs 5x ($0.50 / $2.50)
  AI_LONG_PROMPT_MULTIPLIER: 5,
  // People & servers
  OWNER_ID: '466646594910027776', // gets backups, problem alerts, and the monthly report by DM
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

  // Indonesian holiday greetings in #general (Google's public Indonesian holiday calendar)
  HOLIDAY_CALENDAR_URL: 'https://calendar.google.com/calendar/ical/id.indonesian%23holiday%40group.v.calendar.google.com/public/basic.ics',
  HOLIDAY_GREETING_HOUR_WIB: 7,
  HOLIDAY_COUNTDOWN_DAYS: 3, // "3 hari lagi menuju ..." for the big ones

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
  FEEDBACK_CHANNEL_ID: '734743247204778006', // #feedback (/saran)
  MOD_CHANNEL_ID: '1130830989359329290', // #mod (right-click → "Laporkan ke mod")

  // "Welcome back" when someone chats again after being away this long
  WELCOME_BACK_AFTER_MS: 30 * 24 * 60 * 60 * 1000,
  BUMP_CHANNEL_ID: '1182276020334768200', // #bump
  MINIGAMES_CHANNEL_ID: '1182279675192545340', // #minigames

  // Bump reminder (DISBOARD)
  DISBOARD_BOT_ID: '302050872383242240',
  BUMP_INTERVAL_MS: 2 * 60 * 60 * 1000, // 2 hours

  // Backups of data/ (local copy every night, DM to the owner once a week)
  BACKUP_HOUR_WIB: 3,
  BACKUP_DM_WEEKDAY: 0, // 0 = Sunday
  BACKUPS_TO_KEEP: 14,
  ALERT_COOLDOWN_MS: 6 * 60 * 60 * 1000, // the same kind of problem is DMed at most every 6 hours

  // Chat memory: how many recent channel messages the bot reads as context
  CHAT_HISTORY_LIMIT: 20,
  CHAT_HISTORY_MAX_AGE_MS: 3 * 60 * 60 * 1000, // ignore messages older than 3 hours

  // Music (/musik): yt-dlp fetches audio from YouTube, SoundCloud, etc. and ffmpeg decodes it
  YTDLP_PATH: process.env.YTDLP_PATH || 'yt-dlp',
  FFMPEG_PATH: process.env.FFMPEG_PATH || 'ffmpeg',
  MUSIC_MAX_QUEUE: 100,
  MUSIC_MAX_PLAYLIST: 50, // songs taken from one playlist link
  MUSIC_DEFAULT_VOLUME: 50, // percent
  MUSIC_IDLE_LEAVE_MS: 3 * 60 * 1000, // leave voice 3 minutes after the queue ends
  MUSIC_EMPTY_LEAVE_MS: 60 * 1000, // leave voice 1 minute after everyone else left

  // Image understanding
  MAX_IMAGES: 4,
  MAX_IMAGE_BYTES: 15 * 1024 * 1024, // largest Discord image we download (big ones are shrunk before sending)
};
