import { downloadMediaMessage, getContentType, normalizeMessageContent } from '@whiskeysockets/baileys';
import { stickerToJpg, stickerToMp4 } from '../util/convert.js';

const MEDIA_HOST = 'mmg.whatsapp.net';

const TARGETS = {
    '--to-img': 'image',
    '--to-vid': 'video'
};

const USAGE_TEXT = 'Responde a un sticker con:\n'
    + '*.sumi convert --to-image*: lo manda como imagen\n'
    + '*.sumi convert --to-video*: lo manda como video';

async function download(mediaMsg) {
    try {
        return await downloadMediaMessage(mediaMsg, 'buffer', {});
    } catch (err) {
        if (err?.cause?.code !== 'ENOTFOUND') throw err;
        console.warn(`Media host ${err.cause.hostname} not found, retrying on ${MEDIA_HOST}`);
        return await downloadMediaMessage(mediaMsg, 'buffer', { host: MEDIA_HOST });
    }
}

export default {
    name: 'convert',
    description: 'Convierte imagenes/archivos/videos/etc',
    longDescription: 'Convierte un sticker en imagen o video.\n\n' + USAGE_TEXT,
    usage: '.sumi convert --to-image | --to-video',
    aliases: ['convertir'],

    async execute({ sock, msg, jid, args }) {
        const flag = args[0]?.toLowerCase();
        const target = flag ? TARGETS[flag] : 'image';
        if (!target) {
            await sock.sendMessage(jid, { text: USAGE_TEXT }, { quoted: msg });
            return;
        }

        const context = msg.message?.[getContentType(msg.message)]?.contextInfo;
        const quoted = normalizeMessageContent(context?.quotedMessage);
        const sticker = quoted?.stickerMessage;

        if (!sticker) {
            await sock.sendMessage(jid, { text: USAGE_TEXT }, { quoted: msg });
            return;
        }

        const key = { remoteJid: jid, id: context.stanzaId, participant: context.participant };
        const webp = await download({ key, message: { stickerMessage: sticker } });
        if (!webp?.length) return;

        if (target === 'image') {
            await sock.sendMessage(jid, { image: await stickerToJpg(webp) }, { quoted: msg });
            return;
        }

        const video = await stickerToMp4(webp);
        if (!video) {
            await sock.sendMessage(jid, { text: 'Ese sticker no se mueve, usa --to-image d:' }, { quoted: msg });
            return;
        }

        await sock.sendMessage(jid, { video }, { quoted: msg });
    }
};
