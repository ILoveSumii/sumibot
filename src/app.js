import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';
import QRCode from 'qrcode';
import { getPredi, vote, onClose, loadPredictions } from './util/predictions.js';
import { mediaToSticker, stickerErrorText } from './util/media.js';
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

const PREFIX = '.sumi';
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
    if (parts[0].toLowerCase() !== PREFIX) return null;
    return {
        // Just ".sumi" on its own shows the help
        command: parts[1]?.toLowerCase() || 'help',
        args: parts.slice(2)
    };
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

const REPLY_DELAY_MS = 2500;
const SEND_GAP_MS = 2500;
const SEND_TIMEOUT_MS = 30 * 1000;
const MEDIA_SEND_TIMEOUT_MS = 2 * 60 * 1000;
let sendChain = Promise.resolve();
let lastSendAt = 0;

function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`sendMessage timed out after ${ms / 1000}s`)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function throttleSend(sock) {
    const rawSend = sock.sendMessage.bind(sock);
    sock.sendMessage = (...args) => {
        const content = args[1] || {};
        const isMedia = content.video || content.image || content.sticker || content.audio || content.document;
        const result = sendChain.then(async () => {
            const wait = lastSendAt + SEND_GAP_MS - Date.now();
            if (wait > 0) await sleep(wait);
            try {
                return await withTimeout(rawSend(...args), isMedia ? MEDIA_SEND_TIMEOUT_MS : SEND_TIMEOUT_MS);
            } finally {
                lastSendAt = Date.now();
            }
        });
        sendChain = result.catch(() => {});
        return result;
    };
}

const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 5 * 60 * 1000;
let reconnectAttempts = 0;
let reconnectTimer = null;

function scheduleReconnect(reason) {
    if (reconnectTimer) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempts, RECONNECT_MAX_MS);
    reconnectAttempts++;
    console.warn(`Connection closed (${reason}). Reconnecting in ${Math.round(delay / 1000)}s (attempt ${reconnectAttempts})...`);
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectToWhatsApp().catch((err) => {
            console.error('Reconnect failed:', err);
            scheduleReconnect('connect error');
        });
    }, delay);
}

async function handleMessage(sock, msg) {
    try {
        if (msg.key.fromMe) return;
        msg.message = normalizeMessageContent(msg.message);
        if (!msg.message) return;

        await sleep(REPLY_DELAY_MS);

        const jid = msg.key.remoteJid;
        const isGroup = jid.endsWith('@g.us');
        const senderJid = isGroup ? msg.key.participant : jid;
        const senderAltJid = isGroup ? msg.key.participantAlt : msg.key.remoteJidAlt;
        const userId = await resolveUserId(sock, senderJid, senderAltJid);
        if (!userId) return;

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
                return;
            }

            try {
                await cmd.execute({ sock, msg, args, commands, userId, jid });
            } catch (err) {
                console.error(err);
                await sock.sendMessage(jid, { text: 'Error al ejecutar el comando D:' }, { quoted: msg });
            }

            return;
        }

        if ((msgType === 'imageMessage' || msgType === 'videoMessage') && !isGroup) {
            console.log('Received media message, converting to sticker...');
            await sleep(2000);
            let webp;
            try {
                webp = await mediaToSticker(msg, msgType);
            } catch (err) {
                const text = stickerErrorText(err);
                if (!text) throw err;
                await sock.sendMessage(jid, { text }, { quoted: msg });
                return;
            }
            if (webp) await sock.sendMessage(jid, { sticker: webp });
        }
    } catch (err) {
        console.error('Error handling message:', msg?.key?.id, err);
    }
}

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' })
    });

    throttleSend(sock);

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (qr) {
            console.log(await QRCode.toString(qr, { type: 'terminal', small: true, scale: 2 }));
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            if (statusCode === DisconnectReason.loggedOut) {
                console.error('Logged out from WhatsApp. Not reconnecting. Delete the auth_info folder and restart the bot to scan a new QR code.');
                return;
            }
            scheduleReconnect(statusCode ?? lastDisconnect?.error?.message ?? 'unknown');
        } else if (connection === 'open') {
            reconnectAttempts = 0;
            console.log('Client is ready!');
            try {
                await migrateStoredUsers(sock);
            } catch (err) {
                console.error('User ID migration failed:', err);
            }
            try {
                await loadPredictions();
            } catch (err) {
                console.error('Could not restore predictions:', err);
            }
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;

        await Promise.allSettled(messages.map(msg => handleMessage(sock, msg)));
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
connectToWhatsApp().catch((err) => {
    console.error('Initial connection failed:', err);
    scheduleReconnect('connect error');
});