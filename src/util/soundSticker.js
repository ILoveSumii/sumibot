import { proto, prepareWAMessageMedia, generateWAMessageFromContent } from '@whiskeysockets/baileys';
import { getChatExpiration } from './ephemeral.js';

// Native WhatsApp sound stickers (sticker + audio in ONE message).
//
// Baileys (up to 7.0.0-rc14) doesn't know this message type yet, see
// https://github.com/WhiskeySockets/Baileys/issues/2932. The wire format is
// reverse-engineered, not official:
//
//   Message
//   └─ field 134 (sound sticker wrapper)
//      └─ field 1 (Message)
//         └─ field 26 (StickerMessage, fields 1-23 as usual)
//            ├─ field 24 = 0
//            └─ field 26 = AudioMessage (uploaded ogg/opus)
//
// proto.Message.encode is patched once. Only stickers registered here by
// their fileSha256 are rewritten into that shape; every other message
// encodes exactly as before.

const audioByStickerHash = new Map();
let patchInstalled = false;

const toBuffer = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v || []));

function varint(value) {
    let n = Number(value);
    const out = [];
    while (n > 127) {
        out.push((n & 0x7f) | 0x80);
        n = Math.floor(n / 128);
    }
    out.push(n);
    return Buffer.from(out);
}

function lengthDelimited(fieldNumber, payload) {
    const bytes = toBuffer(payload);
    return Buffer.concat([varint((fieldNumber << 3) | 2), varint(bytes.length), bytes]);
}

function varintField(fieldNumber, value) {
    return Buffer.concat([varint(fieldNumber << 3), varint(value)]);
}

function installPatch() {
    if (patchInstalled) return;
    const originalEncode = proto.Message.encode;

    proto.Message.encode = function patchedMessageEncode(message, writer) {
        const sticker = message?.stickerMessage;
        const audioMessage = sticker?.fileSha256
            ? audioByStickerHash.get(toBuffer(sticker.fileSha256).toString('hex'))
            : null;
        if (!audioMessage) return originalEncode.call(this, message, writer);

        const rest = { ...message };
        delete rest.stickerMessage;
        const out = originalEncode.call(this, rest, writer);

        const stickerBytes = toBuffer(proto.Message.StickerMessage.encode(sticker).finish());
        const audioBytes = toBuffer(proto.Message.AudioMessage.encode(audioMessage).finish());
        const soundSticker = Buffer.concat([stickerBytes, varintField(24, 0), lengthDelimited(26, audioBytes)]);
        const wrapper = lengthDelimited(1, lengthDelimited(26, soundSticker));
        out.uint32((134 << 3) | 2).bytes(wrapper);
        return out;
    };
    patchInstalled = true;
}

/**
 * Sends a native sound sticker.
 * @param webp animated or static webp, 512x512
 * @param ogg ogg/opus audio, up to ~10 s
 */
export async function sendSoundSticker(sock, jid, webp, ogg, { quoted } = {}) {
    installPatch();

    const upload = { upload: sock.waUploadToServer };
    const [stickerUpload, audioUpload] = await Promise.all([
        prepareWAMessageMedia({ sticker: webp }, upload),
        prepareWAMessageMedia({ audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: false }, upload)
    ]);
    const stickerMessage = stickerUpload?.stickerMessage;
    const audioMessage = audioUpload?.audioMessage;
    if (!stickerMessage?.fileSha256 || !audioMessage?.url || !audioMessage?.mediaKey) {
        throw new Error('Sound sticker upload returned incomplete metadata');
    }

    const hash = toBuffer(stickerMessage.fileSha256).toString('hex');
    audioByStickerHash.set(hash, audioMessage);
    try {
        const generated = generateWAMessageFromContent(
            jid,
            { stickerMessage },
            { userJid: sock.user?.id, ephemeralExpiration: getChatExpiration(jid) || undefined, ...(quoted ? { quoted } : {}) }
        );
        await sock.relayMessage(jid, generated.message, { messageId: generated.key.id });
        return generated;
    } finally {
        audioByStickerHash.delete(hash);
    }
}

// Exposed for tests only.
export const _internal = { installPatch, audioByStickerHash };
