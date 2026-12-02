import { MongoClient } from 'mongodb';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_PATH = join(__dirname, '..', '..', '.env');

// Loads MONGODB_URI / MONGODB_DB from the .env file in the project root
if (existsSync(ENV_PATH)) process.loadEnvFile(ENV_PATH);

let client = null;
let db = null;

export async function connectDB() {
    if (db) return db;

    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('Missing MONGODB_URI. Copy .env.example to .env and fill it in.');

    const newClient = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
    try {
        await newClient.connect();
        const newDb = newClient.db(process.env.MONGODB_DB || 'sumibot');

        await newDb.collection('users').createIndex({ id: 1 }, { unique: true });
        await newDb.collection('users').createIndex(
            { username: 1 },
            { name: 'username_ci', collation: { locale: 'en', strength: 2 } }
        );
        await newDb.collection('users').dropIndex('username_1').catch(() => {});

        await newDb.collection('predictions').createIndex({ id: 1 }, { unique: true });
        await newDb.collection('predictions').createIndex({ resolved: 1, cancelled: 1, payoutDone: 1 });

        client = newClient;
        db = newDb;
    } catch (err) {
        await newClient.close().catch(() => {});
        throw err;
    }

    console.log(`Connected to MongoDB (${db.databaseName})`);
    return db;
}

export async function connectDBWithRetry({ baseMs = 2000, maxMs = 60000 } = {}) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await connectDB();
        } catch (err) {
            if (!process.env.MONGODB_URI) throw err; // retrying won't fix a missing setting
            const delay = Math.min(baseMs * 2 ** attempt, maxMs);
            console.error(`Could not connect to MongoDB (${err.message}). Retrying in ${Math.round(delay / 1000)}s...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        }
    }
}

export function collection(name) {
    if (!db) throw new Error('Database not connected. Call connectDB() first.');
    return db.collection(name);
}

export async function closeDB() {
    await client?.close();
    client = null;
    db = null;
}
