import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, getContentType, downloadMediaMessage } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import { getPredi, vote, onClose } from './util/predictions.js';
import { imageToWebp, videoToWebp } from './util/media.js';
import { getUser, migrateStoredUsers, importJsonUsers } from './util/user.js';
import { connectDB } from './util/db.js';
import { resolveUserId } from './util/identity.js';
import { readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import pino from 'pino';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

process.on('unhandledRejection', (reason) => {
    console.error('Unhandled promise rejection:', reason);
});

const PREFIXES = [".sumi", ".Sumi", ".SUMI"];
const commands = new Map();

const commandsPath = join(__dirname, "commands");
const commandFiles = readdirSync(commandsPath);

for (const file of commandFiles) {
    const command = (await import(`./commands/${file}`)).default;

    if (!command.name || typeof command.execute !== "function") {
        console.warn(`Not valid command: ${file}`);
        continue;
    }

    commands.set(command.name, command);

    if (command.aliases) {
        command.aliases.forEach(alias => commands.set(alias, command));
    }
}

function parseMessage(body) {
    const parts = body.trim().split(/\s+/);
    if (!PREFIXES.includes(parts[0])) return null;
    return {
        command: parts[1]?.toLowerCase(),
        args: parts.slice(2)
    };
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' })
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (qr) {
            console.log(await QRCode.toString(qr, { type: 'terminal', small: true, scale: 2 }));
        }

        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) connectToWhatsApp();
        } else if (connection === 'open') {
            console.log('Client is ready!');
            try {
                await migrateStoredUsers(sock);
            } catch (err) {
                console.error('User ID migration failed:', err);
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        for (const msg of messages) {
            try {
                if (msg.key.fromMe) continue;
                if (!msg.message) continue;

                await sleep(2500);

                const jid = msg.key.remoteJid;
                const isGroup = jid.endsWith('@g.us');
                const senderJid = isGroup ? msg.key.participant : jid;
                const senderAltJid = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;
                const userId = await resolveUserId(sock, senderJid, senderAltJid);
                if (!userId) continue;

                console.log(jid, userId, msg.pushName, msg.message.text || msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || msg.message.videoMessage?.caption);

                const msgType = getContentType(msg.message);
                const body = msg.message?.conversation
                    || msg.message?.extendedTextMessage?.text
                    || msg.message.imageMessage?.caption 
                    || msg.message.videoMessage?.caption
                    || '';

                const parsed = parseMessage(body);

                if (parsed) {
                    const { command, args } = parsed;
                    const cmd = commands.get(command);

                    console.log(`Command: ${command}, Args: ${args.join(' ')}`);

                    if (!cmd) {
                        await sock.sendMessage(jid, { text: 'Comando desconocido. Usa .sumi help para ver los comandos disponibles.' }, { quoted: msg });
                        console.warn('Unknown command:', command);
                        continue;
                    }

                    try {
                        await cmd.execute({ sock, msg, args, commands, userId, jid });
                    } catch (err) {
                        console.error(err);
                        await sock.sendMessage(jid, { text: 'Error al ejecutar el comando D:' }, { quoted: msg });
                    }

                    continue;
                }

                if ((msgType === 'imageMessage' || msgType === 'videoMessage') && !isGroup) {
                    console.log('Received media message, converting to sticker...');
                    await sleep(2000);
                    const buffer = await downloadMediaMessage(msg, 'buffer', {});
                    if (!buffer) continue;
                    const webp = msgType === 'imageMessage' ? await imageToWebp(buffer) : await videoToWebp(buffer);
                    await sock.sendMessage(jid, { sticker: webp });
                }
            } catch (err) {
                console.error('Error handling message:', msg?.key?.id, err);
            }
        }
    });

    sock.ev.on('messages.reaction', async (reactions) => {
        for (const { key, reaction } of reactions) {
            try {
                const msgId = key.id;
                const predict = getPredi(msgId);

                if (!predict || predict.closed) continue;

                const reactionEmoji = reaction.text;
                const reactionKey = reaction.key || key;

                const isGroupReaction = reactionKey.remoteJid?.endsWith('@g.us');
                const userId = isGroupReaction
                    ? await resolveUserId(sock, reactionKey.participant, reactionKey.participantAlt)
                    : await resolveUserId(sock, reactionKey.remoteJid, reactionKey.remoteJidAlt);
                if (!userId || !(await getUser(userId))) continue;

                vote(predict, userId, reactionEmoji);
            } catch (err) {
                console.error('Error handling reaction:', key?.id, err);
            }
        }
    });

    onClose(async (predict) => {
        const jid = predict.predictionMessage.key.remoteJid;
        await sock.sendMessage(jid, {
            text: `¡Predicción cerrada! | ${predict.positiveVotes.size} 👍 | ${predict.negativeVotes.size} 😢`
        }, { quoted: predict.predictionMessage });
    });

    return sock;
}

await connectDB();
await importJsonUsers();
connectToWhatsApp();