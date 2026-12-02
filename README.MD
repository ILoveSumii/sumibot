
# 🌸Sumibot 🌸

![Sumibot banner for GitHub](https://github.com/ILoveSumii/sumibot/blob/main/src/assets/sumibot_banner_github.png?raw=true)

WhatsApp bot built with [Baileys](https://github.com/WhiskeySockets/Baileys) using Node.js. Just like any other made-for-fun Discord bot but for WhatsApp. It works for both personal use and groups. The bot is entirely in Spanish.

## Requirements

-   Node.js v20.12+ and pnpm (npm works too, but it only has the pnpm-lock right now).
-   Python 3.10+
-   ffmpeg
-   MongoDB (a local install or a free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster)

The bot runs on Windows, Linux, and Android through [Termux](https://termux.dev). The steps below show both: use the Windows command or the Linux/Termux one.

## Set up & Running

1.  Clone the repo:

```bash
git clone https://github.com/ILoveSumii/sumibot.git
cd sumibot
```

2.  Install system packages and pnpm dependencies:

```bash
# Windows
winget install ffmpeg

# Termux (Android)
pkg update
pkg install nodejs-lts python ffmpeg git

# Debian/Ubuntu
sudo apt install nodejs python3 python3-venv ffmpeg git

# then, on any of them
npm install -g pnpm
pnpm install
```

3.  Go to src, create the venv and install the Python dependencies (the bot looks for it in `src/venv`):

```bash
cd src
python -m venv venv

# Windows
venv\Scripts\activate
# Linux / Termux
source venv/bin/activate

pip install -r ../requirements.txt
cd ..
```

4.  Set up MongoDB: copy `.env.example` to `.env` and put your connection string in `MONGODB_URI`.

```bash
# Windows (local install)
winget install MongoDB.Server
copy .env.example .env

# Linux / Termux
cp .env.example .env
```

On Termux the easiest option is a free MongoDB Atlas cluster. If MongoDB isn't reachable when the bot starts, the bot keeps retrying (every few seconds, up to once a minute) instead of crashing.

5.  Run it:

```bash
pnpm start
```

6.  If run for the first time, a QR code will appear. Scan the QR with a spare WhatsApp account as "Link device". Once is ready, it will display in console "Client is ready!".
From there on, it will use local authentication to start.

## Running it 24/7 with pm2

[pm2](https://pm2.keymetrics.io) keeps the bot running and restarts it if it crashes.

```bash
npm install -g pm2
pm2 start src/app.js --name sumibot --kill-timeout 10000
pm2 save
```

-   `--kill-timeout 10000` gives the bot up to 10 seconds to finish the messages it's handling and close MongoDB when you run `pm2 stop` or `pm2 restart`. Without it, pm2 kills it after 1.6 seconds.
-   Useful commands: `pm2 logs sumibot`, `pm2 restart sumibot`, `pm2 stop sumibot`.
-   pm2 logs grow forever unless you rotate them: `pm2 install pm2-logrotate`.
-   On Termux, run `termux-wake-lock` (or use the Termux notification's "Acquire wakelock") so Android doesn't put Termux to sleep. To start the bot when the phone boots, use the [Termux:Boot](https://wiki.termux.com/wiki/Termux:Boot) app with a script that runs `pm2 resurrect`.

## Tips

Don't use a new number immediately to use the bot as it may cause a ban. Try to write some messages as you would normally do with WhatsApp for some minutes.
In the code, some time-sleeps are added on purpose to simulate human-behavior. Getting these removed may cause WhatsApp detect robotic behavior and getting the account banned.
If your account gets banned, try to appeal it. It works most of the times, but becomes a bit tiresome.

## Structure

```
sumibot/
├── src/
│   ├── app.js
│   ├── commands/
│   ├── util/
│   ├── python/
│   │   └── savevideo.py
│   ├── datafiles/
│   │   ├── userdata/
│   │   └── temp/
│   └── venv/
├── package.json
└── requirements.txt

```

## Notes

-   Users are identified by their WhatsApp LID (which functions as a unique identifier).
-   Users are stored in the `users` collection in MongoDB. Old JSON files in src/datafiles/userdata are imported on startup and moved to src/datafiles/userdata_imported.
-   Users saved under a phone number are moved to the user's LID automatically (when the bot connects, or the next time that user writes). A copy of the old account is kept in the `users_migrated` collection.
-   As for now, only users with `ADMIN` role may execute certain commands. You may assign a user the `ADMIN` role by setting `role: "ADMIN"` on their document in the `users` collection (if they are registered).
-   As its name suggests, src/datafiles/temp is used to save files temporarily while being worked with.
-   If an image/video is sent to the bot directly by private chat, the bot converts it to sticker automatically

## Contributing

Do whatever you want with it. Fork it and make it yours, or just submit your PR and if it looks good, I'll approve it :D