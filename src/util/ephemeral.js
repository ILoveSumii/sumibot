import { getContentType } from '@whiskeysockets/baileys';
import { collection } from './db.js';

export const DISAPPEARING_SECONDS = 7 * 24 * 60 * 60;

const chatExpiration = new Map();
const alreadySet = new Set();

function incomingExpiration(message) {
    const type = message ? getContentType(message) : null;
    const exp = type ? message[type]?.contextInfo?.expiration : null;
    return Number(exp) || 0;
}

export function getChatExpiration(jid) {
    return chatExpiration.get(jid) || 0;
}

async function wasSetBefore(jid) {
    if (alreadySet.has(jid)) return true;
    const doc = await collection('chats').findOne({ jid, ephemeralSetAt: { $exists: true } }, { projection: { _id: 1 } });
    if (doc) alreadySet.add(jid);
    return !!doc;
}

/**
 * Call it for every incoming message (already normalized).
 * Turns the timer on only once per chat: if the person turns it off later,
 * the bot respects that.
 */
export async function ensureDisappearing(sock, msg) {
    const jid = msg.key.remoteJid;
    if (!jid || !(jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid'))) return;

    const current = incomingExpiration(msg.message);
    chatExpiration.set(jid, current);
    if (current > 0) return;

    try {
        if (await wasSetBefore(jid)) return;
        await sock.sendMessage(jid, { disappearingMessagesInChat: DISAPPEARING_SECONDS });
        chatExpiration.set(jid, DISAPPEARING_SECONDS);
        alreadySet.add(jid);
        await collection('chats').updateOne(
            { jid },
            { $set: { jid, ephemeralSetAt: new Date(), ephemeralSeconds: DISAPPEARING_SECONDS } },
            { upsert: true }
        );
    } catch (err) {
        console.error('Could not turn on disappearing messages for', jid, err.message);
    }
}
