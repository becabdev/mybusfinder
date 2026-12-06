// Code generé par ia, controlé OK Bechir Abidi


// Defensive ZIP reader for GTFS archives (no dependency).
//
// Reads the central directory (ZIP64 included), refuses encrypted entries, unsupported methods, unsafe names
// (absolute paths, "..", backslashes: no Zip Slip is possible since nothing is ever extracted to a path built
// from an entry name) and bounds the expanded size of every entry and of the whole archive (zip bombs).
import { promises as fs, createReadStream } from 'node:fs';
import zlib from 'node:zlib';
import { Transform, Readable } from 'node:stream';

export class ZipError extends Error {}

const MAX_ENTRIES = 5000;

async function readAt(handle, position, length) {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    return buffer.subarray(0, bytesRead);
}

export async function openZip(file, { maxEntrySize = 4 * 1024 ** 3, maxTotalSize = 8 * 1024 ** 3 } = {}) {
    const handle = await fs.open(file, 'r');
    try {
        const { size } = await handle.stat();
        if (size < 22) throw new ZipError('Archive vide ou tronquée');
        const tailLength = Math.min(size, 65557);
        const tail = await readAt(handle, size - tailLength, tailLength);
        let end = -1;
        for (let i = tail.length - 22; i >= 0; i--) {
            if (tail.readUInt32LE(i) === 0x06054b50) { end = i; break; }
        }
        if (end < 0) throw new ZipError('Ce fichier n’est pas une archive ZIP');
        let count = tail.readUInt16LE(end + 10);
        let directorySize = tail.readUInt32LE(end + 12);
        let directoryOffset = tail.readUInt32LE(end + 16);
        if (count === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
            // ZIP64 end of central directory locator, just before the classic record.
            const locator = end - 20;
            if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new ZipError('ZIP64 incomplet');
            const recordOffset = Number(tail.readBigUInt64LE(locator + 8));
            const record = await readAt(handle, recordOffset, 56);
            if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipError('ZIP64 invalide');
            count = Number(record.readBigUInt64LE(32));
            directorySize = Number(record.readBigUInt64LE(40));
            directoryOffset = Number(record.readBigUInt64LE(48));
        }
        if (count > MAX_ENTRIES) throw new ZipError('Trop d’entrées dans l’archive');
        if (directoryOffset + directorySize > size) throw new ZipError('Répertoire central hors de l’archive');
        const directory = await readAt(handle, directoryOffset, directorySize);
        const entries = new Map();
        let offset = 0, total = 0;
        for (let i = 0; i < count; i++) {
            if (offset + 46 > directory.length || directory.readUInt32LE(offset) !== 0x02014b50) throw new ZipError('Répertoire central invalide');
            const crc = directory.readUInt32LE(offset + 16);
            const flags = directory.readUInt16LE(offset + 8);
            const method = directory.readUInt16LE(offset + 10);
            let compressed = directory.readUInt32LE(offset + 20);
            let uncompressed = directory.readUInt32LE(offset + 24);
            const nameLength = directory.readUInt16LE(offset + 28);
            const extraLength = directory.readUInt16LE(offset + 30);
            const commentLength = directory.readUInt16LE(offset + 32);
            let local = directory.readUInt32LE(offset + 42);
            const nameBytes = directory.subarray(offset + 46, offset + 46 + nameLength);
            const name = (flags & 0x800) ? nameBytes.toString('utf8') : nameBytes.toString('latin1');
            const extra = directory.subarray(offset + 46 + nameLength, offset + 46 + nameLength + extraLength);
            for (let position = 0; position + 4 <= extra.length;) {
                const id = extra.readUInt16LE(position), length = extra.readUInt16LE(position + 2);
                if (id === 0x0001) {
                    let cursor = position + 4;
                    if (uncompressed === 0xffffffff) { uncompressed = Number(extra.readBigUInt64LE(cursor)); cursor += 8; }
                    if (compressed === 0xffffffff) { compressed = Number(extra.readBigUInt64LE(cursor)); cursor += 8; }
                    if (local === 0xffffffff) { local = Number(extra.readBigUInt64LE(cursor)); }
                }
                position += 4 + length;
            }
            offset += 46 + nameLength + extraLength + commentLength;
            if (name.endsWith('/')) continue;
            if (name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some(part => part === '..')) {
                throw new ZipError('Nom d’entrée dangereux : ' + name.slice(0, 80));
            }
            if (flags & 0x1) throw new ZipError('Archive chiffrée');
            if (![0, 8].includes(method)) throw new ZipError('Méthode de compression non prise en charge (' + method + ')');
            if (uncompressed > maxEntrySize) throw new ZipError(name + ' : fichier décompressé trop volumineux');
            total += uncompressed;
            if (total > maxTotalSize) throw new ZipError('Archive décompressée trop volumineuse');
            if (entries.has(name)) throw new ZipError('Entrée en double : ' + name.slice(0, 80));
            entries.set(name, { name, method, compressed, uncompressed, local, crc });
        }
        return {
            file, size, entries, totalUncompressed: total,
            has: name => entries.has(name),
            names: () => [...entries.keys()],
            async stream(name) {
                const entry = entries.get(name);
                if (!entry) throw new ZipError(name + ' absent');
                const header = await readAt(handle, entry.local, 30);
                if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50) throw new ZipError('En-tête local invalide');
                const start = entry.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
                if (start + entry.compressed > size) throw new ZipError('Entrée hors de l’archive');
                if (!entry.compressed) return Readable.from([]);
                const raw = createReadStream(file, { start, end: start + entry.compressed - 1, highWaterMark: 1 << 20 });
                let produced = 0;
                // The declared size bounds the output: an entry cannot expand beyond what the directory announced.
                const guard = new Transform({
                    transform(chunk, encoding, callback) {
                        produced += chunk.length;
                        if (produced > entry.uncompressed) return callback(new ZipError(name + ' : taille décompressée incohérente'));
                        callback(null, chunk);
                    }
                });
                if (entry.method === 0) return raw.pipe(guard);
                const inflate = zlib.createInflateRaw({ chunkSize: 1 << 18 });
                raw.on('error', error => inflate.destroy(error));
                inflate.on('error', error => guard.destroy(error));
                return raw.pipe(inflate).pipe(guard);
            },
            close: () => handle.close()
        };
    } catch (error) {
        await handle.close();
        throw error;
    }
}
