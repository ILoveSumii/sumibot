import { readFileSync, statSync, readdirSync, rmSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { join, dirname, delimiter } from 'path';
import { userExists } from '../util/user.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const MAX_MB = 20;
const DOWNLOAD_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_CONCURRENT = 2;

const ALLOWED_DOMAINS = [
    'youtube.com', 'youtu.be',
    'tiktok.com',
    'instagram.com',
    'twitter.com', 'x.com',
    'facebook.com', 'fb.watch',
    'reddit.com', 'redd.it',
];

const CROP_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '4:5', '21:9'];

function parseCropFlag(raw) {
    const match = /^(?:--?)?(\d{1,2})\s*[:x/]\s*(\d{1,2})$/i.exec(raw.trim());
    if (!match) return null;
    const ratio = `${Number(match[1])}:${Number(match[2])}`;
    return ratio;
}

const DOCUMENT_FLAG = '--doc';
const AUDIO_FLAG = '--audio';

function documentFileName(title, ext) {
    const clean = (title || '')
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return `${clean || `video_${Date.now()}`}.${ext}`;
}

const activeUsers = new Set();

const VIDEOS_DIR = join(__dirname, '../datafiles/temp/videos');

rmSync(VIDEOS_DIR, { recursive: true, force: true });
mkdirSync(VIDEOS_DIR, { recursive: true });

function cleanupDownload(outputName) {
    let files;
    try {
        files = readdirSync(VIDEOS_DIR);
    } catch {
        return;
    }
    for (const file of files) {
        if (!file.startsWith(`${outputName}.`)) continue;
        try {
            rmSync(join(VIDEOS_DIR, file), { force: true, recursive: true });
        } catch (err) {
            console.warn('Could not delete temp video file:', file, err.message);
        }
    }
}

class VideoTooLargeError extends Error {
    constructor(sizeBytes) {
        super('Video too large');
        this.sizeMB = sizeBytes ? sizeBytes / (1024 * 1024) : null;
    }
}

const DOWNLOAD_ERROR_TEXTS = {
    login_required: 'El video es privado, así q no lo puedo bajar unu',
    unavailable: 'Ese video no existe o ya no está disponible 3:',
    bot_check: 'Me preguntaron si era un bot y bueh ahí quedé :/',
};

class DownloadError extends Error {
    constructor(kind, detail) {
        super(detail || kind);
        this.kind = kind;
    }
}

class NoAudioError extends Error {
    constructor() {
        super('Video has no audio');
    }
}

class DownloadTimeoutError extends Error {
    constructor() {
        super('Download timed out');
    }
}

function parseAllowedUrl(raw) {
    let url;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password || url.port) return null;

    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    const allowed = ALLOWED_DOMAINS.some(d => host === d || host.endsWith(`.${d}`));
    return allowed ? url.href : null;
}

function killTree(proc) {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try {
        if (process.platform === 'win32') {
            spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
            process.kill(-proc.pid, 'SIGKILL');
        }
    } catch {
        proc.kill('SIGKILL');
    }
}

const activeDownloads = new Set();
process.on('exit', () => {
    for (const proc of activeDownloads) killTree(proc);
});

function downloadVideo(url, outputName, crop, audioOnly, mp3) {
    return new Promise((resolve, reject) => {
        const isWin = process.platform === 'win32';
        const rootDir = join(__dirname, '../');
        const venvDir = join(rootDir, 'venv');
        const binDir = join(venvDir, isWin ? 'Scripts' : 'bin');
        const python = join(binDir, isWin ? 'python.exe' : 'python');
        const script = join(__dirname, '../python/savevideo.py');

        const proc = spawn(python, [script, url, outputName, ...(crop ? [crop] : []), ...(audioOnly ? ['--audio'] : []), ...(mp3 ? ['--mp3'] : [])], {
            cwd: rootDir,
            detached: !isWin,
            env: {
                ...process.env,
                VIRTUAL_ENV: venvDir,
                PATH: `${binDir}${delimiter}${process.env.PATH}`
            }
        });

        activeDownloads.add(proc);
        let output = '';
        let error = '';
        let timedOut = false;

        const timer = setTimeout(() => {
            timedOut = true;
            killTree(proc);
        }, DOWNLOAD_TIMEOUT_MS);

        proc.on('error', (err) => { // por si no encuentra el ejecutable
            clearTimeout(timer);
            activeDownloads.delete(proc);
            reject(err);
        });

        proc.stdout.on('data', (data) => output += data.toString());
        proc.stderr.on('data', (data) => error += data.toString());

        proc.on('close', (code) => {
            clearTimeout(timer);
            activeDownloads.delete(proc);
            if (timedOut) {
                reject(new DownloadTimeoutError());
                return;
            }

            let result = null;
            try {
                result = JSON.parse(output.trim().split('\n').pop());
            } catch { }

            if (code === 0 && result?.path) {
                resolve({ path: result.path, title: result.title });
            } else if (result?.error === 'no_audio') {
                reject(new NoAudioError());
            } else if (result?.error === 'too_large') {
                reject(new VideoTooLargeError(result.size));
            } else if (result?.error) {
                reject(new DownloadError(result.error, result.detail || error));
            } else if (code === 0) {
                reject(new Error('No se pudo parsear la respuesta de Python'));
            } else {
                reject(new Error(error));
            }
        });
    });
}

export default {
    name: 'savevideo',
    description: 'Descarga el video de un link y te lo manda',
    usage: `.sumi savevideo [link] [--${CROP_RATIOS.join(' | --')}] [--doc] [--audio]`,
    aliases: ['descargar-video', 'descargarvideo', 'savevid'],

    async execute({ sock, msg, args, jid, userId }) {
        let rawUrl = null;
        let crop = null;
        let asDocument = false;
        let audioOnly = false;
        for (const arg of args) {
            const ratio = parseCropFlag(arg);
            if (arg.toLowerCase() === DOCUMENT_FLAG) {
                asDocument = true;
            } else if (arg.toLowerCase() === AUDIO_FLAG) {
                audioOnly = true;
            } else if (ratio) {
                if (!CROP_RATIOS.includes(ratio)) {
                    await sock.sendMessage(jid, { text: `No sé recortar a ${ratio} unu, solo a ${CROP_RATIOS.join(', ')}` }, { quoted: msg });
                    return;
                }
                crop = ratio;
            } else if (arg.startsWith('-')) {
                await sock.sendMessage(jid, { text: `No conozco la flag ${arg} :p, las q hay son ${CROP_RATIOS.map(r => `--${r}`).join(', ')} para recortar, --doc para mandarlo como documento y --audio para mandar solo el audio` }, { quoted: msg });
                return;
            } else if (!rawUrl) {
                rawUrl = arg;
            }
        }

        if (audioOnly && crop) {
            await sock.sendMessage(jid, { text: 'No puedo recortar un audio, usa --audio o el recorte, no los dos' }, { quoted: msg });
            return;
        }

        if (!rawUrl) {
            await sock.sendMessage(jid, { text: 'No pusiste el link :p' }, { quoted: msg });
            return;
        }

        const url = parseAllowedUrl(rawUrl);
        if (!url) {
            await sock.sendMessage(jid, { text: 'Ese link no lo acepto unu, solo de YouTube, TikTok, Instagram, Twitter/X, Facebook o Reddit' }, { quoted: msg });
            return;
        }

        if (!(await userExists(userId))) {
            await sock.sendMessage(jid, { text: 'Tienes q registrarte para descargar videos 3: .sumi register [nombre]' }, { quoted: msg });
            return;
        }

        if (activeUsers.has(userId)) {
            await sock.sendMessage(jid, { text: 'Ya estoy descargando un video tuyo, espera a q termine :p' }, { quoted: msg });
            return;
        }

        if (activeUsers.size >= MAX_CONCURRENT) {
            await sock.sendMessage(jid, { text: 'Estoy ocupada descargando otros videos, intenta en un ratito 3:' }, { quoted: msg });
            return;
        }

        activeUsers.add(userId);
        const outputName = `${userId}_${Date.now()}`;

        try {
            await sock.sendMessage(jid, { react: { text: '😸', key: msg.key } }, { quoted: msg });

            const { path: realPath, title } = await downloadVideo(url, outputName, crop, audioOnly, audioOnly && asDocument);

            const sizeBytes = statSync(realPath).size;
            if (sizeBytes > MAX_MB * 1024 * 1024) throw new VideoTooLargeError(sizeBytes);

            const buffer = readFileSync(realPath);
            let content;
            if (audioOnly) {
                content = asDocument
                    ? { document: buffer, mimetype: 'audio/mp3', fileName: documentFileName(title, 'mp3') }
                    : { audio: buffer, mimetype: 'audio/mp4' };
            } else {
                content = asDocument
                    ? { document: buffer, mimetype: 'video/mp4', fileName: documentFileName(title, 'mp4') }
                    : { video: buffer, mimetype: 'video/mp4' };
            }
            await sock.sendMessage(jid, content, { quoted: msg });

        } catch (err) {
            if (err instanceof VideoTooLargeError) {
                const sizeText = err.sizeMB ? ` (el q mandaste pesa ${err.sizeMB.toFixed(1)}MB)` : '';
                await sock.sendMessage(jid, { text: `El video no puede pasar de ${MAX_MB}MB unu${sizeText}` }, { quoted: msg });
                return;
            }
            if (err instanceof NoAudioError) {
                await sock.sendMessage(jid, { text: 'Ese video no tiene audio unu' }, { quoted: msg });
                return;
            }
            if (err instanceof DownloadTimeoutError) {
                await sock.sendMessage(jid, { text: `Tardé demasiado descargando el video y me rendí :p` }, { quoted: msg });
                return;
            }
            if (err instanceof DownloadError && DOWNLOAD_ERROR_TEXTS[err.kind]) {
                console.warn(`savevideo ${err.kind}:`, err.message);
                await sock.sendMessage(jid, { text: DOWNLOAD_ERROR_TEXTS[err.kind] }, { quoted: msg });
                return;
            }
            console.error(err);
            await sock.sendMessage(jid, { text: 'Me tosté descargando el video xd (revisa bien el link)'}, { quoted: msg });
        } finally {
            activeUsers.delete(userId);
            cleanupDownload(outputName);
        }
    }
};
