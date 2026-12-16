import sharp from 'sharp';
import ffmpeg from 'fluent-ffmpeg';
import { mkdirSync, writeFileSync, rmSync, readFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const TEMP_DIR = join(__dirname, '../datafiles/temp/convert');

rmSync(TEMP_DIR, { recursive: true, force: true });
mkdirSync(TEMP_DIR, { recursive: true });

const FFMPEG_TIMEOUT_S = 60;
const MAX_VIDEO_SECONDS = 30;
const WHITE = '#ffffff';

function removeQuietly(path) {
    try {
        rmSync(path, { force: true });
    } catch (err) {
        console.warn('Could not delete temp file:', path, err.message);
    }
}

export async function isAnimatedWebp(webp) {
    const { pages } = await sharp(webp, { animated: true }).metadata();
    return (pages || 1) > 1;
}

// First frame; jpg has no transparency, so it goes on white
export async function stickerToJpg(webp) {
    return await sharp(webp).flatten({ background: WHITE }).jpeg({ quality: 92 }).toBuffer();
}

/**
 * Animated sticker → mp4. Returns null for a static sticker (nothing to make a video of).
 */
export async function stickerToMp4(webp) {
    if (!(await isAnimatedWebp(webp))) return null;

    // ffmpeg can't decode animated webp: sharp makes a gif first
    const gif = await sharp(webp, { animated: true }).flatten({ background: WHITE }).gif().toBuffer();

    const id = randomUUID();
    const inputPath = join(TEMP_DIR, `${id}_in.gif`);
    const outputPath = join(TEMP_DIR, `${id}_out.mp4`);
    const cleanup = () => [inputPath, outputPath].forEach(removeQuietly);

    writeFileSync(inputPath, gif);

    return await new Promise((resolve, reject) => {
        ffmpeg(inputPath, { timeout: FFMPEG_TIMEOUT_S })
            .outputOptions([
                '-map', '0:v:0',
                '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
                '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
                '-movflags', '+faststart',
                '-t', String(MAX_VIDEO_SECONDS)
            ])
            .format('mp4')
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
                reject(err);
            })
            .run();
    });
}
