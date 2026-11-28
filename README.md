<div align="center">

# 🤖 ChatVM

**Bot Discord yang dibuat khusus untuk [YoiGan! 🇮🇩](https://vormaza.com), server komunitas milik Vormaza.**

Teman ngobrol berbasis AI, minigame, penghargaan member mingguan, dan berbagai fitur kecil yang bikin server tetap hidup.

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A520-339933?logo=nodedotjs&logoColor=white)
![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)
![Claude](https://img.shields.io/badge/AI-Claude%20Haiku%205.5-D97757?logo=anthropic&logoColor=white)
![License](https://img.shields.io/badge/license-ISC-blue)

</div>

---

> [!NOTE]
> ChatVM dirancang untuk satu server: **YoiGan!**. ID channel, role, aturan, dan gaya bahasanya disesuaikan dengan komunitas itu. Kode ini terbuka untuk dipelajari, tetapi bot-nya bukan bot publik yang bisa ditambahkan ke server lain.

## ✨ Fitur

### 💬 Ngobrol dengan AI
- **Mention atau reply** bot untuk ngobrol. Balasannya santai, ikut bahasa lawan bicara (Indonesia/Inggris), dan khas YoiGan ("gan" 🙂).
- **Ingat obrolan** terakhir di channel, jadi percakapan nyambung.
- **Bisa melihat gambar** yang dikirim atau di-reply.
- **Paham isi server**: membaca #rules, menu *Channels & Roles*, dan daftar channel, jadi bisa menjawab "gimana cara dapet role X?" atau "boleh promosi di sini?".
- Jujur bahwa dirinya bot AI, dan tidak pernah bisa nge-ping `@everyone` atau role.

### 🎮 Minigame (di #minigames)
- **`/tebak`**: tebak-tebakan, ketik jawaban di chat, ada petunjuk di detik ke-30.
- **`/trivia`**: pilihan ganda dengan tombol A–D.
- Soal dibuat AI dalam 7 kategori, jadi tidak pernah habis.
- **`/skor`**: papan skor bulan ini atau sepanjang masa. **Juara bulanan** diumumkan otomatis setiap tanggal 1.

### 🏆 Penghargaan & aktivitas
- **Member of the Week**: setiap Senin 00.00 WIB, member paling aktif di chat dan voice diumumkan dan mendapat role khusus. Ada **rekap server** dan **ringkasan topik obrolan** minggu itu.
- **`/aktivitas`**: skor dan klasemen sementara minggu ini.
- **`/halloffame`**: riwayat pemenang Member of the Week.
- **`/profil`**: kartu profil member (gabung sejak, ulang tahun, aktivitas, prestasi).
- Sistem skor anti-spam: pesan dihitung maks. 1 per menit, voice hanya dihitung saat nongkrong bareng (≥ 2 orang, tidak deafen).

### 🎉 Komunitas
- **`/ultah`**: ucapan ulang tahun otomatis jam 08.00 WIB.
- **Anniversary**: ucapan untuk member yang genap setahun (atau lebih) di YoiGan.
- **`/event`** *(admin)*: jadwalkan acara, masuk ke tab Events Discord, role Events diingatkan 1 jam & 10 menit sebelumnya.
- **`/giveaway`** *(admin)*: giveaway dengan tombol **Ikut 🎉**, pengundian otomatis, dan undi ulang.
- **Sambutan & perpisahan** member yang simpel dan tidak monoton.
- **Pengingat bump DISBOARD** 2 jam setelah `/bump` berhasil.

### 🧰 Alat bantu
- **`/rangkum`**: ringkasan AI dari obrolan terakhir di channel.
- **Klik kanan pesan → Apps → Terjemahkan / Jelaskan pesan ini**: terjemahan Indonesia ↔ Inggris dan penjelasan slang, istilah, atau gambar (hanya terlihat oleh yang mengklik).
- **`/harga`**: harga game PC termurah, dari Steam Indonesia (Rupiah) dan toko lain.
- **`/lagimain`**: siapa yang sedang main game apa, untuk cari teman mabar.
- **`/ingatkan`**: pengingat pribadi (`30m`, `2j`, `20:00`, …).
- **`/help`** dan **`/ping`**.

## 📋 Daftar Command

| Command | Fungsi |
|---|---|
| `/help` | Lihat semua fitur |
| `/ping` | Cek bot hidup dan kecepatan respon |
| `/rangkum [jumlah]` | Rangkum obrolan terakhir di channel |
| `/tebak [kategori]` | Main tebak-tebakan |
| `/trivia [kategori]` | Main trivia pilihan ganda |
| `/skor [periode]` | Papan skor minigame |
| `/aktivitas [member]` | Skor Member of the Week minggu ini |
| `/halloffame` | Riwayat pemenang Member of the Week |
| `/profil [member]` | Kartu profil member |
| `/harga <game>` | Harga game PC termurah |
| `/lagimain [game]` | Siapa yang sedang main game apa |
| `/ingatkan buat \| daftar \| batal` | Pengingat pribadi |
| `/ultah set \| lihat \| daftar \| hapus` | Ulang tahun member |
| `/event buat \| daftar \| batal` | Acara komunitas *(admin)* |
| `/giveaway mulai \| akhiri \| undiulang \| daftar` | Giveaway *(admin)* |
| *Klik kanan pesan* → **Terjemahkan** | Terjemahan Indonesia ↔ Inggris |
| *Klik kanan pesan* → **Jelaskan pesan ini** | Penjelasan isi pesan |

## 🛠️ Teknologi

- **[discord.js v14](https://discord.js.org)**: koneksi ke Discord
- **[Claude Haiku 5.5](https://www.anthropic.com/claude)** lewat **[Anthropic SDK](https://github.com/anthropics/anthropic-sdk-typescript)**: semua fitur AI (chat, gambar, soal kuis, rangkuman, terjemahan)
- **[Steam Store](https://store.steampowered.com) & [CheapShark](https://www.cheapshark.com)**: data harga game
- Penyimpanan data berupa file JSON sederhana di folder `data/`, tanpa server database

## 🚀 Menjalankan Sendiri

**Kebutuhan:** Node.js 20+, bot Discord dengan intent *Message Content*, *Server Members*, dan *Presence* aktif, serta API key Anthropic.

```bash
git clone https://github.com/Vormaza/vormaza-discrod-bot.git
cd vormaza-discrod-bot
npm install
cp .env.example .env   # lalu isi token & API key
npm start
```

### Variabel `.env`

| Nama | Keterangan |
|---|---|
| `DISCORD_TOKEN` | Token bot dari [Discord Developer Portal](https://discord.com/developers/applications) |
| `ANTHROPIC_API_KEY` | API key dari [Claude Console](https://console.anthropic.com/settings/keys) |
| `DATA_DIR` | *(opsional)* lokasi folder data, default `./data` |

ID channel, role, dan pengaturan lain ada di [`src/config.js`](src/config.js).

## ☁️ Deploy 24/7 (Ubuntu / Oracle Cloud)

Bot berjalan sebagai service `systemd`, sehingga otomatis menyala lagi kalau crash atau server restart.

```bash
git clone https://github.com/Vormaza/vormaza-discrod-bot.git chatvm
cd chatvm
nano .env               # isi DISCORD_TOKEN & ANTHROPIC_API_KEY
bash deploy/setup.sh    # pasang Node.js, dependensi, dan service
```

| Kebutuhan | Perintah |
|---|---|
| Lihat log | `journalctl -u chatvm -f` |
| Update ke versi terbaru | `bash deploy/update.sh` |
| Restart | `sudo systemctl restart chatvm` |

> [!IMPORTANT]
> Folder `data/` berisi statistik aktivitas, ulang tahun, skor, event, pengingat, dan giveaway. Pastikan folder ini tersimpan permanen dan ikut di-backup. Folder ini sengaja tidak masuk Git.

## 📁 Struktur Project

```
├── index.js              # Titik masuk: koneksi Discord & event
├── src/
│   ├── config.js         # ID channel/role & pengaturan
│   ├── commands.js       # Definisi & routing slash command
│   ├── ai.js             # Pembungkus Claude API
│   ├── storage.js        # Penyimpanan JSON
│   ├── time.js           # Helper waktu WIB
│   └── features/         # Satu file per fitur (chat, games, activity, ...)
└── deploy/               # Script & service untuk server
```

---

<div align="center">

Dibuat dengan ❤️ oleh **[Vormaza](https://vormaza.com)** untuk komunitas **YoiGan! 🇮🇩**

</div>
