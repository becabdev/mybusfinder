// Code generé par ia, controlé OK Bechir Abidi

// Small shared helpers of the catalogue tool (no dependency).
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function sha1(value) { return createHash('sha1').update(value).digest('hex'); }
export function sha256(value) { return createHash('sha256').update(value).digest('hex'); }

// Atomic write: a reader never sees a partial file (write to a sibling temporary file, then rename).
export async function atomicWrite(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temporary = file + '.' + randomBytes(6).toString('hex') + '.tmp';
    try {
        await fs.writeFile(temporary, data);
        await fs.rename(temporary, file);
    } catch (error) {
        await fs.rm(temporary, { force: true });
        throw error;
    }
}

export async function readJSON(file, fallback = null) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) {
        if (error.code === 'ENOENT') return fallback;
        throw new Error(file + ' : ' + error.message);
    }
}

export const writeJSON = (file, value) => atomicWrite(file, JSON.stringify(value, null, 2) + '\n');

// ASCII slug used for stable identifiers ("Réseau d’Azur" → "reseau-d-azur").
export function slugify(value, max = 40) {
    const slug = String(value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .toLowerCase().replace(/ß/g, 'ss').replace(/[æ]/g, 'ae').replace(/[œ]/g, 'oe').replace(/[ø]/g, 'o').replace(/[ł]/g, 'l')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return slug.slice(0, max).replace(/-+$/, '');
}

// Accent and case insensitive comparison key for names.
export function nameKey(value) {
    return String(value ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/\b(reseau|network|transports?|bus|urbain|de|du|des|la|le|les|l|d|et|gtfs|rt)\b/g, ' ')
        .replace(/[^a-z0-9]+/g, ' ').trim();
}

// Promise pool with a fixed concurrency.
export function limiter(concurrency) {
    let active = 0;
    const queue = [];
    const next = () => {
        if (active >= concurrency || !queue.length) return;
        active++;
        const { task, resolve, reject } = queue.shift();
        Promise.resolve().then(task).then(resolve, reject).finally(() => { active--; next(); });
    };
    return task => new Promise((resolve, reject) => { queue.push({ task, resolve, reject }); next(); });
}

export function todayKey(date = new Date(), timeZone = 'Europe/Paris') {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = type => parts.find(part => part.type === type).value;
    return get('year') + get('month') + get('day');
}

export function isTimeZone(zone) {
    if (typeof zone !== 'string' || !/^[A-Za-z0-9_+/-]{1,64}$/.test(zone)) return false;
    try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; }
}

export function round(value, digits = 5) {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

export function log(...args) {
    if (!process.env.MBF_QUIET) console.error(new Date().toISOString().slice(11, 19), ...args);
}
