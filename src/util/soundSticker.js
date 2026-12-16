// Sound stickers (sticker + audio in one message), native since Baileys 7.2.2.

/**
 * Sends a native sound sticker.
 * @param webp animated or static webp, 512x512
 * @param ogg ogg/opus audio, at most 1 MB and 30 s
 */
export async function sendSoundSticker(sock, jid, webp, ogg, { quoted } = {}) {
    return await sock.sendMessage(jid, { sticker: webp, sound: ogg }, quoted ? { quoted } : {});
}
