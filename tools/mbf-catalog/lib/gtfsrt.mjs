// Code generé par ia, controlé OK Bechir Abidi

// Minimal GTFS-Realtime (protobuf) codec: decodes the fields My Bus Finder uses and encodes vehicle positions.
// Every read is bounds-checked; an invalid message raises an error instead of returning partial garbage.
export class ProtoError extends Error {}

class Reader {
    constructor(buffer, start = 0, end = buffer.length) { this.b = buffer; this.p = start; this.end = end; }
    get done() { return this.p >= this.end; }
    varint() {
        let result = 0n, shift = 0n;
        for (let i = 0; i < 10; i++) {
            if (this.p >= this.end) throw new ProtoError('Varint tronqué');
            const byte = this.b[this.p++];
            result |= BigInt(byte & 0x7f) << shift;
            if (!(byte & 0x80)) return result;
            shift += 7n;
        }
        throw new ProtoError('Varint invalide');
    }
    int() { return Number(BigInt.asIntN(64, this.varint())); }
    uint() { return Number(this.varint()); }
    tag() { const value = this.uint(); return [value >>> 3, value & 7]; }
    bytes() {
        const length = this.uint();
        if (length < 0 || this.p + length > this.end) throw new ProtoError('Champ tronqué');
        const start = this.p;
        this.p += length;
        return [start, this.p];
    }
    string() { const [start, end] = this.bytes(); return this.b.toString('utf8', start, end); }
    sub() { const [start, end] = this.bytes(); return new Reader(this.b, start, end); }
    float() { if (this.p + 4 > this.end) throw new ProtoError('Float tronqué'); const v = this.b.readFloatLE(this.p); this.p += 4; return v; }
    double() { if (this.p + 8 > this.end) throw new ProtoError('Double tronqué'); const v = this.b.readDoubleLE(this.p); this.p += 8; return v; }
    skip(wire) {
        switch (wire) {
            case 0: this.varint(); break;
            case 1: this.p += 8; break;
            case 2: this.bytes(); break;
            case 5: this.p += 4; break;
            default: throw new ProtoError('Type de champ inconnu ' + wire);
        }
        if (this.p > this.end) throw new ProtoError('Message tronqué');
    }
}

function each(reader, handlers) {
    while (!reader.done) {
        const [field, wire] = reader.tag();
        const handler = handlers[field];
        if (handler && handler.wire === wire) handler.read(reader);
        else reader.skip(wire);
    }
}
const S = (target, key) => ({ wire: 2, read: r => { target[key] = r.string(); } });
const U = (target, key) => ({ wire: 0, read: r => { target[key] = r.uint(); } });
const I = (target, key) => ({ wire: 0, read: r => { target[key] = r.int(); } });

function trip(reader) {
    const value = {};
    each(reader, { 1: S(value, 'tripId'), 2: S(value, 'startTime'), 3: S(value, 'startDate'), 4: U(value, 'scheduleRelationship'),
        5: S(value, 'routeId'), 6: U(value, 'directionId') });
    return value;
}
function vehicleDescriptor(reader) {
    const value = {};
    each(reader, { 1: S(value, 'id'), 2: S(value, 'label'), 3: S(value, 'licensePlate') });
    return value;
}
function event(reader) {
    const value = {};
    each(reader, { 1: I(value, 'delay'), 2: I(value, 'time'), 3: I(value, 'uncertainty') });
    return value;
}

function tripUpdate(reader) {
    const value = { stopTimeUpdates: [] };
    each(reader, {
        1: { wire: 2, read: r => { value.trip = trip(r.sub()); } },
        2: { wire: 2, read: r => {
            const stop = {};
            each(r.sub(), { 1: U(stop, 'stopSequence'), 4: S(stop, 'stopId'), 5: U(stop, 'scheduleRelationship'),
                2: { wire: 2, read: x => { stop.arrival = event(x.sub()); } }, 3: { wire: 2, read: x => { stop.departure = event(x.sub()); } } });
            value.stopTimeUpdates.push(stop);
        } },
        3: { wire: 2, read: r => { value.vehicle = vehicleDescriptor(r.sub()); } },
        4: U(value, 'timestamp'), 5: I(value, 'delay')
    });
    return value;
}

function vehiclePosition(reader) {
    const value = {};
    each(reader, {
        1: { wire: 2, read: r => { value.trip = trip(r.sub()); } },
        2: { wire: 2, read: r => {
            const position = {};
            each(r.sub(), { 1: { wire: 5, read: x => { position.latitude = x.float(); } }, 2: { wire: 5, read: x => { position.longitude = x.float(); } },
                3: { wire: 5, read: x => { position.bearing = x.float(); } }, 4: { wire: 1, read: x => { position.odometer = x.double(); } },
                5: { wire: 5, read: x => { position.speed = x.float(); } } });
            value.position = position;
        } },
        3: U(value, 'currentStopSequence'), 4: U(value, 'currentStatus'), 5: U(value, 'timestamp'), 7: S(value, 'stopId'),
        8: { wire: 2, read: r => { value.vehicle = vehicleDescriptor(r.sub()); } }
    });
    return value;
}

function translated(reader) {
    const texts = [];
    each(reader, { 1: { wire: 2, read: r => { const item = {}; each(r.sub(), { 1: S(item, 'text'), 2: S(item, 'language') }); texts.push(item); } } });
    return texts;
}

function alert(reader) {
    const value = { activePeriods: [], informedEntities: [] };
    each(reader, {
        1: { wire: 2, read: r => { const period = {}; each(r.sub(), { 1: U(period, 'start'), 2: U(period, 'end') }); value.activePeriods.push(period); } },
        5: { wire: 2, read: r => {
            const selector = {};
            each(r.sub(), { 1: S(selector, 'agencyId'), 2: S(selector, 'routeId'), 3: I(selector, 'routeType'), 5: S(selector, 'stopId'),
                4: { wire: 2, read: x => { selector.trip = trip(x.sub()); } } });
            value.informedEntities.push(selector);
        } },
        6: U(value, 'cause'), 7: U(value, 'effect'),
        10: { wire: 2, read: r => { value.headerText = translated(r.sub()); } },
        11: { wire: 2, read: r => { value.descriptionText = translated(r.sub()); } }
    });
    return value;
}

export function decodeFeed(input) {
    const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
    if (!buffer.length) throw new ProtoError('Flux vide (0 octet)');
    const reader = new Reader(buffer);
    const feed = { header: {}, entities: [] };
    let sawHeader = false;
    each(reader, {
        1: { wire: 2, read: r => {
            sawHeader = true;
            each(r.sub(), { 1: S(feed.header, 'version'), 2: U(feed.header, 'incrementality'), 3: U(feed.header, 'timestamp') });
        } },
        2: { wire: 2, read: r => {
            const entity = {};
            each(r.sub(), {
                1: S(entity, 'id'), 2: { wire: 0, read: x => { entity.isDeleted = !!x.uint(); } },
                3: { wire: 2, read: x => { entity.tripUpdate = tripUpdate(x.sub()); } },
                4: { wire: 2, read: x => { entity.vehicle = vehiclePosition(x.sub()); } },
                5: { wire: 2, read: x => { entity.alert = alert(x.sub()); } }
            });
            feed.entities.push(entity);
        } }
    });
    if (!sawHeader || !feed.header.version) throw new ProtoError('En-tête GTFS-RT absent (contenu non protobuf ?)');
    return feed;
}

// ------------------------------------------------------------------ Encoder (vehicle positions)

class Writer {
    constructor() { this.parts = []; }
    varint(value) {
        let v = BigInt.asUintN(64, BigInt(value));
        const bytes = [];
        do { let byte = Number(v & 0x7fn); v >>= 7n; if (v) byte |= 0x80; bytes.push(byte); } while (v);
        this.parts.push(Buffer.from(bytes));
    }
    tag(field, wire) { this.varint((field << 3) | wire); }
    uint(field, value) { if (value == null) return; this.tag(field, 0); this.varint(Math.round(value)); }
    string(field, value) { if (value == null || value === '') return; const b = Buffer.from(String(value), 'utf8'); this.tag(field, 2); this.varint(b.length); this.parts.push(b); }
    float(field, value) { if (value == null || !Number.isFinite(value)) return; this.tag(field, 5); const b = Buffer.alloc(4); b.writeFloatLE(value); this.parts.push(b); }
    message(field, build) { const w = new Writer(); build(w); const b = w.finish(); this.tag(field, 2); this.varint(b.length); this.parts.push(b); }
    finish() { return Buffer.concat(this.parts); }
}

export function encodeVehiclePositions({ timestamp, vehicles }) {
    const w = new Writer();
    w.message(1, h => { h.string(1, '2.0'); h.uint(2, 0); h.uint(3, timestamp); });
    for (const vehicle of vehicles) {
        w.message(2, e => {
            e.string(1, vehicle.entityId);
            e.message(4, v => {
                if (vehicle.trip) v.message(1, t => {
                    t.string(1, vehicle.trip.tripId); t.string(2, vehicle.trip.startTime); t.string(3, vehicle.trip.startDate);
                    t.uint(4, vehicle.trip.scheduleRelationship); t.string(5, vehicle.trip.routeId); t.uint(6, vehicle.trip.directionId);
                });
                v.message(2, p => { p.float(1, vehicle.latitude); p.float(2, vehicle.longitude); p.float(3, vehicle.bearing); });
                v.uint(3, vehicle.currentStopSequence);
                v.uint(4, vehicle.currentStatus);
                v.uint(5, vehicle.timestamp);
                v.string(7, vehicle.stopId);
                if (vehicle.vehicle) v.message(8, d => { d.string(1, vehicle.vehicle.id); d.string(2, vehicle.vehicle.label); });
            });
        });
    }
    return w.finish();
}

export function entityKinds(feed) {
    const kinds = { tripUpdates: 0, vehicles: 0, alerts: 0 };
    for (const entity of feed.entities) {
        if (entity.tripUpdate) kinds.tripUpdates++;
        if (entity.vehicle) kinds.vehicles++;
        if (entity.alert) kinds.alerts++;
    }
    return kinds;
}
