// /musik: play music in voice channels.
// Sources: YouTube & SoundCloud (search or link), YouTube playlists, Spotify songs, playlists,
// albums and artists (looked up on YouTube), any yt-dlp-supported link, and direct radio streams.
// yt-dlp fetches the audio, ffmpeg decodes it, @discordjs/voice sends it to Discord.
const { spawn, execFile } = require('node:child_process');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  escapeMarkdown,
} = require('discord.js');
const {
  AudioPlayerStatus,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
} = require('@discordjs/voice');
const {
  YTDLP_PATH,
  FFMPEG_PATH,
  MUSIC_MAX_QUEUE,
  MUSIC_MAX_PLAYLIST,
  MUSIC_DEFAULT_VOLUME,
  MUSIC_IDLE_LEAVE_MS,
  MUSIC_EMPTY_LEAVE_MS,
} = require('../config');
const { getDisplayName, truncate } = require('../utils');
const { getSetting, setSetting } = require('../guildSettings');
const lyrics = require('./lyrics');

const MUSIC_COLOR = 0x1db954;
const YTDLP_TIMEOUT_MS = 45 * 1000;
const QUEUE_PAGE_SIZE = 15;

// Radio presets are searches, not fixed links: 24/7 live streams change their IDs often
const RADIO_STATIONS = {
  lofi: { label: 'Lofi Hip Hop', query: 'lofi hip hop radio beats to relax study lofi girl live' },
  synthwave: { label: 'Synthwave', query: 'synthwave radio beats to chill game lofi girl live' },
  jazz: { label: 'Jazz Lofi', query: 'jazz lofi radio beats to chill study lofi girl live' },
  sleep: { label: 'Lofi Sleep', query: 'lofi hip hop radio beats to sleep chill lofi girl live' },
  cafe: { label: 'Cafe Jazz', query: 'relaxing jazz piano radio 24/7 live stream cafe' },
};
const RADIO_CHOICES = Object.entries(RADIO_STATIONS).map(([value, { label }]) => ({ name: label, value }));

const SOURCE_LABELS = {
  Youtube: 'YouTube',
  YoutubeTab: 'YouTube',
  Soundcloud: 'SoundCloud',
  Bandcamp: 'Bandcamp',
  Generic: 'Radio / stream',
  direct: 'Radio / stream',
};

const states = new Map(); // guildId -> music state

// ── Helpers ───────────────────────────────────────────────

function formatDuration(seconds) {
  if (!seconds && seconds !== 0) return 'LIVE';
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function isUrl(text) {
  return /^https?:\/\//i.test(text);
}

// Private, loopback, link-local and cloud-metadata addresses: a member's link must never make the
// server fetch these (it would let them poke at the VPS's own network)
// "::ffff:a9fe:a9fe" (IPv4-mapped IPv6 in hex) -> "169.254.169.254"
function unmapIpv4(address) {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  const dotted = ip.match(/^(?:0:0:0:0:0|:):ffff:(\d+\.\d+\.\d+\.\d+)$/) ?? ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = ip.match(/^(?:0:0:0:0:0|:):ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const a = parseInt(hex[1], 16);
    const b = parseInt(hex[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return ip;
}

function isPrivateAddress(address) {
  const ip = unmapIpv4(address);
  if (/^(0|10|127)\./.test(ip)) return true;
  if (/^198\.1[89]\./.test(ip)) return true; // benchmarking
  const first = Number(ip.split('.')[0]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip) && first >= 224) return true; // multicast and reserved
  if (/^169\.254\./.test(ip) || /^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true; // carrier-grade NAT
  if (ip === '::1' || ip === '::' || /^f[cd]/i.test(ip) || /^fe[89ab]/i.test(ip) || /^ff/i.test(ip)) return true;
  // IPv6 forms that carry an IPv4 address inside (NAT64, IPv4-compatible, 6to4, Teredo): never a music host
  if (/^64:ff9b:/i.test(ip) || /^2002:/i.test(ip) || /^2001:0?:/i.test(ip) || /^2001:0000:/i.test(ip)) return true;
  if (/^::[0-9a-f.]/i.test(ip)) return true; // "::7f00:1", "::127.0.0.1" (IPv4-mapped "::ffff:" was unmapped above)
  return false;
}

// Follows redirects ourselves (max 5), checking every hop, so a public link can't bounce to an internal one
async function resolvePublicUrl(text) {
  let url = await assertPublicUrl(text);
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(8000) }).catch(() => null);
    const location = response && response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) return url;
    url = await assertPublicUrl(new URL(location, url).href);
  }
  throw new Error('Link itu terlalu banyak redirect.');
}

// Throws if a link isn't a public http(s) address
async function assertPublicUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Link tidak valid.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Cuma link http/https yang bisa diputar.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) throw new Error('Link itu tidak bisa diputar.');
  const addresses = await require('node:dns').promises.lookup(host, { all: true }).catch(() => null);
  if (!addresses?.length) throw new Error('Alamat link itu tidak ditemukan.');
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error('Link itu tidak bisa diputar.');
  return url;
}

function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    execFile(
      YTDLP_PATH,
      ['--no-warnings', '-J', ...args],
      { timeout: YTDLP_TIMEOUT_MS, maxBuffer: 50 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error((stderr || error.message).split('\n').filter(Boolean).pop()));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error('yt-dlp returned invalid data'));
        }
      },
    );
  });
}

function toTrack(info, requestedBy) {
  const thumbnail = info.thumbnail ?? info.thumbnails?.at(-1)?.url ?? null;
  return {
    title: info.title ?? info.url ?? 'Tanpa judul',
    url: info.webpage_url ?? info.url,
    duration: info.live_status === 'is_live' || info.is_live ? null : (info.duration ?? null),
    isLive: info.live_status === 'is_live' || Boolean(info.is_live),
    source: SOURCE_LABELS[info.extractor_key ?? info.ie_key] ?? info.extractor_key ?? info.ie_key ?? 'Link',
    thumbnail,
    uploader: info.uploader ?? info.channel ?? null,
    requestedBy,
    direct: false,
  };
}

// Spotify can't be streamed: read the song title + artist from the page and find it on YouTube
async function spotifyToSearch(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  const html = await response.text();
  const decode = (text) => text
    .replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');

  // Page title looks like "Song - song and lyrics by Artist | Spotify"
  const pageTitle = html.match(/<title>([^<]*)<\/title>/)?.[1];
  const parsed = pageTitle && decode(pageTitle).match(/^(.*?) - song(?: and lyrics)? by (.*?) \| Spotify/);
  if (parsed) return `${parsed[2]} - ${parsed[1]}`;

  const ogTitle = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1];
  if (!ogTitle) throw new Error('Spotify song not found');
  return decode(ogTitle);
}

async function search(query, source, requestedBy) {
  const prefixes = source === 'soundcloud' ? ['scsearch1'] : source === 'youtube' ? ['ytsearch1'] : ['ytsearch1', 'scsearch1'];
  let lastError;
  for (const prefix of prefixes) {
    try {
      const result = await runYtDlp(['--flat-playlist', `${prefix}:${query}`]);
      const entry = result.entries?.[0];
      if (entry) {
        const track = toTrack(entry, requestedBy);
        if (!track.url?.startsWith('http')) track.url = entry.url;
        if (prefix === 'scsearch1') track.source = 'SoundCloud';
        if (prefix === 'ytsearch1') track.source = 'YouTube';
        return [track];
      }
    } catch (error) {
      lastError = error; // e.g. YouTube blocked: fall back to SoundCloud
    }
  }
  if (lastError) throw lastError;
  return [];
}

// An error whose message is meant to be shown to the member as is
const userError = (message) => Object.assign(new Error(message), { forUser: true });

// Spotify playlist, album, or artist (top songs): the public embed page lists the songs without needing
// a Spotify account. Songs go into the queue right away and are looked up on YouTube when their turn comes,
// so a 50-song playlist doesn't wait for 50 searches.
const SPOTIFY_COLLECTION = /^\/(?:intl-[\w-]+\/)?(playlist|album|artist)\/([A-Za-z0-9]{10,40})/;
const SPOTIFY_KIND_LABELS = { playlist: 'playlist', album: 'album', artist: 'lagu populer' };

async function spotifyCollection(kind, id, source, requestedBy) {
  let entity = null;
  try {
    const response = await fetch(`https://open.spotify.com/embed/${kind}/${id}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const json = (await response.text()).match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s)?.[1];
      entity = json ? JSON.parse(json)?.props?.pageProps?.state?.data?.entity : null;
    }
  } catch (error) {
    console.error('[music] Spotify list failed:', error.message);
  }
  const list = (entity?.trackList ?? []).filter((t) => t?.title);
  if (!list.length) throw userError(`${{ playlist: 'Playlist', album: 'Album', artist: 'Artis' }[kind]} Spotify itu tidak bisa dibuka atau kosong (mungkin privat) 😕`);

  // Only an album's cover belongs to every song in it; the others get the YouTube thumbnail later
  const images = entity.visualIdentity?.image ?? entity.coverArt?.sources ?? [];
  const cover = kind === 'album' ? [...images].sort((a, b) => (b.maxWidth ?? 0) - (a.maxWidth ?? 0))[0]?.url ?? null : null;
  // Lookups happen one by one later, so a Spotify list may fill the whole queue (the embed lists up to 100)
  const tracks = list.slice(0, MUSIC_MAX_QUEUE).map((t) => {
    const artists = (t.subtitle || (kind === 'artist' ? entity.name : '') || '').trim();
    const trackId = t.uri?.split(':')[2];
    return {
      title: artists ? `${artists} - ${t.title}` : t.title,
      url: trackId ? `https://open.spotify.com/track/${trackId}` : `https://open.spotify.com/${kind}/${id}`,
      duration: t.duration ? Math.round(t.duration / 1000) : null,
      isLive: false,
      source: 'Spotify',
      thumbnail: cover,
      uploader: artists || null,
      requestedBy,
      direct: false,
      // Searched when the song is up next: first artist + title finds the right upload most often
      lookup: artists ? `${artists.split(',')[0]} - ${t.title}` : t.title,
      lookupSource: source,
    };
  });
  tracks.collection = { kind, name: entity.name ?? entity.title ?? null, total: list.length };
  return tracks;
}

// Find a queued Spotify song on YouTube/SoundCloud (once; later calls reuse the same lookup)
function lookUpTrack(track) {
  track.lookupPromise ??= (async () => {
    const [found] = await search(track.lookup, track.lookupSource, track.requestedBy);
    if (!found?.url) throw new Error(`not found: ${track.lookup}`);
    track.url = found.url;
    track.source = `Spotify → ${found.source}`;
    track.thumbnail ??= found.thumbnail;
    track.duration ??= found.duration;
    delete track.lookup;
  })();
  track.lookupPromise.catch(() => {}); // a prefetch nobody waits for must not crash the bot
  return track.lookupPromise;
}

// ── Autoplay ──────────────────────────────────────────────
// When the queue runs out, keep going with a song like the last one, taken from YouTube's own "Mix" for it.
// Off by default; /musik autoplay switches it per server.

const AUTOPLAY_HISTORY = 50;

function autoplayOn(guildId) {
  return getSetting(guildId, 'musicAutoplay') === true;
}

function youtubeId(url) {
  return String(url ?? '').match(/(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})/)?.[1] ?? null;
}

// Same song, different upload: "Hindia - Evaluasi (Official Video)" and "(Lyrics)" count as one
const songKey = (title) => lyrics.normalize(lyrics.cleanTitle(title));

function rememberPlayed(state, track) {
  state.history ??= [];
  state.history.push({ id: youtubeId(track.url), key: songKey(track.title) });
  if (state.history.length > AUTOPLAY_HISTORY) state.history.shift();
}

// One similar song for `seed`, skipping anything played recently or already queued (null if none)
function findAutoplayTrack(state, seed) {
  state.autoplayPromise ??= (async () => {
    try {
      let id = youtubeId(seed.url);
      if (!id) {
        // SoundCloud or radio: find the song on YouTube first to get a Mix for it
        const [found] = await search(lyrics.cleanTitle(seed.title), 'youtube', seed.requestedBy).catch(() => []);
        id = youtubeId(found?.url);
      }
      if (!id) return null;
      const mix = await runYtDlp(['--flat-playlist', '--playlist-end', '30', '--', `https://www.youtube.com/watch?v=${id}&list=RD${id}`]);
      const playedIds = new Set([id, ...(state.history ?? []).map((h) => h.id)]);
      const playedKeys = new Set((state.history ?? []).map((h) => h.key));
      for (const t of [state.current, ...state.queue]) {
        if (!t) continue;
        playedIds.add(youtubeId(t.url));
        playedKeys.add(songKey(t.title));
      }
      const candidates = (mix.entries ?? []).filter((e) => e.id && e.title
        && !playedIds.has(e.id) && !playedKeys.has(songKey(e.title))
        && e.live_status !== 'is_live' && (!e.duration || (e.duration >= 60 && e.duration <= 15 * 60)));
      // A little variety: one of the closest five
      const pick = candidates[Math.floor(Math.random() * Math.min(5, candidates.length))];
      if (!pick) return null;
      const track = toTrack(pick, seed.requestedBy);
      track.url = `https://www.youtube.com/watch?v=${pick.id}`;
      track.source = 'YouTube';
      track.autoplay = true;
      return track;
    } catch (error) {
      console.error('[music] autoplay failed:', error.message);
      return null;
    } finally {
      state.autoplayPromise = null;
    }
  })();
  return state.autoplayPromise;
}

// While the last song plays, line up the next autoplay song so the switch is instant
function prepareAutoplay(state, playing) {
  if (state.loop !== 'off' || state.queue.length || !autoplayOn(state.guildId)) return;
  findAutoplayTrack(state, playing).then((track) => {
    if (track && !state.destroyed && state.current === playing && !state.queue.length) state.queue.push(track);
  });
}

// Text or link -> list of tracks
async function resolveTracks(query, source, requestedBy) {
  if (!isUrl(query)) return search(query, source, requestedBy);

  const url = await assertPublicUrl(query);
  const known = /(^|\.)(youtube\.com|youtu\.be|soundcloud\.com|spotify\.com|bandcamp\.com|twitch\.tv)$/i.test(url.hostname);
  if (url.hostname === 'open.spotify.com') {
    if (/^\/(intl-[\w-]+\/)?track\//.test(url.pathname)) {
      return search(await spotifyToSearch(url.href), source, requestedBy);
    }
    const collection = url.pathname.match(SPOTIFY_COLLECTION);
    if (collection) return spotifyCollection(collection[1], collection[2], source, requestedBy);
    throw userError('Dari Spotify, yang bisa diputar: link lagu, playlist, album, atau artis.');
  }

  try {
    // Unknown sites: resolve redirects ourselves first, so yt-dlp only ever sees a checked public address
    const target = known ? url : await resolvePublicUrl(url.href);
    const info = await runYtDlp(['--flat-playlist', '--playlist-end', String(MUSIC_MAX_PLAYLIST), '--', target.href]);
    const tracks = (info.entries ? info.entries.filter((e) => e.url) : [info]).map((e) => toTrack(e, requestedBy));
    if (known) return tracks;
    // Playlist entries from an unknown site could point anywhere: keep only public ones
    const safe = [];
    for (const track of tracks) {
      if (await assertPublicUrl(track.url).then(() => true).catch(() => false)) safe.push(track);
    }
    if (!safe.length) throw new Error('Link itu tidak bisa diputar.');
    return safe;
  } catch (error) {
    // Not a page yt-dlp knows: treat it as a direct audio stream (internet radio)
    if (error.message === 'Link itu tidak bisa diputar.' || error.message.startsWith('Link itu terlalu')) throw error;
    const stream = await resolvePublicUrl(url.href);
    return [{
      title: stream.hostname,
      url: stream.href,
      duration: null,
      isLive: true,
      source: SOURCE_LABELS.direct,
      thumbnail: null,
      uploader: null,
      requestedBy,
      direct: true,
    }];
  }
}

// ── Playback ──────────────────────────────────────────────

function killProcesses(state) {
  for (const child of state.processes) {
    child.stoppedByBot = true;
    child.kill('SIGKILL');
  }
  state.processes = [];
}

function createStream(state, track) {
  const ffmpegArgs = ['-loglevel', 'error'];
  let ytdlp = null;

  if (track.direct) {
    // Only network protocols, so a stream can't read local files
    ffmpegArgs.push('-protocol_whitelist', 'http,https,tcp,tls', '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5', '-i', track.url);
  } else {
    ytdlp = spawn(YTDLP_PATH, [
      '--no-warnings', '--quiet', '--no-playlist', '-f', 'bestaudio/best', '-o', '-', '--', track.url,
    ]);
    // Only read what yt-dlp pipes in: a playlist file in the pipe can't make ffmpeg open other URLs
    ffmpegArgs.push('-protocol_whitelist', 'pipe', '-i', 'pipe:0');
  }
  ffmpegArgs.push('-vn', '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1');

  const ffmpeg = spawn(FFMPEG_PATH, ffmpegArgs);
  if (ytdlp) {
    ytdlp.stdout.pipe(ffmpeg.stdin);
    ytdlp.stdout.on('error', () => {});
    ffmpeg.stdin.on('error', () => {}); // pipe closed on skip: not an error
    let errorText = '';
    ytdlp.stderr.on('data', (data) => { errorText += data.toString(); });
    ytdlp.on('close', (code) => {
      if (code === 0 || ytdlp.stoppedByBot) return;
      console.error('[music] yt-dlp failed:', errorText.trim().split('\n').pop());
      const blocked = /sign in|not a bot|confirm/i.test(errorText);
      if (blocked) {
        require('./maintenance').reportProblem('youtube-blocked',
          'YouTube menolak permintaan dari server ("confirm you\'re not a bot"). `/musik` masih bisa pakai SoundCloud; YouTube biasanya pulih sendiri setelah beberapa jam.');
      }
      state.textChannel.send({
        content: blocked
          ? `⚠️ YouTube sedang menolak permintaan dari server untuk **${truncate(track.title, 80)}**. Coba lagi nanti, atau pakai \`sumber: SoundCloud\`.`
          : `⚠️ **${truncate(track.title, 80)}** tidak bisa diputar, lanjut ke lagu berikutnya.`,
        allowedMentions: { parse: [] },
      }).catch(() => {});
    });
  }
  ffmpeg.stderr.on('data', (data) => console.error('[music] ffmpeg:', data.toString().trim()));
  ffmpeg.stdout.on('error', () => {});

  state.processes = [ytdlp, ffmpeg].filter(Boolean);
  return ffmpeg.stdout;
}

function controlsRow(state) {
  const paused = state.player.state.status === AudioPlayerStatus.Paused;
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('music:pause').setEmoji(paused ? '▶️' : '⏸️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('music:skip').setEmoji('⏭️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('music:stop').setEmoji('⏹️').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('music:queue').setEmoji('📜').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('music:lyrics').setEmoji('🎤').setStyle(ButtonStyle.Secondary),
  );
}

function nowPlayingEmbed(state) {
  const track = state.current;
  const embed = new EmbedBuilder()
    .setColor(MUSIC_COLOR)
    .setAuthor({ name: '🎵 Sedang diputar' })
    .setTitle(truncate(track.title, 250))
    .setURL(track.url.startsWith('http') ? track.url : null)
    .addFields(
      { name: 'Durasi', value: formatDuration(track.duration), inline: true },
      { name: 'Sumber', value: track.source, inline: true },
      { name: 'Diminta oleh', value: track.autoplay ? '📻 Autoplay' : `<@${track.requestedBy.id}>`, inline: true },
    )
    .setFooter({
      text: `Volume ${state.volume}% • Ulang: ${{ off: 'mati', lagu: 'lagu ini', antrean: 'antrean' }[state.loop]} • Autoplay: ${autoplayOn(state.guildId) ? 'nyala' : 'mati'} • ${state.queue.filter((t) => !t.autoplay).length} lagu di antrean`,
    });
  if (track.thumbnail) embed.setThumbnail(track.thumbnail);
  return embed;
}

async function announceNowPlaying(state) {
  const payload = {
    embeds: [nowPlayingEmbed(state)],
    components: [controlsRow(state)],
    allowedMentions: { parse: [] },
  };
  // Remove the buttons from the previous "now playing" message
  await state.nowPlayingMessage?.edit({ components: [] }).catch(() => {});
  state.nowPlayingMessage = await state.textChannel.send(payload).catch(() => null);
}

function scheduleIdleLeave(state) {
  clearTimeout(state.idleTimer);
  state.idleTimer = setTimeout(() => {
    if (!state.current) {
      state.textChannel.send('👋 Antrean kosong, aku keluar dari voice dulu ya.').catch(() => {});
      destroyState(state.guildId);
    }
  }, MUSIC_IDLE_LEAVE_MS);
}

async function playNext(state) {
  if (state.destroyed) return;
  killProcesses(state);

  const previous = state.current;
  if (state.current) {
    if (state.loop === 'lagu') state.queue.unshift(state.current);
    else if (state.loop === 'antrean') state.queue.push(state.current);
  }

  const next = state.queue.shift();
  state.current = next ?? null;

  if (next) state.lastPlayed = next;
  if (!next && state.lastPlayed && state.loop === 'off' && autoplayOn(state.guildId)) {
    // Queue ran out before a song was lined up: find one now
    const track = await findAutoplayTrack(state, state.lastPlayed);
    if (state.destroyed || state.current || state.queue.length) {
      if (!state.destroyed && !state.current) playNext(state);
      return;
    }
    if (track) {
      state.queue.push(track);
      playNext(state);
      return;
    }
  }

  if (!next) {
    await state.nowPlayingMessage?.edit({ components: [] }).catch(() => {});
    state.nowPlayingMessage = null;
    await state.textChannel.send('✅ Antrean selesai. Tambah lagu lagi pakai `/musik putar`.').catch(() => {});
    scheduleIdleLeave(state);
    return;
  }

  clearTimeout(state.idleTimer);
  // A skip or stop during the lookup below starts a newer playNext: this one then gives up
  const playId = (state.playId = (state.playId ?? 0) + 1);
  if (next.lookup) {
    try {
      await lookUpTrack(next);
    } catch (error) {
      if (state.destroyed || state.playId !== playId) return;
      console.error('[music] lookup failed:', error.message);
      await state.textChannel.send({ content: `⚠️ **${truncate(next.title, 80)}** tidak ketemu di YouTube, lanjut ke lagu berikutnya.`, allowedMentions: { parse: [] } }).catch(() => {});
      state.current = null;
      playNext(state);
      return;
    }
    if (state.destroyed || state.playId !== playId) return;
  }
  try {
    const resource = createAudioResource(createStream(state, next), {
      inputType: StreamType.Raw,
      inlineVolume: true,
    });
    resource.volume.setVolume(state.volume / 100);
    state.resource = resource;
    state.player.play(resource);
    // Don't re-announce (or re-count) the same song every time it loops
    if (next !== previous) {
      rememberPlayed(state, next);
      // Autoplay picks aren't anyone's request: they don't count toward a member's activity
      if (!next.autoplay) require('./activity').recordSongPlay(state.guildId, next.requestedBy, next.title);
      await announceNowPlaying(state);
    }
    // Look the next Spotify song up while this one plays, so the switch is instant
    if (state.queue[0]?.lookup) lookUpTrack(state.queue[0]);
    prepareAutoplay(state, next);
  } catch (error) {
    console.error('[music] play failed:', error.message);
    await state.textChannel.send({ content: `⚠️ Gagal memutar **${truncate(next.title, 80)}**, lanjut ke lagu berikutnya.`, allowedMentions: { parse: [] } }).catch(() => {});
    state.current = null;
    playNext(state);
  }
}

function skipCurrent(state) {
  if (state.loop === 'lagu') state.current = null; // skipping a looped song moves on
  // Nothing is playing yet while a Spotify song is being looked up: move on directly
  if (state.current && state.player.state.status === AudioPlayerStatus.Idle) playNext(state);
  else state.player.stop(true);
}

function destroyState(guildId) {
  const state = states.get(guildId);
  if (!state) return;
  state.destroyed = true;
  states.delete(guildId);
  state.karaoke?.stop();
  clearTimeout(state.idleTimer);
  clearTimeout(state.emptyTimer);
  killProcesses(state);
  state.player.stop(true);
  state.nowPlayingMessage?.edit({ components: [] }).catch(() => {});
  try {
    state.connection.destroy();
  } catch {
    // already destroyed
  }
}

// While a server's player is being set up, others wait for the same one (no second player)
const pendingStates = new Map(); // guildId -> Promise<state>

async function getOrCreateState(interaction, voiceChannel) {
  const existing = states.get(interaction.guildId);
  if (existing) return existing;
  if (pendingStates.has(interaction.guildId)) return pendingStates.get(interaction.guildId);
  const pending = createState(interaction, voiceChannel);
  pendingStates.set(interaction.guildId, pending);
  try {
    return await pending;
  } finally {
    pendingStates.delete(interaction.guildId);
  }
}

async function createState(interaction, voiceChannel) {
  const connection = joinVoiceChannel({
    channelId: voiceChannel.id,
    guildId: interaction.guildId,
    adapterCreator: interaction.guild.voiceAdapterCreator,
    selfDeaf: true,
  });

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20 * 1000);
  } catch (error) {
    connection.destroy();
    throw new Error('Gagal masuk ke voice. Cek apakah aku punya izin Connect & Speak di channel itu.');
  }

  const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Pause } });
  connection.subscribe(player);

  const state = {
    guildId: interaction.guildId,
    connection,
    player,
    queue: [],
    current: null,
    resource: null,
    volume: MUSIC_DEFAULT_VOLUME,
    loop: 'off',
    textChannel: interaction.channel,
    processes: [],
    nowPlayingMessage: null,
    idleTimer: null,
    emptyTimer: null,
  };
  states.set(interaction.guildId, state);

  player.on(AudioPlayerStatus.Idle, (oldState) => {
    if (oldState.status !== AudioPlayerStatus.Idle) playNext(state);
  });
  player.on('error', (error) => {
    console.error('[music] player error:', error.message);
    state.textChannel.send({ content: `⚠️ Ada masalah saat memutar **${truncate(state.current?.title ?? 'lagu', 80)}**, lanjut ke berikutnya.`, allowedMentions: { parse: [] } }).catch(() => {});
  });

  // Kicked or moved out: try to recover, otherwise clean up
  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5000),
      ]);
    } catch {
      destroyState(state.guildId);
    }
  });

  return state;
}

// ── Command handling ──────────────────────────────────────

function memberVoiceChannel(interaction) {
  return interaction.member?.voice?.channel ?? null;
}

// Controls only work for people listening in the same voice channel
async function requireSameChannel(interaction, state) {
  if (!state) {
    await interaction.reply({ content: 'Lagi tidak ada musik yang diputar.', flags: MessageFlags.Ephemeral });
    return false;
  }
  if (memberVoiceChannel(interaction)?.id !== state.connection.joinConfig.channelId) {
    await interaction.reply({
      content: `Masuk ke <#${state.connection.joinConfig.channelId}> dulu untuk mengatur musik.`,
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  return true;
}

const MAX_LOOKUPS_PER_GUILD = 2;
const activeLookups = new Map(); // guildId -> Set of userIds whose song lookup is running

async function handlePlay(interaction, query, source = 'otomatis') {
  const voiceChannel = memberVoiceChannel(interaction);
  if (!voiceChannel) {
    await interaction.reply({ content: 'Masuk ke voice channel dulu ya 🎧', flags: MessageFlags.Ephemeral });
    return;
  }

  const existing = states.get(interaction.guildId);
  // Voice is in use by something else (Tebak Lagu)
  if (!existing && getVoiceConnection(interaction.guildId)) {
    await interaction.reply({ content: 'Lagi ada **Tebak Lagu** di voice. Tunggu selesai dulu ya 🎤', flags: MessageFlags.Ephemeral });
    return;
  }
  if (existing && existing.connection.joinConfig.channelId !== voiceChannel.id) {
    await interaction.reply({
      content: `Aku lagi muter musik di <#${existing.connection.joinConfig.channelId}>. Gabung ke sana ya.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const me = interaction.guild.members.me;
  const perms = voiceChannel.permissionsFor(me);
  if (!perms?.has([PermissionFlagsBits.Connect, PermissionFlagsBits.Speak])) {
    await interaction.reply({
      content: `Aku belum punya izin **Connect** dan **Speak** di ${voiceChannel}. Minta admin menambahkannya ke role bot ya.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  // Each lookup starts a yt-dlp process: at most 2 at a time per server, and 1 per member
  const lookups = activeLookups.get(interaction.guildId) ?? new Set();
  if (lookups.has(interaction.user.id) || lookups.size >= MAX_LOOKUPS_PER_GUILD) {
    await interaction.reply({ content: 'Tunggu lagu sebelumnya selesai dicari dulu ya ⏳', flags: MessageFlags.Ephemeral });
    return;
  }
  lookups.add(interaction.user.id);
  activeLookups.set(interaction.guildId, lookups);

  let tracks;
  try {
    await interaction.deferReply();
    tracks = await resolveTracks(query, source, interaction.user);
  } catch (error) {
    console.error('[music] resolve failed:', error.message);
    await interaction.editReply(
      error.forUser ? error.message : 'Lagunya tidak ketemu atau tidak bisa diputar 😕 Coba judul lain atau link langsung.',
    );
    return;
  } finally {
    lookups.delete(interaction.user.id);
    if (!lookups.size) activeLookups.delete(interaction.guildId);
  }
  if (!tracks.length) {
    await interaction.editReply('Lagunya tidak ketemu 😕 Coba kata kunci lain.');
    return;
  }

  let state;
  try {
    state = await getOrCreateState(interaction, voiceChannel);
  } catch (error) {
    await interaction.editReply(error.message);
    return;
  }

  // A member's own songs replace whatever autoplay lined up
  state.queue = state.queue.filter((t) => !t.autoplay);
  const room = MUSIC_MAX_QUEUE - state.queue.length;
  const added = tracks.slice(0, Math.max(room, 0));
  if (!added.length) {
    await interaction.editReply(`Antrean penuh (maksimal ${MUSIC_MAX_QUEUE} lagu).`);
    return;
  }
  state.queue.push(...added);
  state.textChannel = interaction.channel;

  const first = added[0];
  const collection = tracks.collection;
  const from = collection?.name
    ? ` dari ${SPOTIFY_KIND_LABELS[collection.kind]} Spotify **${escapeMarkdown(truncate(collection.name, 80))}**`
    : '';
  // Say so when the playlist had more songs than fit
  let cut = collection && collection.total > added.length ? ` (${collection.total - added.length} lagu sisanya tidak muat)` : '';
  if (!cut && collection?.total >= 100) cut = ' (Spotify cuma memberi 100 lagu pertama)';
  await interaction.editReply({
    content: added.length > 1
      ? `📥 Menambahkan **${added.length} lagu**${from} ke antrean.${cut}`
      : `📥 Ditambahkan: **${truncate(first.title, 150)}** (${formatDuration(first.duration)}, ${first.source})`,
    allowedMentions: { parse: [] },
  });

  if (!state.current) playNext(state);
}

function queueEmbed(state) {
  const lines = state.queue
    .slice(0, QUEUE_PAGE_SIZE)
    .map((t, i) => `\`${i + 1}.\` ${t.autoplay ? '📻 ' : ''}${truncate(t.title, 70)} · ${formatDuration(t.duration)}`);
  const rest = state.queue.length - QUEUE_PAGE_SIZE;
  if (rest > 0) lines.push(`…dan ${rest} lagu lainnya`);

  return new EmbedBuilder()
    .setColor(MUSIC_COLOR)
    .setTitle('📜 Antrean musik')
    .setDescription(
      `**Sedang diputar:** ${state.current ? truncate(state.current.title, 100) : '-'}\n\n${lines.join('\n') || 'Antrean kosong.'}`,
    );
}

async function handleMusik(interaction) {
  const sub = interaction.options.getSubcommand();
  const state = states.get(interaction.guildId);

  if (sub === 'putar') {
    return handlePlay(interaction, interaction.options.getString('lagu').trim(), interaction.options.getString('sumber') ?? 'otomatis');
  }
  if (sub === 'radio') {
    const station = RADIO_STATIONS[interaction.options.getString('stasiun')];
    return handlePlay(interaction, station.query, 'youtube');
  }
  if (sub === 'lirik') return handleLyrics(interaction, state, interaction.options.getString('judul')?.trim() || null);
  if (sub === 'autoplay') return handleAutoplay(interaction, state, interaction.options.getBoolean('nyala'));
  if (sub === 'antrean') {
    if (!state) {
      await interaction.reply({ content: 'Antrean kosong.', flags: MessageFlags.Ephemeral });
      return undefined;
    }
    await interaction.reply({ embeds: [queueEmbed(state)], allowedMentions: { parse: [] } });
    return undefined;
  }
  if (sub === 'sekarang') {
    if (!state?.current) {
      await interaction.reply({ content: 'Lagi tidak ada musik yang diputar.', flags: MessageFlags.Ephemeral });
      return undefined;
    }
    await interaction.reply({ embeds: [nowPlayingEmbed(state)], allowedMentions: { parse: [] } });
    return undefined;
  }

  // Everything below controls playback: must be in the same voice channel
  if (!(await requireSameChannel(interaction, state))) return undefined;
  const who = getDisplayName(interaction.member, interaction.user);

  switch (sub) {
    case 'skip':
      await interaction.reply({ content: `⏭️ ${who} skip **${truncate(state.current?.title ?? 'lagu', 100)}**.`, allowedMentions: { parse: [] } });
      skipCurrent(state);
      break;
    case 'stop':
      await interaction.reply({ content: `⏹️ ${who} menghentikan musik. Sampai jumpa! 👋`, allowedMentions: { parse: [] } });
      destroyState(interaction.guildId);
      break;
    case 'jeda':
      state.player.pause();
      await interaction.reply('⏸️ Musik dijeda. Lanjutkan pakai `/musik lanjut`.');
      break;
    case 'lanjut':
      state.player.unpause();
      await interaction.reply('▶️ Musik dilanjutkan.');
      break;
    case 'volume': {
      state.volume = interaction.options.getInteger('persen');
      state.resource?.volume?.setVolume(state.volume / 100);
      await interaction.reply(`🔊 Volume diatur ke **${state.volume}%**.`);
      break;
    }
    case 'ulang': {
      state.loop = interaction.options.getString('mode');
      const label = { off: 'dimatikan', lagu: 'lagu ini diulang terus', antrean: 'seluruh antrean diulang' }[state.loop];
      await interaction.reply(`🔁 Mode ulang: **${label}**.`);
      break;
    }
    case 'acak':
      for (let i = state.queue.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
      }
      await interaction.reply(`🔀 ${state.queue.length} lagu di antrean diacak.`);
      break;
    case 'hapus': {
      const index = interaction.options.getInteger('nomor') - 1;
      const [removed] = state.queue.splice(index, 1);
      await interaction.reply(removed
        ? { content: `🗑️ Dihapus dari antrean: **${truncate(removed.title, 100)}**`, allowedMentions: { parse: [] } }
        : { content: 'Nomor itu tidak ada di antrean.', flags: MessageFlags.Ephemeral });
      break;
    }
    default:
      break;
  }
  return undefined;
}

// /musik lirik: lyrics of the song playing now, or of any song by title
async function handleLyrics(interaction, state, query) {
  const track = state?.current;
  if (!query && !track) {
    await interaction.reply({ content: 'Lagi tidak ada musik yang diputar. Isi `judul` untuk cari lirik lagu apa saja, misalnya `/musik lirik judul: hindia evaluasi`.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (!query && (track.isLive || track.direct)) {
    await interaction.reply({ content: 'Radio dan live stream tidak punya lirik. Isi `judul` untuk cari lirik lagu tertentu.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferReply();
  let result;
  try {
    if (query) {
      result = await lyrics.findByQuery(query);
    } else {
      if (track.lyrics === undefined) track.lyrics = await lyrics.findForTrack(track);
      result = track.lyrics;
    }
  } catch (error) {
    console.error('[music] lyrics failed:', error.message);
    await interaction.editReply('Gagal mengambil lirik, coba lagi sebentar lagi ya 🙏');
    return;
  }
  if (!result) {
    await interaction.editReply({
      content: query
        ? `Lirik untuk **${escapeMarkdown(truncate(query, 100))}** tidak ketemu 😕`
        : `Lirik **${escapeMarkdown(truncate(track.title, 100))}** tidak ketemu 😕 Coba cari manual: \`/musik lirik judul: artis judul lagu\`.`,
      allowedMentions: { parse: [] },
    });
    return;
  }
  // Karaoke follows the song playing now, so it is only offered for that song
  const karaoke = !query && result.syncedLyrics && state.current === track;
  await interaction.editReply({
    embeds: [lyrics.lyricsEmbed(result)],
    components: karaoke
      ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('music:karaoke').setLabel('Mode karaoke').setEmoji('🎤').setStyle(ButtonStyle.Primary))]
      : [],
    allowedMentions: { parse: [] },
  });
}

function karaokeRow() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('music:kmin').setLabel('Lirik telat').setEmoji('⏪').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('music:kplus').setLabel('Lirik kecepetan').setEmoji('⏩').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('music:kstop').setLabel('Tutup').setEmoji('⏹️').setStyle(ButtonStyle.Secondary),
  );
}

// Live lyrics that follow the song: one per server, a new one replaces the old
async function handleKaraokeButton(interaction, state, action) {
  if (action === 'karaoke') {
    const track = state.current;
    const result = track?.lyrics;
    if (!result?.syncedLyrics) {
      await interaction.reply({ content: 'Lagunya sudah ganti. Pakai `/musik lirik` lagi ya.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferUpdate();
    state.karaoke?.stop();
    const message = await interaction.channel.send({
      embeds: [lyrics.karaokeEmbed(result, lyrics.parseSynced(result.syncedLyrics), -1, 0)],
      components: [karaokeRow()],
    }).catch(() => null);
    if (!message) return;
    state.karaokeMessageId = message.id;
    state.karaoke = lyrics.runKaraoke({
      message,
      result,
      getPosition: () => state.resource?.playbackDuration ?? 0,
      isPlaying: () => !state.destroyed && state.current === track,
      components: [karaokeRow()],
    });
    return;
  }
  // The shift and close buttons only work on the karaoke that is still running
  if (!state.karaoke || interaction.message.id !== state.karaokeMessageId) {
    await interaction.reply({ content: 'Karaoke ini sudah selesai.', flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.deferUpdate();
  // "Lyrics late" means the song is further along than the lyrics think: move them forward
  if (action === 'kmin') state.karaoke.shift(1000);
  else if (action === 'kplus') state.karaoke.shift(-1000);
  else {
    state.karaoke.stop();
    state.karaoke = null;
  }
}

// /musik autoplay nyala:true|false (saved per server)
async function handleAutoplay(interaction, state, on) {
  if (state && !(await requireSameChannel(interaction, state))) return;
  await setSetting(interaction.guildId, 'musicAutoplay', on);
  if (state) {
    if (on && state.current) prepareAutoplay(state, state.current);
    if (!on) state.queue = state.queue.filter((t) => !t.autoplay);
  }
  await interaction.reply(on
    ? '📻 Autoplay **nyala**: kalau antrean habis, aku lanjut putar lagu yang mirip dengan lagu terakhir.'
    : '📻 Autoplay **mati**: musik berhenti kalau antrean habis.');
}

// Buttons on the "now playing" message
async function handleMusicButton(interaction) {
  const action = interaction.customId.split(':')[1];
  const state = states.get(interaction.guildId);

  if (action === 'queue') {
    await interaction.reply(state
      ? { embeds: [queueEmbed(state)], flags: MessageFlags.Ephemeral }
      : { content: 'Antrean kosong.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (action === 'lyrics') {
    await handleLyrics(interaction, state, null);
    return;
  }
  if (!(await requireSameChannel(interaction, state))) return;
  if (['karaoke', 'kmin', 'kplus', 'kstop'].includes(action)) {
    await handleKaraokeButton(interaction, state, action);
    return;
  }

  if (action === 'pause') {
    if (state.player.state.status === AudioPlayerStatus.Paused) state.player.unpause();
    else state.player.pause();
    await interaction.update({ components: [controlsRow(state)] });
  } else if (action === 'skip') {
    await interaction.deferUpdate();
    skipCurrent(state);
  } else if (action === 'stop') {
    await interaction.update({ components: [] });
    await state.textChannel.send({ content: `⏹️ ${getDisplayName(interaction.member, interaction.user)} menghentikan musik. 👋`, allowedMentions: { parse: [] } }).catch(() => {});
    destroyState(interaction.guildId);
  }
}

// Leave when everyone else has left the voice channel
function handleVoiceStateUpdate(oldState, newState) {
  const state = states.get(oldState.guild.id);
  if (!state) return;

  // The bot itself was disconnected
  if (newState.id === newState.client.user.id && !newState.channelId) {
    destroyState(state.guildId);
    return;
  }

  const channel = oldState.guild.channels.cache.get(state.connection.joinConfig.channelId);
  const listeners = channel?.members.filter((m) => !m.user.bot).size ?? 0;

  if (listeners === 0 && !state.emptyTimer) {
    state.emptyTimer = setTimeout(() => {
      state.emptyTimer = null;
      const stillEmpty = (channel?.members.filter((m) => !m.user.bot).size ?? 0) === 0;
      if (stillEmpty) {
        state.textChannel.send('👋 Tidak ada yang dengerin, aku keluar dari voice dulu ya.').catch(() => {});
        destroyState(state.guildId);
      }
    }, MUSIC_EMPTY_LEAVE_MS);
  } else if (listeners > 0 && state.emptyTimer) {
    clearTimeout(state.emptyTimer);
    state.emptyTimer = null;
  }
}

// Title of a song playing anywhere (for the bot's status), or null
// The song playing in one server (or null)
function getNowPlaying(guildId) {
  const state = states.get(guildId);
  return state?.current && state.player.state.status === AudioPlayerStatus.Playing ? state.current.title : null;
}

function hasActiveSession(guildId) {
  return states.has(guildId);
}

// ── Chat control ("ChatVM, puterin lagu Hindia", "skip dong") ──────────────
// Runs a /musik subcommand for a chat message: same checks (in voice, same channel, limits) and same
// result, but what the command would reply comes back as text for the AI to tell the member.
const CHAT_ACTIONS = ['putar', 'radio', 'skip', 'stop', 'jeda', 'lanjut', 'antrean', 'sekarang', 'volume', 'ulang', 'acak', 'hapus', 'autoplay'];
const LOOP_MODES = ['off', 'lagu', 'antrean'];

function replyText(payload) {
  if (typeof payload === 'string') return payload;
  const parts = [payload?.content];
  for (const embed of payload?.embeds ?? []) {
    const data = embed.data ?? embed;
    parts.push(data.title, data.description, ...(data.fields ?? []).map((f) => `${f.name}: ${f.value}`));
  }
  return parts.filter(Boolean).join('\n');
}

async function runFromChat(message, action, input = {}) {
  if (!CHAT_ACTIONS.includes(action)) return `Unknown action. Use one of: ${CHAT_ACTIONS.join(', ')}.`;
  const query = String(input.query ?? '').trim().slice(0, 200);
  if (action === 'putar' && !query) return 'Need a song title, artist, or link to play.';
  if (action === 'radio' && !RADIO_STATIONS[input.station]) return `Unknown station. Stations: ${Object.keys(RADIO_STATIONS).join(', ')}.`;
  if (action === 'ulang' && !LOOP_MODES.includes(input.mode)) return `Loop mode must be one of: ${LOOP_MODES.join(', ')}.`;
  if (action === 'hapus' && !(Number.isInteger(input.number) && input.number >= 1)) return 'Need the queue number to remove.';

  const values = {
    lagu: query,
    sumber: 'otomatis',
    stasiun: input.station,
    persen: Math.min(100, Math.max(1, Math.round(Number(input.volume) || MUSIC_DEFAULT_VOLUME))),
    mode: input.mode,
    nomor: input.number,
    nyala: input.on !== false,
  };
  const replies = [];
  const capture = async (payload) => { replies.push(replyText(payload)); };
  const fake = {
    guildId: message.guildId,
    guild: message.guild,
    member: message.member,
    user: message.author,
    channel: message.channel,
    channelId: message.channelId,
    client: message.client,
    options: {
      getSubcommand: () => action,
      getString: (name) => values[name] ?? null,
      getInteger: (name) => values[name] ?? null,
      getBoolean: (name) => values[name] ?? null,
    },
    reply: capture,
    deferReply: async () => {},
    editReply: capture,
    followUp: capture,
  };
  await handleMusik(fake);
  return replies.filter(Boolean).join('\n') || 'Done.';
}

module.exports = {
  runFromChat,
  CHAT_ACTIONS,
  RADIO_CHOICES,
  getNowPlaying,
  hasActiveSession,
  runYtDlp,
  assertPublicUrl,
  handleMusik,
  handleMusicButton,
  handleVoiceStateUpdate,
  // exported for testing
  resolveTracks,
  formatDuration,
};
