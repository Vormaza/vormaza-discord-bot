// ChatVM — Discord bot for the YoiGan! community server
require('dotenv').config({ quiet: true });

const {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  ApplicationFlagsBitField,
} = require('discord.js');
const { AI_MODEL } = require('./src/config');
const { registerCommands, handleInteraction } = require('./src/commands');
const { handleChatMessage } = require('./src/features/chat');
const { handleBumpMessage, restoreBumpReminder } = require('./src/features/bump');
const { handleGameMessage, startMinigames } = require('./src/features/games');
const { startServerInfo } = require('./src/features/serverInfo');
const { handleMemberJoin, handleMemberLeave } = require('./src/features/welcome');
const { trackMessage, startActivityTracking, saveActivity } = require('./src/features/activity');
const { startReminders } = require('./src/features/reminders');
const { startEvents } = require('./src/features/events');
const { startCelebrations } = require('./src/features/celebrations');
const { startGiveaways } = require('./src/features/giveaways');
const { handleVoiceStateUpdate } = require('./src/features/music');
const { handleAfkMessage } = require('./src/features/afk');
const { startHolidays } = require('./src/features/holidays');
const { startStatusRotation } = require('./src/features/status');
const { handleSongQuizMessage } = require('./src/features/songQuiz');
const { handleForumThread } = require('./src/features/forumHelper');
const { startMaintenance, markCleanShutdown, reportProblem } = require('./src/features/maintenance');
const { startMonthlyReport } = require('./src/features/monthlyReport');
const { startWrapped } = require('./src/features/wrapped');
const { startFreeGames } = require('./src/features/freeGames');
const { startWishlist } = require('./src/features/wishlist');
const { startMabar } = require('./src/features/mabar');
const { startChatStarter, noteMessage } = require('./src/features/chatStarter');
const { startGuard, handleGuardMessage, handleGuardJoin } = require('./src/features/guard');
const { flushAchievements } = require('./src/features/achievements');
const { startGameNews } = require('./src/features/gameNews');
const { startSteamSales } = require('./src/features/steamSales');
const { handleVoiceLog, startVoiceLog } = require('./src/features/voiceLog');
const messageLog = require('./src/features/messageLog');
const { startLockdown } = require('./src/features/lockdown');
const { startRamadan } = require('./src/features/ramadan');
const invites = require('./src/features/invites');
const boosts = require('./src/features/boosts');
const { flushWrites } = require('./src/storage');

// The Presence Intent (for /lagimain) must be switched on in the Developer Portal.
// Asking for it while it's off makes login fail, so only request it when it's enabled.
async function isPresenceIntentEnabled() {
  try {
    const app = await new REST().setToken(process.env.DISCORD_TOKEN).get(Routes.currentApplication());
    const flags = new ApplicationFlagsBitField(app.flags);
    return flags.has('GatewayPresence') || flags.has('GatewayPresenceLimited');
  } catch {
    return false;
  }
}

async function main() {
  const presenceEnabled = await isPresenceIntentEnabled();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates, // voice activity for Member of the Week
      GatewayIntentBits.GuildInvites, // invite tracker
      ...(presenceEnabled ? [GatewayIntentBits.GuildPresences] : []), // /lagimain
    ],
    partials: [Partials.Message, Partials.Channel, Partials.GuildMember, Partials.User],
    // Never ping @everyone/@here or roles from bot messages; user mentions still work
    allowedMentions: { parse: ['users'], repliedUser: true },
  });

  // Keep the bot alive on connection problems instead of crashing
  client.on(Events.Error, (error) => console.error('Discord client error:', error.message));
  client.on(Events.ShardError, (error) => console.error('Discord connection error:', error.message));
  process.on('unhandledRejection', (error) => {
    console.error('Unhandled promise rejection:', error);
    reportProblem('unhandled', `Ada error yang tidak tertangani: \`${String(error?.message ?? error).slice(0, 300)}\``);
  });
  process.on('uncaughtException', (error) => {
    console.error('Uncaught exception:', error);
    // Let systemd restart the bot; the crash DM is sent on the next start
    setTimeout(() => process.exit(1), 1000);
  });

  client.once('clientReady', async () => {
    console.log(`✅ Bot is ready! Logged in as ${client.user.tag}`);
    console.log(`🧠 AI model: ${AI_MODEL}`);
    console.log(`👀 Presence intent (/lagimain): ${presenceEnabled ? 'on' : 'off'}`);
    console.log('🤖 Listening for mentions and replies...');

    try {
      await registerCommands(client);
    } catch (error) {
      console.error('Error registering slash commands:', error.message);
    }

    // Each feature starts on its own: one that is slow (e.g. catching up a missed week) or fails
    // never delays or stops the others.
    const starters = {
      maintenance: () => startMaintenance(client),
      reminders: () => startReminders(client),
      events: () => startEvents(client),
      giveaways: () => startGiveaways(client),
      mabar: () => startMabar(client),
      status: () => startStatusRotation(client),
      guard: () => startGuard(),
      serverInfo: () => startServerInfo(client),
      bump: () => restoreBumpReminder(client),
      activity: () => startActivityTracking(client),
      voiceLog: () => startVoiceLog(client),
      celebrations: () => startCelebrations(client),
      minigames: () => startMinigames(client),
      holidays: () => startHolidays(client),
      monthlyReport: () => startMonthlyReport(client),
      wrapped: () => startWrapped(client),
      freeGames: () => startFreeGames(client),
      wishlist: () => startWishlist(client),
      chatStarter: () => startChatStarter(client),
      gameNews: () => startGameNews(client),
      steamSales: () => startSteamSales(client),
      lockdown: () => startLockdown(client),
      ramadan: () => startRamadan(client),
      invites: () => invites.startInvites(client),
    };
    for (const [name, start] of Object.entries(starters)) {
      Promise.resolve()
        .then(start)
        .catch((error) => {
          console.error(`Failed to start ${name}:`, error);
          reportProblem(`start-${name}`, `Fitur **${name}** gagal dinyalakan: \`${String(error?.message ?? error).slice(0, 200)}\``);
        });
    }
  });

  client.on(Events.MessageCreate, async (message) => {
    try {
      // DISBOARD is a bot, so check bumps before ignoring bots
      if (handleBumpMessage(message)) return;
      if (boosts.isBoostMessage(message)) {
        await boosts.handleBoostMessage(message);
        return;
      }
      if (message.author.bot) return;
      // Scam links and spam are removed before anything else sees them
      if (await handleGuardMessage(message)) return;

      noteMessage(message);
      trackMessage(message);
      await handleAfkMessage(message);
      if (await handleSongQuizMessage(message, client)) return;
      if (await handleGameMessage(message, client)) return;
      await handleChatMessage(message, client);
    } catch (error) {
      console.error('Error handling message:', error);
      await message.reply('Oops, ada yang error. Coba lagi ya 😅').catch(() => {});
    }
  });

  // Edited messages: a harmless message edited into a scam link is caught too
  client.on(Events.MessageUpdate, async (oldMessage, newMessage) => {
    try {
      const message = newMessage.partial ? await newMessage.fetch().catch(() => null) : newMessage;
      if (!message || !message.author || message.author.bot) return;
      if (oldMessage && !oldMessage.partial && oldMessage.content === message.content) return; // only embeds loaded
      await handleGuardMessage(message, { edited: true });
    } catch (error) {
      console.error('Error checking edited message:', error.message);
    }
  });

  // Message log: deleted and edited messages copied to the mod channel
  client.on(Events.MessageDelete, (message) => {
    messageLog.handleMessageDelete(message).catch((error) => console.error('Message log (delete) failed:', error.message));
  });
  client.on(Events.MessageBulkDelete, (messages, channel) => {
    messageLog.handleMessageDeleteBulk(messages, channel).catch((error) => console.error('Message log (bulk) failed:', error.message));
  });
  client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
    messageLog.handleMessageEdit(oldMessage, newMessage).catch((error) => console.error('Message log (edit) failed:', error.message));
  });

  client.on(Events.InteractionCreate, handleInteraction);
  client.on(Events.ThreadCreate, (thread, newlyCreated) => {
    try {
      handleForumThread(thread, newlyCreated);
    } catch (error) {
      console.error('Error handling new thread:', error.message);
    }
  });
  client.on(Events.GuildMemberAdd, (member) => {
    invites.trackJoin(member); // before the welcome, which shows who invited them
    handleGuardJoin(member).catch((error) => console.error('Guard join check failed:', error.message));
    return handleMemberJoin(member);
  });
  client.on(Events.GuildMemberRemove, handleMemberLeave);
  client.on(Events.InviteCreate, invites.trackInviteCreate);
  client.on(Events.GuildCreate, (guild) => invites.refresh(guild));
  // Server boosts: a thank-you in the general channel
  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    boosts.handleMemberUpdate(oldMember, newMember).catch((error) => console.error('Boost thanks failed:', error.message));
  });
  client.on(Events.VoiceStateUpdate, handleVoiceStateUpdate);
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    handleVoiceLog(oldState, newState).catch((error) => console.error('Voice log failed:', error.message));
  });

  // Save activity stats before the bot stops
  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`🛑 ${signal} received, saving data...`);
    // Save everything that is waiting (activity, badges, queued writes) before exiting,
    // so nothing is lost or announced twice after the restart
    await saveActivity().catch(() => {});
    await flushAchievements().catch(() => {});
    await flushWrites().catch(() => {});
    markCleanShutdown();
    client.destroy();
    process.exit(0);
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await client.login(process.env.DISCORD_TOKEN);
}

main().catch((error) => {
  console.error('Bot failed to start:', error.message);
  process.exit(1);
});
