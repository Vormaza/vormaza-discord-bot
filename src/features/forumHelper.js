// Forum answers: a new post in the server's Q&A forum gets a first answer from ChatVM if no member has
// replied after a short wait, so questions never sit unanswered. Posts that don't need an answer are skipped.
// The forum is set in /pengaturan (forumChannelId); YoiGan uses its forum named "forum" until an admin sets one.
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { generateWithTools, logApiError, AIRefusalError } = require('../ai');
const { getSetting, isSettingSet } = require('../guildSettings');
const { YOIGAN_GUILD_ID } = require('../config');
const { getImageAttachments, loadImageBlocks } = require('../images');
const { getServerInfo } = require('./serverInfo');
const { TOOLS, createToolRunner } = require('./chatTools');

const WAIT_MS = 3 * 60 * 1000; // give members a chance to answer first
const FORUM_TOOLS = TOOLS.filter((tool) => !['remember_fact', 'forget_fact'].includes(tool.name));
const SKIP = 'SKIP';

const FORUM_TASK = `
FORUM POST:
- This is a new post in the server's Q&A forum. Write the first reply: answer the question or help with the problem directly and
  practically, in the language of the post. Use your tools when live data helps (prices, free games, member stats).
- Keep it as short as the question allows. Don't repeat the question back. No greeting paragraph.
- If you are not sure, say what you know and suggest where to check, but still help.
- If the post doesn't need an answer from a bot (just sharing, a meme, an announcement, a discussion opener with no question),
  reply with exactly ${SKIP} and nothing else.`;

function forumChannelId(guild) {
  if (isSettingSet(guild.id, 'forumChannelId')) return getSetting(guild.id, 'forumChannelId');
  if (guild.id !== YOIGAN_GUILD_ID) return null;
  return guild.channels?.cache?.find((c) => c.type === ChannelType.GuildForum && /(^|[^a-z])forum$/i.test(c.name))?.id ?? null;
}

const pending = new Set(); // thread ids waiting for their answer

async function answerPost(thread) {
  pending.delete(thread.id);
  const fresh = await thread.fetch().catch(() => null);
  if (!fresh || fresh.archived || fresh.locked) return;
  const starter = await thread.fetchStarterMessage().catch(() => null);
  if (!starter || starter.author.bot) return;

  // Someone already answered, or ChatVM was asked directly (the chat reply handles it): stay out
  const recent = await thread.messages.fetch({ limit: 20 }).catch(() => null);
  if (!recent) return;
  if ([...recent.values()].some((m) => m.id !== starter.id && (m.author.id !== starter.author.id || m.author.bot))) return;
  const botId = thread.client?.user?.id ?? thread.guild.members.me?.id;
  if (botId && [...recent.values()].some((m) => new RegExp(`<@!?${botId}>`).test(m.content ?? ''))) return;

  const me = thread.guild.members.me;
  if (!thread.permissionsFor(me)?.has([PermissionFlagsBits.SendMessagesInThreads, PermissionFlagsBits.ViewChannel])) return;

  const parent = thread.parent;
  const tags = (thread.appliedTags ?? [])
    .map((id) => parent?.availableTags?.find((t) => t.id === id)?.name)
    .filter(Boolean);
  // Whatever the author added after the first message counts too
  const followUps = [...recent.values()].filter((m) => m.id !== starter.id).reverse().map((m) => m.content).filter(Boolean);
  const text = [starter.content, ...followUps].join('\n').trim();
  const images = await loadImageBlocks(getImageAttachments(starter));
  if (!text && !images.length && !thread.name) return;

  const { personaPrompt } = require('./chat');
  const serverInfo = getServerInfo(thread.guild.id);
  const persona = personaPrompt(thread.guild.name);
  const authorName = starter.member?.displayName ?? starter.author.username;
  let reply;
  try {
    reply = await generateWithTools({
      system: `${persona}\n${FORUM_TASK}${serverInfo ? `\n\n<server_info>\n${serverInfo}\n</server_info>` : ''}`,
      content: [
        ...images,
        {
          type: 'text',
          text: `<forum_post author="${authorName}"${tags.length ? ` tags="${tags.join(', ')}"` : ''}>\n`
            + `Judul: ${thread.name}\n\n${text || '(hanya gambar)'}\n</forum_post>`,
        },
      ],
      // No memory tools here: a forum post isn't a conversation with ChatVM, so nothing is saved about the author
      tools: FORUM_TOOLS,
      runTool: createToolRunner(starter),
      cacheSystem: true,
    });
  } catch (error) {
    if (!(error instanceof AIRefusalError)) logApiError('forum', error);
    return;
  }
  reply = reply?.trim();
  if (!reply || reply === SKIP || reply.startsWith(SKIP)) return;
  await require('./chat').sendReply(starter, reply);
  console.log(`💬 Answered forum post (${thread.guild.id})`);
}

// ThreadCreate handler
function handleForumThread(thread, newlyCreated) {
  if (!newlyCreated || !thread.guild || pending.has(thread.id)) return;
  const forumId = forumChannelId(thread.guild);
  if (!forumId || thread.parentId !== forumId) return;
  pending.add(thread.id);
  setTimeout(() => answerPost(thread).catch((error) => console.error('Forum answer failed:', error.message)), WAIT_MS);
}

module.exports = { handleForumThread, forumChannelId, answerPost };
