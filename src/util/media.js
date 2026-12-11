import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import { downloadMediaMessage, getContentType } from '@whiskeysockets/baileys';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const TEMP_DIR = join(__dirname, '../datafiles/temp/sticker');

rmSync(TEMP_DIR, { recursive: true, force: true });
mkdirSync(TEMP_DIR, { recursive: true });

export const MAX_STICKER_MB = 50;
const MAX_STICKER_BYTES = MAX_STICKER_MB * 1024 * 1024;
const FFMPEG_TIMEOUT_S = 60;
const MAX_CONCURRENT = 2;

let activeConversions = 0;

export class StickerTooLargeError extends Error {
    constructor(sizeBytes) {
        super('Media too large for a sticker');
        this.sizeMB = sizeBytes ? sizeBytes / (1024 * 1024) : null;
    }
}

export class StickerBusyError extends Error {
    constructor() {
        super('Too many sticker conversions running');
    }
}

const VIEW_ONCE_WRAPPERS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const OTHER_WRAPPERS = ['ephemeralMessage', 'documentWithCaptionMessage', 'editedMessage'];

export function isViewOnce(message) {
    let content = message;
    for (let depth = 0; content && depth < 5; depth++) {
        if (VIEW_ONCE_WRAPPERS.some(key => content[key])) return true;
        const wrapper = OTHER_WRAPPERS.find(key => content[key]?.message);
        if (!wrapper) break;
        content = content[wrapper].message;
    }
    const type = content ? getContentType(content) : null;
    return !!(type && content[type]?.viewOnce);
}

export function stickerErrorText(err) {
    if (err instanceof StickerTooLargeError) {
        const sizeText = err.sizeMB ? ` (este pesa ${err.sizeMB.toFixed(1)}MB)` : '';
        return `Muy pesado pa sticker unu, máx. ${MAX_STICKER_MB}MB${sizeText}`;
    }
    return null;
}

function declaredSize(media) {
    const len = media?.fileLength;
    if (len == null) return null;
    const n = typeof len === 'object' && typeof len.toNumber === 'function' ? len.toNumber() : Number(len);
    return Number.isFinite(n) && n > 0 ? n : null;
}

async function downloadLimited(mediaMsg) {
    const stream = await downloadMediaMessage(mediaMsg, 'stream', {});
    const chunks = [];
    let total = 0;
    try {
        for await (const chunk of stream) {
            total += chunk.length;
            if (total > MAX_STICKER_BYTES) throw new StickerTooLargeError(null);
            chunks.push(chunk);
        }
    } finally {
        stream.destroy();
    }
    return Buffer.concat(chunks);
}

export async function mediaToSticker(mediaMsg, msgType) {
    const size = declaredSize(mediaMsg.message?.[msgType]);
    if (size && size > MAX_STICKER_BYTES) throw new StickerTooLargeError(size);

    if (activeConversions >= MAX_CONCURRENT) throw new StickerBusyError();
    activeConversions++;
    try {
        const buffer = await downloadLimited(mediaMsg);
        if (!buffer.length) return null;
        return msgType === 'imageMessage' ? await imageToWebp(buffer) : await videoToStickerWebp(buffer);
    } finally {
        activeConversions--;
    }
}

async function imageToWebp(buffer) {
    return await sharp(buffer)
        .resize(512, 512, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp()
        .toBuffer();
}

function removeQuietly(path) {
    try {
        rmSync(path, { force: true });
    } catch (err) {
        console.warn('Could not delete temp file:', path, err.message);
    }
}

function videoToWebp(buffer, { seconds = 5, fps = 10, quality = 80 } = {}) {
    return new Promise((resolve, reject) => {
        const id = randomUUID();
        const inputPath = join(TEMP_DIR, `${id}_in.mp4`);
        const outputPath = join(TEMP_DIR, `${id}_out.webp`);

        writeFileSync(inputPath, buffer);

        ffmpeg(inputPath, { timeout: FFMPEG_TIMEOUT_S })
            .outputOptions([
                '-vcodec', 'libwebp_anim',
                '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=' + fps,
                '-loop', '0',
                '-preset', 'default',
                '-pix_fmt', 'yuva420p',
                '-an',
                // -vsync was removed in ffmpeg 7+; -fps_mode is the replacement
                '-fps_mode', 'passthrough',
                '-t', String(seconds),
                '-quality', String(quality)
            ])
            .format('webp')
            .output(outputPath)
            .on('end', () => {
                try {
                    resolve(readFileSync(outputPath));
                } catch (err) {
                    reject(err);
                } finally {
                    removeQuietly(inputPath);
                    removeQuietly(outputPath);
                }
            })
            .on('error', (err) => {
                removeQuietly(inputPath);
                removeQuietly(outputPath);
                reject(err);
            })
            .run();
    });
}

// ---------- Sound stickers (sticker + audio) ----------

const SOUND_SECONDS = 10;  // max clip length for a sound sticker
const SOUND_WEBP_TARGET_BYTES = 500 * 1024;
// Animated stickers (normal and with sound) last up to 10 s and get heavy:
// lower fps/quality until the webp fits
const SOUND_WEBP_LADDER = [
    { fps: 10, quality: 70 },
    { fps: 8, quality: 50 },
    { fps: 6, quality: 35 },
    { fps: 5, quality: 25 }
];

async function videoToStickerWebp(buffer) {
    let webp;
    for (const step of SOUND_WEBP_LADDER) {
        webp = await videoToWebp(buffer, { seconds: SOUND_SECONDS, ...step });
        if (webp.length <= SOUND_WEBP_TARGET_BYTES) break;
    }
    return webp;
}

export class NoAudioError extends Error {
    constructor() {
        super('Media has no audio stream');
    }
}

export function soundStickerErrorText(err) {
    if (err instanceof NoAudioError) return 'Ese video no tiene audio, mándalo con sonido o responde a un audio uwu';
    return stickerErrorText(err);
}

async function withConversionSlot(fn) {
    if (activeConversions >= MAX_CONCURRENT) throw new StickerBusyError();
    activeConversions++;
    try {
        return await fn();
    } finally {
        activeConversions--;
    }
}

async function downloadChecked(mediaMsg, msgType) {
    const size = declaredSize(mediaMsg.message?.[msgType]);
    if (size && size > MAX_STICKER_BYTES) throw new StickerTooLargeError(size);
    return await downloadLimited(mediaMsg);
}

function audioToOgg(buffer, seconds) {
    return new Promise((resolve, reject) => {
        const id = randomUUID();
        const inputPath = join(TEMP_DIR, `${id}_ain`);
        const outputPath = join(TEMP_DIR, `${id}_aout.ogg`);
        const cleanup = () => {
            removeQuietly(inputPath);
            removeQuietly(outputPath);
        };

        writeFileSync(inputPath, buffer);

        ffmpeg(inputPath, { timeout: FFMPEG_TIMEOUT_S })
            .outputOptions([
                '-map', '0:a:0',
                '-vn',
                '-t', String(seconds),
                '-c:a', 'libopus',
                '-b:a', '48k',
                '-ac', '1',
                '-ar', '48000',
                '-application', 'audio'
            ])
            .format('ogg')
            .output(outputPath)
            .on('end', () => {
                try {
                    resolve(readFileSync(outputPath));
                } catch (err) {
                    reject(err);
                } finally {
                    cleanup();
                }
            })
            .on('error', (err) => {
                cleanup();
                if (/matches no streams|does not contain any stream|Output file .* does not contain/i.test(err.message)) {
                    reject(new NoAudioError());
                } else {
                    reject(err);
                }
            })
            .run();
    });
}

/**
 * Builds the webp + ogg pair for a sound sticker.
 * visualMsg/visualType: image or video for the sticker.
 * audioMsg/audioType (optional): audio or video whose sound is used. Without it,
 * the sound comes from the video itself.
 */
export async function mediaToSoundSticker(visualMsg, visualType, audioMsg = null, audioType = null) {
    return await withConversionSlot(async () => {
        const visual = await downloadChecked(visualMsg, visualType);
        if (!visual.length) return null;

        const webp = visualType === 'imageMessage' ? await imageToWebp(visual) : await videoToStickerWebp(visual);

        let ogg;
        if (audioMsg) {
            const audio = await downloadChecked(audioMsg, audioType);
            if (!audio.length) return null;
            ogg = await audioToOgg(audio, SOUND_SECONDS);
        } else {
            ogg = await audioToOgg(visual, SOUND_SECONDS);
        }
        return { webp, ogg };
    });
}
