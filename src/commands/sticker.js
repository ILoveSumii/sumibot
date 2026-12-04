import { getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';
import { mediaToSticker, stickerErrorText, isViewOnce } from '../util/media.js';

export default {
    name: 'sticker',
    description: 'Convierte una imagen o video en sticker',
    aliases: ['st', 's'],

    async execute({ sock, msg, jid, viewOnce }) {
        let mediaMsg = msg;
        let msgType = getContentType(msg.message);
        let fromViewOnce = viewOnce || !!msg.message?.[msgType]?.viewOnce;

        // Used as a reply to an image/video: take the media from the quoted message
        if (msgType !== 'imageMessage' && msgType !== 'videoMessage') {
            const context = msg.message?.[msgType]?.contextInfo;
            const quoted = normalizeMessageContent(context?.quotedMessage);
            const quotedType = quoted ? getContentType(quoted) : null;

            if (quotedType === 'imageMessage' || quotedType === 'videoMessage') {
                fromViewOnce = isViewOnce(context.quotedMessage);
                mediaMsg = {
                    key: { remoteJid: jid, id: context.stanzaId, participant: context.participant },
                    message: quoted
                };
                msgType = quotedType;
            }
        }

        if (msgType !== 'imageMessage' && msgType !== 'videoMessage') {
            await sock.sendMessage(jid, { text: 'Manda la imagen o video junto con el comando, o responde a una con él d:' }, { quoted: msg });
            return;
        }

        if (fromViewOnce) {
            await sock.sendMessage(jid, { text: 'Pero mandalo normal no de ver una vez fantasma' }, { quoted: msg });
            return;
        }

        let webp;
        try {
            webp = await mediaToSticker(mediaMsg, msgType);
        } catch (err) {
            const text = stickerErrorText(err);
            if (!text) throw err;
            await sock.sendMessage(jid, { text }, { quoted: msg });
            return;
        }
        if (!webp) return;

        await sock.sendMessage(jid, { sticker: webp }, { quoted: msg });
    }
};