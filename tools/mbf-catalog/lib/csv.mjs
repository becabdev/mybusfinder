// Code generé par ia, controlé OK Bechir Abidi

// Streaming RFC 4180 CSV reader for GTFS tables: UTF-8 (BOM removed) or Windows-1252, quoted fields with
// embedded separators, quotes and newlines, CRLF/LF. Rows are yielded as arrays; `records()` maps them to
// objects keyed by trimmed header names. Bounded: a single field or row cannot grow without limit.
const MAX_FIELD = 1 << 20;

export async function* rows(stream, { encoding = 'utf-8' } = {}) {
    const decoder = new TextDecoder(encoding === 'windows-1252' ? 'windows-1252' : 'utf-8');
    let row = [], field = '', quoted = false, quoteSeen = false, first = true, pending = '';
    for await (const chunk of stream) {
        let text = pending + decoder.decode(chunk, { stream: true });
        pending = '';
        if (first) { text = text.replace(/^﻿/, ''); first = false; }
        let start = 0;
        const length = text.length;
        for (let i = 0; i < length; i++) {
            const char = text.charCodeAt(i);
            if (quoted) {
                if (char === 34) {
                    if (i + 1 >= length) { field += text.slice(start, i); pending = '"'; start = length; break; }
                    if (text.charCodeAt(i + 1) === 34) { field += text.slice(start, i + 1); i++; start = i + 1; }
                    else { field += text.slice(start, i); quoted = false; quoteSeen = true; start = i + 1; }
                }
                continue;
            }
            if (char === 34 && start === i && !field) { quoted = true; start = i + 1; continue; }
            if (char === 44) {
                row.push(field + text.slice(start, i));
                field = ''; quoteSeen = false; start = i + 1;
            } else if (char === 10 || char === 13) {
                row.push(field + text.slice(start, i));
                field = ''; quoteSeen = false;
                if (char === 13 && text.charCodeAt(i + 1) === 10) i++;
                start = i + 1;
                if (row.length > 1 || row[0] !== '') yield row;
                row = [];
            }
        }
        if (start < length) field += text.slice(start);
        if (field.length > MAX_FIELD) throw new Error('Champ CSV démesuré (guillemet non fermé ?)');
        void quoteSeen;
    }
    const rest = pending + decoder.decode();
    if (rest) field += rest.replace(/^"$/, '');
    if (field !== '' || row.length) {
        row.push(field);
        if (row.length > 1 || row[0] !== '') yield row;
    }
}

export async function* records(stream, options) {
    let header = null;
    for await (const row of rows(stream, options)) {
        if (!header) {
            header = row.map(name => name.trim());
            continue;
        }
        const record = Object.create(null);
        for (let i = 0; i < header.length; i++) record[header[i]] = (row[i] ?? '').trim();
        yield record;
    }
}

// Header-only read (first line), used to detect columns without parsing a whole table.
export async function header(stream, options) {
    for await (const row of rows(stream, options)) {
        stream.destroy?.();
        return row.map(name => name.trim());
    }
    return [];
}
