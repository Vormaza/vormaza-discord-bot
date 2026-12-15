// Slash commands: definitions, registration, and routing
const {
  SlashCommandBuilder,
  ContextMenuCommandBuilder,
  ApplicationCommandType,
  InteractionContextType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  ChannelType,
} = require('discord.js');
const games = require('./features/games');
const messageTools = require('./features/messageTools');
const { handleRangkum, DEFAULT_MESSAGE_COUNT } = require('./features/summary');
const { handleAktivitas } = require('./features/activity');
const { handleIngatkan } = require('./features/reminders');
const { handleEvent } = require('./features/events');
const { handleUltah, MONTH_CHOICES } = require('./features/celebrations');
const { handleHarga } = require('./features/prices');
const { handleProfil } = require('./features/profile');
const { handleHallOfFame } = require('./features/activity');
const { handleGiveaway, handleGiveawayButton } = require('./features/giveaways');
const { handleLagiMain } = require('./features/nowPlaying');
const music = require('./features/music');
const { handleSaran, STATUS_CHOICES } = require('./features/suggestions');
const { handleLencana } = require('./features/achievements');
const report = require('./features/report');
const { handleAfk } = require('./features/afk');
const { handleHariLibur } = require('./features/holidays');
const songQuiz = require('./features/songQuiz');
const moderation = require('./features/moderation');
const lockdown = require('./features/lockdown');
const ramadan = require('./features/ramadan');
const invites = require('./features/invites');
const { handleDaily, handleWeekly } = require('./features/streaks');
const { handleWrapped } = require('./features/wrapped');
const { handleLaporan } = require('./features/monthlyReport');
const { handleWishlist } = require('./features/wishlist');
const { handleMabar, handleMabarButton } = require('./features/mabar');
const { handleConfess } = require('./features/confessions');
const { handleIngatan } = require('./features/memberMemory');
const { handleDuel, handleDuelButton } = require('./features/duel');
const { handleBerita } = require('./features/gameNews');
const { handleGuardButton } = require('./features/guard');
const { getSetting } = require('./guildSettings');
const { YOIGAN_GUILD_ID } = require('./config');
const { handlePengaturan, CHANNEL_CHOICES, ROLE_CHOICES } = require('./features/settingsCommand');

const categoryOption = (option) => option
  .setName('kategori')
  .setDescription('Kategori soal (kosongkan untuk acak)')
  .addChoices(...games.CATEGORY_CHOICES);

const COMMAND_DEFINITIONS = [
  new SlashCommandBuilder()
    .setName('help')
    .setDescription('Lihat semua fitur ChatVM'),
  new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Cek bot hidup dan kecepatan responnya'),
  new SlashCommandBuilder()
    .setName('rangkum')
    .setDescription('Rangkum obrolan terakhir di channel ini')
    .addIntegerOption((option) => option
      .setName('jumlah')
      .setDescription(`Berapa pesan terakhir yang dirangkum (default ${DEFAULT_MESSAGE_COUNT})`)
      .setMinValue(10)
      .setMaxValue(100)),
  new SlashCommandBuilder()
    .setName('tebak')
    .setDescription('Main tebak-tebakan: ketik jawaban di chat (di #minigames)')
    .addStringOption(categoryOption),
  new SlashCommandBuilder()
    .setName('tebakemoji')
    .setDescription('Tebak judul/nama dari emoji: ketik jawaban di chat (di #minigames)')
    .addStringOption((option) => option
      .setName('kategori')
      .setDescription('Kategori (kosongkan untuk acak)')
      .addChoices(...games.EMOJI_CATEGORY_CHOICES)),
  new SlashCommandBuilder()
    .setName('tebakgame')
    .setDescription('Tebak game dari screenshot Steam yang makin lama makin jelas (di #minigames)'),
  new SlashCommandBuilder()
    .setName('duel')
    .setDescription('Duel trivia 1 lawan 1 (di #minigames)')
    .addSubcommand((sub) => sub
      .setName('tantang')
      .setDescription('Tantang member duel 5 soal trivia')
      .addUserOption((option) => option.setName('lawan').setDescription('Member yang ditantang').setRequired(true))
      .addStringOption(categoryOption))
    .addSubcommand((sub) => sub.setName('rekor').setDescription('Papan rekor duel server ini')),
  new SlashCommandBuilder()
    .setName('ingatan')
    .setDescription('Lihat atau hapus hal yang ChatVM ingat tentang kamu di server ini')
    .addSubcommand((sub) => sub.setName('lihat').setDescription('Lihat yang aku ingat tentang kamu'))
    .addSubcommand((sub) => sub.setName('hapus').setDescription('Hapus semua yang aku ingat tentang kamu')),
  new SlashCommandBuilder()
    .setName('trivia')
    .setDescription('Main trivia pilihan ganda (di #minigames)')
    .addStringOption(categoryOption),
  new SlashCommandBuilder()
    .setName('skor')
    .setDescription('Lihat papan skor minigame')
    .addStringOption((option) => option
      .setName('periode')
      .setDescription('Bulan ini (default) atau sepanjang masa')
      .addChoices(
        { name: 'Bulan ini', value: 'bulan' },
        { name: 'Sepanjang masa', value: 'semua' },
      )),
  new SlashCommandBuilder()
    .setName('harga')
    .setDescription('Cek harga termurah sebuah game PC (Steam Indonesia + toko lain)')
    .addStringOption((option) => option
      .setName('game')
      .setDescription('Judul game, contoh: Elden Ring')
      .setMaxLength(100)
      .setRequired(true)),
  new SlashCommandBuilder()
    .setName('profil')
    .setDescription('Lihat kartu profil member')
    .addUserOption((option) => option
      .setName('member')
      .setDescription('Member lain (kosongkan untuk dirimu sendiri)')),
  new SlashCommandBuilder()
    .setName('daily')
    .setDescription('Check-in harian: jaga streak dan dapat ramalan hari ini'),
  new SlashCommandBuilder()
    .setName('weekly')
    .setDescription('Check-in mingguan: jaga streak dan lihat aktivitasmu minggu ini'),
  new SlashCommandBuilder()
    .setName('wrapped')
    .setDescription('Wrapped: rekap setahunmu di server ini')
    .addUserOption((option) => option
      .setName('member')
      .setDescription('Member lain (kosongkan untuk dirimu sendiri)'))
    .addIntegerOption((option) => option
      .setName('tahun')
      .setDescription('Tahun (default: tahun ini)')
      .setMinValue(2026)
      .setMaxValue(2100)),
  new SlashCommandBuilder()
    .setName('berita')
    .setDescription('Rangkuman berita game (khusus admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('kirim').setDescription('Kirim rangkuman berita game 7 hari terakhir ke #discussion sekarang')),
  new SlashCommandBuilder()
    .setName('laporan')
    .setDescription('Laporan server bulan ini (khusus admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),
  new SlashCommandBuilder()
    .setName('wishlist')
    .setDescription('Pantau harga game Steam, dapat DM saat diskon')
    .addSubcommand((sub) => sub
      .setName('tambah')
      .setDescription('Tambah game ke wishlist')
      .addStringOption((option) => option
        .setName('game')
        .setDescription('Judul game, contoh: Elden Ring')
        .setMaxLength(100)
        .setRequired(true))
      .addIntegerOption((option) => option
        .setName('target')
        .setDescription('Kabari kalau harganya turun ke angka ini (Rupiah). Kosongkan = kabari tiap diskon')
        .setMinValue(1000)
        .setMaxValue(50000000)))
    .addSubcommand((sub) => sub
      .setName('daftar')
      .setDescription('Lihat wishlist dan harga sekarang'))
    .addSubcommand((sub) => sub
      .setName('hapus')
      .setDescription('Hapus game dari wishlist')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor game (lihat di /wishlist daftar)')
        .setMinValue(1)
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('mabar')
    .setDescription('Cari teman main bareng')
    .addStringOption((option) => option
      .setName('game')
      .setDescription('Game yang mau dimainkan')
      .setMaxLength(80)
      .setRequired(true))
    .addIntegerOption((option) => option
      .setName('jumlah')
      .setDescription('Total pemain termasuk kamu (2-20)')
      .setMinValue(2)
      .setMaxValue(20)
      .setRequired(true))
    .addStringOption((option) => option
      .setName('waktu')
      .setDescription('Kapan mulai, contoh: 20:00, 2j, nanti malam jam 8, sekarang')
      .setMaxLength(20))
    .addStringOption((option) => option
      .setName('catatan')
      .setDescription('Catatan, contoh: rank gold ke atas, pakai mic')
      .setMaxLength(300)),
  new SlashCommandBuilder()
    .setName('sambungkata')
    .setDescription('Main sambung kata di #minigames'),
  new SlashCommandBuilder()
    .setName('confess')
    .setDescription('Confession anonim')
    .addSubcommand((sub) => sub
      .setName('kirim')
      .setDescription('Kirim confession tanpa nama ke channel confessions')
      .addStringOption((option) => option
        .setName('isi')
        .setDescription('Isi confession (tanpa link dan mention)')
        .setMaxLength(1500)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('cek')
      .setDescription('Admin: lihat pengirim confession yang melanggar aturan')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor confession')
        .setMinValue(1)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('alasan')
        .setDescription('Kenapa perlu dicek (dicatat di channel mod)')
        .setMaxLength(200)
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('pengaturan')
    .setDescription('Atur channel dan role ChatVM untuk server ini (khusus admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub
      .setName('lihat')
      .setDescription('Lihat pengaturan server ini'))
    .addSubcommand((sub) => sub
      .setName('channel')
      .setDescription('Atur channel untuk fitur tertentu (kosongkan channel untuk menghapus)')
      .addStringOption((option) => option
        .setName('jenis')
        .setDescription('Untuk fitur apa')
        .addChoices(...CHANNEL_CHOICES)
        .setRequired(true))
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel-nya (kosongkan untuk menghapus)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)))
    .addSubcommand((sub) => sub
      .setName('role')
      .setDescription('Atur role untuk fitur tertentu (kosongkan role untuk menghapus)')
      .addStringOption((option) => option
        .setName('jenis')
        .setDescription('Untuk fitur apa')
        .addChoices(...ROLE_CHOICES)
        .setRequired(true))
      .addRoleOption((option) => option
        .setName('role')
        .setDescription('Role-nya (kosongkan untuk menghapus)')))
    .addSubcommand((sub) => sub
      .setName('fitur')
      .setDescription('Nyalakan atau matikan fitur tertentu di server ini')
      .addStringOption((option) => option
        .setName('jenis')
        .setDescription('Fitur apa')
        .addChoices(
          { name: 'Log voice (masuk/keluar/pindah voice di chat voice channel)', value: 'voiceLog' },
          { name: 'Log pesan (pesan dihapus/diedit dicatat untuk mod)', value: 'messageLog' },
          { name: 'Pengingat Ramadan (sahur, imsak, buka puasa)', value: 'ramadan' },
          { name: 'Terima kasih booster (ucapan saat ada yang boost server)', value: 'boostThanks' },
        )
        .setRequired(true))
      .addBooleanOption((option) => option
        .setName('nyala')
        .setDescription('Nyalakan (true) atau matikan (false)')
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('halloffame')
    .setDescription('Daftar pemenang Member of the Week'),
  new SlashCommandBuilder()
    .setName('lagimain')
    .setDescription('Lihat siapa yang lagi main game apa sekarang')
    .addStringOption((option) => option
      .setName('game')
      .setDescription('Nama game, contoh: Valorant (kosongkan untuk lihat semua game)')
      .setMaxLength(100)),
  new SlashCommandBuilder()
    .setName('tebaklagu')
    .setDescription('Tebak judul lagu dari potongan 15 detik di voice (di #minigames)')
    .addSubcommand((sub) => sub
      .setName('mulai')
      .setDescription('Mulai Tebak Lagu (kamu harus di voice)')
      .addStringOption((option) => option
        .setName('genre')
        .setDescription('Jenis lagu (default: campur)')
        .addChoices(...songQuiz.GENRE_CHOICES))
      .addIntegerOption((option) => option
        .setName('ronde')
        .setDescription('Jumlah ronde (default 5)')
        .setMinValue(3)
        .setMaxValue(10)))
    .addSubcommand((sub) => sub
      .setName('stop')
      .setDescription('Hentikan Tebak Lagu')),
  new SlashCommandBuilder()
    .setName('afk')
    .setDescription('Tandai kamu sedang AFK; yang mention kamu akan diberi tahu')
    .addStringOption((option) => option
      .setName('alasan')
      .setDescription('Contoh: lagi kerja, tidur, makan')
      .setMaxLength(200)),
  new SlashCommandBuilder()
    .setName('harilibur')
    .setDescription('Lihat hari libur & hari besar terdekat'),
  new SlashCommandBuilder()
    .setName('saran')
    .setDescription('Kotak saran untuk server ini')
    .addSubcommand((sub) => sub
      .setName('kirim')
      .setDescription('Kirim saran, nanti diposting di channel saran untuk di-vote')
      .addStringOption((option) => option
        .setName('isi')
        .setDescription('Saranmu')
        .setMaxLength(1000)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('tanggapi')
      .setDescription('Tanggapi saran (khusus admin)')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor saran')
        .setMinValue(1)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('status')
        .setDescription('Status baru')
        .addChoices(...STATUS_CHOICES)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('catatan')
        .setDescription('Catatan untuk member (opsional)')
        .setMaxLength(500))),
  new SlashCommandBuilder()
    .setName('lencana')
    .setDescription('Lihat lencana (achievement) dan progresnya')
    .addUserOption((option) => option
      .setName('member')
      .setDescription('Member lain (kosongkan untuk dirimu sendiri)')),
  new SlashCommandBuilder()
    .setName('musik')
    .setDescription('Putar musik di voice channel')
    .addSubcommand((sub) => sub
      .setName('putar')
      .setDescription('Putar lagu: judul, link YouTube/SoundCloud, lagu/playlist/album Spotify, playlist YouTube, radio')
      .addStringOption((option) => option
        .setName('lagu')
        .setDescription('Judul lagu atau link')
        .setMaxLength(300)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('sumber')
        .setDescription('Cari di mana? (default: YouTube, lalu SoundCloud kalau gagal)')
        .addChoices(
          { name: 'Otomatis', value: 'otomatis' },
          { name: 'YouTube', value: 'youtube' },
          { name: 'SoundCloud', value: 'soundcloud' },
        )))
    .addSubcommand((sub) => sub
      .setName('radio')
      .setDescription('Putar radio 24/7')
      .addStringOption((option) => option
        .setName('stasiun')
        .setDescription('Pilih stasiun')
        .addChoices(...music.RADIO_CHOICES)
        .setRequired(true)))
    .addSubcommand((sub) => sub.setName('skip').setDescription('Lewati lagu sekarang'))
    .addSubcommand((sub) => sub.setName('stop').setDescription('Hentikan musik dan keluar dari voice'))
    .addSubcommand((sub) => sub.setName('jeda').setDescription('Jeda musik'))
    .addSubcommand((sub) => sub.setName('lanjut').setDescription('Lanjutkan musik yang dijeda'))
    .addSubcommand((sub) => sub.setName('antrean').setDescription('Lihat antrean lagu'))
    .addSubcommand((sub) => sub.setName('sekarang').setDescription('Lihat lagu yang sedang diputar'))
    .addSubcommand((sub) => sub
      .setName('volume')
      .setDescription('Atur volume')
      .addIntegerOption((option) => option
        .setName('persen')
        .setDescription('1-100')
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('ulang')
      .setDescription('Mode ulang')
      .addStringOption((option) => option
        .setName('mode')
        .setDescription('Pilih mode')
        .addChoices(
          { name: 'Mati', value: 'off' },
          { name: 'Ulang lagu ini', value: 'lagu' },
          { name: 'Ulang seluruh antrean', value: 'antrean' },
        )
        .setRequired(true)))
    .addSubcommand((sub) => sub.setName('acak').setDescription('Acak urutan antrean'))
    .addSubcommand((sub) => sub
      .setName('hapus')
      .setDescription('Hapus lagu dari antrean')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor lagu (lihat di /musik antrean)')
        .setMinValue(1)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('lirik')
      .setDescription('Lirik lagu yang sedang diputar (ada mode karaoke), atau cari lirik lagu apa saja')
      .addStringOption((option) => option
        .setName('judul')
        .setDescription('Kosongkan untuk lagu yang sedang diputar, atau tulis artis + judul')
        .setMaxLength(200)))
    .addSubcommand((sub) => sub
      .setName('autoplay')
      .setDescription('Lanjut putar lagu yang mirip kalau antrean habis')
      .addBooleanOption((option) => option
        .setName('nyala')
        .setDescription('Nyalakan atau matikan')
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Peringatan untuk member (khusus mod)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand((sub) => sub
      .setName('beri')
      .setDescription('Beri peringatan: member dapat DM, 3 peringatan aktif = timeout otomatis')
      .addUserOption((option) => option.setName('member').setDescription('Member yang diberi peringatan').setRequired(true))
      .addStringOption((option) => option.setName('alasan').setDescription('Alasannya (dikirim ke member)').setMaxLength(300).setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('lihat')
      .setDescription('Lihat riwayat peringatan member')
      .addUserOption((option) => option.setName('member').setDescription('Member yang dicek').setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('hapus')
      .setDescription('Hapus satu peringatan')
      .addUserOption((option) => option.setName('member').setDescription('Member yang peringatannya dihapus').setRequired(true))
      .addIntegerOption((option) => option.setName('nomor').setDescription('Nomor peringatan (lihat di /warn lihat)').setMinValue(1).setRequired(true))),
  new SlashCommandBuilder()
    .setName('bersihkan')
    .setDescription('Hapus pesan satu member dalam rentang waktu tertentu (khusus mod)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addUserOption((option) => option.setName('member').setDescription('Pesan siapa yang dihapus').setRequired(true))
    .addIntegerOption((option) => option
      .setName('waktu')
      .setDescription('Sejak kapan')
      .addChoices(...moderation.PURGE_WINDOWS)
      .setRequired(true))
    .addStringOption((option) => option
      .setName('lingkup')
      .setDescription('Di mana (default: channel ini saja)')
      .addChoices(
        { name: 'Channel ini saja', value: 'channel' },
        { name: 'Semua channel', value: 'semua' },
      )),
  new SlashCommandBuilder()
    .setName('kunci')
    .setDescription('Kunci channel darurat: member tidak bisa kirim pesan, mod tetap bisa (khusus mod)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption((option) => option
      .setName('lingkup')
      .setDescription('Di mana (default: channel ini saja)')
      .addChoices(
        { name: 'Channel ini saja', value: 'channel' },
        { name: 'Semua channel', value: 'semua' },
      ))
    .addIntegerOption((option) => option
      .setName('durasi')
      .setDescription('Buka otomatis setelah (kosongkan: sampai /buka)')
      .addChoices(...lockdown.LOCK_DURATIONS))
    .addStringOption((option) => option.setName('alasan').setDescription('Alasannya, ditampilkan ke member').setMaxLength(200)),
  new SlashCommandBuilder()
    .setName('buka')
    .setDescription('Buka lagi channel yang dikunci, izinnya kembali seperti semula (khusus mod)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption((option) => option
      .setName('lingkup')
      .setDescription('Di mana (default: channel ini saja)')
      .addChoices(
        { name: 'Channel ini saja', value: 'channel' },
        { name: 'Semua channel yang terkunci', value: 'semua' },
      )),
  new SlashCommandBuilder()
    .setName('undangan')
    .setDescription('Siapa mengajak siapa ke server ini')
    .addSubcommand((sub) => sub.setName('top').setDescription('Member yang paling banyak mengajak teman (yang masih bertahan)'))
    .addSubcommand((sub) => sub
      .setName('cek')
      .setDescription('Lihat siapa yang mengajak seseorang, dan berapa orang yang dia ajak')
      .addUserOption((option) => option.setName('member').setDescription('Kosongkan untuk dirimu sendiri'))),
  new SlashCommandBuilder()
    .setName('jadwalsholat')
    .setDescription('Jadwal sholat hari ini, termasuk imsak dan buka puasa')
    .addStringOption((option) => option
      .setName('kota')
      .setDescription('Kota/kabupaten, contoh: Surabaya, Kab. Bogor, Tokyo (default: Jakarta)')
      .setMaxLength(60)),
  new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Adakan giveaway (khusus admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
    .addSubcommand((sub) => sub
      .setName('mulai')
      .setDescription('Mulai giveaway baru, role Events di-ping')
      .addStringOption((option) => option
        .setName('hadiah')
        .setDescription('Hadiahnya apa?')
        .setMaxLength(200)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('durasi')
        .setDescription('Berapa lama? Contoh: 30m, 2j, 3d, 1d12j')
        .setRequired(true))
      .addIntegerOption((option) => option
        .setName('pemenang')
        .setDescription('Jumlah pemenang (default 1)')
        .setMinValue(1)
        .setMaxValue(20))
      .addStringOption((option) => option
        .setName('deskripsi')
        .setDescription('Syarat atau info tambahan')
        .setMaxLength(1000))
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel giveaway (default: channel ini)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((sub) => sub
      .setName('akhiri')
      .setDescription('Akhiri giveaway sekarang dan undi pemenangnya')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor giveaway (lihat di /giveaway daftar)')
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('undiulang')
      .setDescription('Undi pemenang tambahan/pengganti')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor giveaway')
        .setRequired(true))
      .addIntegerOption((option) => option
        .setName('jumlah')
        .setDescription('Berapa pemenang baru (default 1)')
        .setMinValue(1)
        .setMaxValue(20)))
    .addSubcommand((sub) => sub
      .setName('daftar')
      .setDescription('Lihat giveaway yang berjalan dan yang baru selesai')),
  new SlashCommandBuilder()
    .setName('aktivitas')
    .setDescription('Lihat skor Member of the Week minggu ini dan klasemen sementara')
    .addUserOption((option) => option
      .setName('member')
      .setDescription('Lihat aktivitas member lain (kosongkan untuk dirimu sendiri)')),
  new SlashCommandBuilder()
    .setName('ingatkan')
    .setDescription('Pengingat pribadi')
    .addSubcommand((sub) => sub
      .setName('buat')
      .setDescription('Buat pengingat baru')
      .addStringOption((option) => option
        .setName('waktu')
        .setDescription('Kapan? Contoh: 30m, 2j, 20:00, besok jam 7 malam, sabtu depan')
        .setRequired(true))
      .addStringOption((option) => option
        .setName('pesan')
        .setDescription('Ingatkan tentang apa?')
        .setMaxLength(200)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('daftar')
      .setDescription('Lihat pengingat kamu yang aktif'))
    .addSubcommand((sub) => sub
      .setName('batal')
      .setDescription('Batalkan pengingat')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor pengingat (lihat di /ingatkan daftar)')
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('event')
    .setDescription('Jadwalkan acara komunitas (khusus admin)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageEvents)
    .addSubcommand((sub) => sub
      .setName('buat')
      .setDescription('Buat acara baru, role Events diingatkan 1 jam & 10 menit sebelumnya')
      .addStringOption((option) => option
        .setName('judul')
        .setDescription('Nama acara')
        .setMaxLength(100)
        .setRequired(true))
      .addStringOption((option) => option
        .setName('tanggal')
        .setDescription('Contoh: 05/12, 05/12/2026, besok, sabtu depan')
        .setRequired(true))
      .addStringOption((option) => option
        .setName('jam')
        .setDescription('Jam mulai (WIB), contoh: 20:00 atau jam 8 malam')
        .setRequired(true))
      .addStringOption((option) => option
        .setName('deskripsi')
        .setDescription('Detail acara')
        .setMaxLength(1000))
      .addStringOption((option) => option
        .setName('lokasi')
        .setDescription('Contoh: Voice Mabar, Minecraft SMP (default: Discord server ini)')
        .setMaxLength(100))
      .addChannelOption((option) => option
        .setName('channel')
        .setDescription('Channel pengumuman & pengingat (default: channel ini)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
    .addSubcommand((sub) => sub
      .setName('daftar')
      .setDescription('Lihat acara mendatang'))
    .addSubcommand((sub) => sub
      .setName('batal')
      .setDescription('Batalkan acara')
      .addIntegerOption((option) => option
        .setName('nomor')
        .setDescription('Nomor acara (lihat di /event daftar)')
        .setRequired(true))),
  new SlashCommandBuilder()
    .setName('ultah')
    .setDescription('Ulang tahun member')
    .addSubcommand((sub) => sub
      .setName('set')
      .setDescription('Isi tanggal ulang tahunmu (tanpa tahun)')
      .addIntegerOption((option) => option
        .setName('tanggal')
        .setDescription('Tanggal (1-31)')
        .setMinValue(1)
        .setMaxValue(31)
        .setRequired(true))
      .addIntegerOption((option) => option
        .setName('bulan')
        .setDescription('Bulan')
        .addChoices(...MONTH_CHOICES)
        .setRequired(true)))
    .addSubcommand((sub) => sub
      .setName('hapus')
      .setDescription('Hapus tanggal ulang tahunmu'))
    .addSubcommand((sub) => sub
      .setName('lihat')
      .setDescription('Lihat tanggal ulang tahun')
      .addUserOption((option) => option
        .setName('member')
        .setDescription('Member lain (kosongkan untuk dirimu sendiri)')))
    .addSubcommand((sub) => sub
      .setName('daftar')
      .setDescription('Lihat ulang tahun terdekat')),
  // Right-click a message → Apps
  new ContextMenuCommandBuilder()
    .setName(messageTools.TRANSLATE_COMMAND)
    .setType(ApplicationCommandType.Message),
  new ContextMenuCommandBuilder()
    .setName(messageTools.EXPLAIN_COMMAND)
    .setType(ApplicationCommandType.Message),
  new ContextMenuCommandBuilder()
    .setName(report.REPORT_COMMAND)
    .setType(ApplicationCommandType.Message),
].map((command) => command.setContexts(InteractionContextType.Guild).toJSON());

async function handleHelp(interaction) {
  const serverName = interaction.guild?.name ?? 'Discord';
  // "<#id>" for a channel this server has set, otherwise a plain description
  const channel = (key, fallback) => {
    const id = interaction.guildId ? getSetting(interaction.guildId, key) : null;
    return id ? `<#${id}>` : fallback;
  };
  const general = channel('generalChannelId', 'channel umum');
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`🤖 ChatVM — ${serverName}`)
    .setDescription(`Bot asisten server ${serverName}. Ini yang bisa aku lakukan:`)
    .addFields(
      {
        name: '💬 Ngobrol',
        value: 'Mention aku atau reply pesanku. Aku ingat obrolan terakhir di channel, bisa lihat gambar, dan paham aturan, role, serta channel server ini. Cerita soal dirimu (game favorit, rank, dll.) dan aku ingat buat obrolan berikutnya. Cek atau hapus pakai `/ingatan`. Post baru di forum tanya-jawab aku bantu jawab kalau belum ada yang jawab.',
      },
      {
        name: '🪪 /profil, 🏅 /lencana & 🏛️ /halloffame',
        value: '`/profil` kartu profilmu. `/lencana` achievement dan progresnya (dapat otomatis dari chat, voice, dan minigame). `/halloffame` pemenang Member of the Week. Ada juga **Member of the Month** tiap tanggal 1.',
      },
      {
        name: '🔥 /daily, /weekly & 🎁 /wrapped',
        value: '`/daily` check-in harian (plus ramalan iseng) dan `/weekly` check-in mingguan. Jangan bolong biar streak-nya jalan dan dapat lencana. `/wrapped` rekap setahunmu di server ini; rekap server keluar tiap 31 Desember.',
      },
      {
        name: '💡 /saran, 🤫 /confess & 🚩 Laporkan ke mod',
        value: `\`/saran kirim\` saranmu diposting di ${channel('feedbackChannelId', 'channel saran')} untuk di-vote. \`/confess kirim\` confession anonim ke ${channel('confessionsChannelId', 'channel confessions')}. Klik kanan pesan → Apps → **Laporkan ke mod** untuk melapor diam-diam.`,
      },
      {
        name: '💸 /harga, ⭐ /wishlist, 🎮 /mabar & /lagimain',
        value: '`/harga` cek harga game PC (Steam Indonesia + toko lain). `/wishlist` dapat DM saat game incaranmu diskon. `/mabar` cari teman main bareng. `/lagimain` siapa yang lagi main apa. '
          + `Game gratis Epic/Steam/GOG otomatis diumumkan di ${general}, begitu juga Steam Sale besar dan Next Fest (3 hari sebelumnya, saat mulai, dan hari terakhir).`,
      },
      {
        name: '🎵 /musik',
        value: '`/musik putar` judul atau link (YouTube, SoundCloud, lagu/playlist/album/artis Spotify, playlist YouTube, radio), `/musik radio` radio 24/7, `/musik lirik` lirik lagu (plus mode karaoke yang ikut lagu), `/musik autoplay` lanjut lagu mirip kalau antrean habis, plus skip, jeda, antrean, volume, ulang, dan acak. Bisa juga lewat chat: "ChatVM, puterin lagu Hindia", "skip", "kecilin volumenya".',
      },
      {
        name: '🎉 /giveaway',
        value: 'Admin bisa mengadakan giveaway. Klik **Ikut 🎉**, pemenang diundi otomatis saat waktunya habis.',
      },
      {
        name: '🛡️ Moderasi (khusus mod)',
        value: '`/warn` peringatan + DM; 3 aktif (30 hari) = timeout otomatis 1 jam → 1 hari → 7 hari. `/bersihkan` hapus pesan satu member (15 menit–7 hari, channel ini/semua). `/kunci` kunci darurat channel ini/semua, `/buka` kembalikan izin seperti semula. Pesan yang dihapus/diedit dicatat di channel mod.',
      },
      {
        name: '📝 /rangkum [jumlah]',
        value: 'Rangkum obrolan terakhir di channel, buat yang ketinggalan.',
      },
      {
        name: '🎮 Minigame',
        value: `Di ${channel('minigamesChannelId', 'channel mana saja')}:\n\`/tebak\` tebak-tebakan, ketik jawaban di chat\n\`/tebakemoji\` tebak judul film, game, lagu, dll. dari emoji\n\`/tebakgame\` tebak game dari screenshot Steam yang makin jelas (+3 poin kalau cepat)\n\`/trivia\` pilihan ganda pakai tombol\n\`/duel tantang\` duel trivia 1 lawan 1 (+2 poin), rekornya di \`/duel rekor\`\n\`/sambungkata\` sambung kata dari suku kata terakhir\n\`/tebaklagu mulai\` tebak judul lagu dari potongan 15 detik di voice\n\`/skor\` papan skor bulan ini / sepanjang masa\nTiap jam 19.00 WIB ada **pertanyaan harian** (+3 poin). Juara bulanan diumumkan tiap tanggal 1.`,
      },
      {
        name: '🌐 Klik kanan pesan → Apps',
        value: '**Terjemahkan**: terjemahan Indonesia ↔ Inggris\n**Jelaskan pesan ini**: penjelasan isi pesan, istilah, atau gambar\nHasilnya cuma terlihat oleh kamu.',
      },
      {
        name: '🏆 Member of the Week',
        value: `Setiap Senin jam 00.00 WIB, member paling aktif di chat dan voice minggu itu diumumkan di ${general} (plus rekap server dan topik obrolan minggu itu) dan dapat role Member of the Week. Cek posisimu pakai \`/aktivitas\`.`,
      },
      {
        name: '💤 /afk, 📅 /harilibur, 🕌 /jadwalsholat & 📨 /undangan',
        value: '`/afk` tandai kamu sedang AFK, yang mention kamu akan diberi tahu. `/harilibur` hari libur terdekat. `/jadwalsholat [kota]` imsak, sholat, dan buka puasa. Saat Ramadan ada pengingat sahur, imsak, dan buka (Jabodetabek); reply pengingatnya untuk tanya kota lain. `/undangan top` siapa paling banyak mengajak teman, `/undangan cek` siapa yang mengajak seseorang.',
      },
      {
        name: '⏰ /ingatkan',
        value: '`/ingatkan buat` pengingat pribadi, contoh waktu: `30m`, `2j`, `20:00`. Lihat/batalkan pakai `/ingatkan daftar` dan `/ingatkan batal`.',
      },
      {
        name: '🎂 /ultah',
        value: `Isi tanggal ulang tahunmu pakai \`/ultah set\`, nanti aku ucapkan di ${general}. Member yang genap setahun (atau lebih) di server ini juga dapat ucapan anniversary.`,
      },
      {
        name: '📅 /event',
        value: 'Admin bisa menjadwalkan acara. Role Events diingatkan 1 jam dan 10 menit sebelum mulai.',
      },
      {
        name: '🔔 Pengingat bump',
        value: `Aku ngingetin di ${channel('bumpChannelId', 'channel bump')} 2 jam setelah \`/bump\` DISBOARD berhasil.`,
      },
      {
        name: '🔊 Log voice',
        value: 'Di chat tiap voice channel aku catat siapa yang masuk, keluar (plus lama sesinya), dan pindah channel, tanpa ping. Admin bisa mematikannya di `/pengaturan fitur`.',
      },
      {
        name: '👋 Sambutan',
        value: `Member baru disambut di ${general} dan dapat DM perkenalan singkat soal server. Member yang keluar dipamitin. Admin mengatur channel-channel ini di \`/pengaturan\`.`,
      },
      ...(interaction.guildId === YOIGAN_GUILD_ID ? [{
        name: '📰 Berita game mingguan',
        value: 'Tiap Sabtu jam 10.00 WIB aku kirim rangkuman berita game minggu itu (plus bocoran dan rumor yang belum pasti) di #discussion.',
      }] : []),
      { name: '🏓 /ping', value: 'Cek aku masih hidup atau tidak.' },
    )
    .setFooter({ text: 'Dibuat oleh Vormaza • vormaza.com' });

  await interaction.reply({ embeds: [embed] });
}

async function handlePing(interaction) {
  const responseMs = Date.now() - interaction.createdTimestamp;
  const gatewayMs = interaction.client.ws.ping;
  await interaction.reply(
    `🏓 Pong! Respon ${responseMs} ms • Gateway ${gatewayMs >= 0 ? `${gatewayMs} ms` : 'baru nyambung'}`,
  );
}

const COMMAND_HANDLERS = {
  help: handleHelp,
  ping: handlePing,
  rangkum: handleRangkum,
  tebak: games.startTebak,
  tebakemoji: games.startTebakEmoji,
  tebakgame: games.startTebakGame,
  ingatan: handleIngatan,
  duel: handleDuel,
  berita: handleBerita,
  trivia: games.startTrivia,
  skor: games.showScores,
  aktivitas: handleAktivitas,
  ingatkan: handleIngatkan,
  event: handleEvent,
  ultah: handleUltah,
  harga: handleHarga,
  profil: handleProfil,
  halloffame: handleHallOfFame,
  lagimain: handleLagiMain,
  giveaway: handleGiveaway,
  musik: music.handleMusik,
  saran: handleSaran,
  lencana: handleLencana,
  tebaklagu: songQuiz.handleTebakLagu,
  afk: handleAfk,
  harilibur: handleHariLibur,
  daily: handleDaily,
  weekly: handleWeekly,
  wrapped: handleWrapped,
  laporan: handleLaporan,
  wishlist: handleWishlist,
  mabar: handleMabar,
  sambungkata: games.startSambungKata,
  confess: handleConfess,
  pengaturan: handlePengaturan,
  warn: moderation.handleWarn,
  bersihkan: moderation.handleBersihkan,
  kunci: lockdown.handleKunci,
  buka: lockdown.handleBuka,
  jadwalsholat: ramadan.handleJadwalSholat,
  undangan: invites.handleUndangan,
};

async function registerCommands(client) {
  const registered = await client.application.commands.set(COMMAND_DEFINITIONS);
  console.log(`⚙️  Slash commands registered: ${registered.map((c) => `/${c.name}`).join(' ')}`);
}

async function handleInteraction(interaction) {
  try {
    if (interaction.isButton() && interaction.customId.startsWith('trivia:')) {
      await games.handleTriviaButton(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('duel:')) {
      await handleDuelButton(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('music:')) {
      await music.handleMusicButton(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('giveaway:')) {
      await handleGiveawayButton(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('mabar:')) {
      await handleMabarButton(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith('guard:')) {
      await handleGuardButton(interaction);
      return;
    }
    if (interaction.isMessageContextMenuCommand()) {
      if (interaction.commandName === messageTools.TRANSLATE_COMMAND) {
        await messageTools.handleTranslate(interaction);
      } else if (interaction.commandName === messageTools.EXPLAIN_COMMAND) {
        await messageTools.handleExplain(interaction);
      } else if (interaction.commandName === report.REPORT_COMMAND) {
        await report.handleReportCommand(interaction);
      }
      return;
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith('report:')) {
      await report.handleReportModal(interaction);
      return;
    }
    if (!interaction.isChatInputCommand()) return;

    const handler = COMMAND_HANDLERS[interaction.commandName];
    if (handler) await handler(interaction);
  } catch (error) {
    console.error(`Error handling interaction (${interaction.commandName ?? interaction.customId}):`, error);
    const payload = { content: 'Oops, ada error. Coba lagi ya 😅', flags: MessageFlags.Ephemeral };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else if (interaction.isRepliable()) {
      await interaction.reply(payload).catch(() => {});
    }
  }
}

module.exports = { registerCommands, handleInteraction, COMMAND_DEFINITIONS, handleHelp };
