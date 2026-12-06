// Code generé par ia, controlé OK Bechir Abidi

// Approximate bounding boxes [south, west, north, east] used to check that a feed's stops lie in the territory it
// is announced for (a coarse sanity check, not a border test). Overseas territories are listed separately.
export const COUNTRY_BOXES = {
    FR: [[41.2, -5.6, 51.2, 9.7]], MC: [[43.72, 7.40, 43.76, 7.44]], CH: [[45.8, 5.9, 47.9, 10.6]], BE: [[49.4, 2.5, 51.6, 6.5]],
    LU: [[49.4, 5.7, 50.2, 6.6]], DE: [[47.2, 5.8, 55.1, 15.1]], IT: [[35.4, 6.6, 47.1, 18.6]], ES: [[27.6, -18.2, 43.8, 4.4]],
    PT: [[32.6, -31.3, 42.2, -6.1]], NL: [[50.7, 3.3, 53.6, 7.3]], AT: [[46.3, 9.5, 49.1, 17.2]], GB: [[49.8, -8.7, 60.9, 1.8]],
    IE: [[51.4, -10.7, 55.4, -5.9]], DK: [[54.5, 8.0, 57.8, 15.2]], SE: [[55.3, 10.9, 69.1, 24.2]], NO: [[57.9, 4.5, 71.2, 31.2]],
    FI: [[59.7, 20.5, 70.1, 31.6]], PL: [[49.0, 14.1, 54.9, 24.2]], CZ: [[48.5, 12.0, 51.1, 18.9]], SK: [[47.7, 16.8, 49.6, 22.6]],
    HU: [[45.7, 16.1, 48.6, 22.9]], SI: [[45.4, 13.3, 46.9, 16.6]], HR: [[42.3, 13.4, 46.6, 19.5]], EE: [[57.5, 21.7, 59.7, 28.2]],
    LV: [[55.6, 20.9, 58.1, 28.3]], LT: [[53.9, 20.9, 56.5, 26.9]], RO: [[43.6, 20.2, 48.3, 29.7]], BG: [[41.2, 22.3, 44.2, 28.7]],
    GR: [[34.8, 19.3, 41.8, 29.7]], MT: [[35.8, 14.1, 36.1, 14.6]], CY: [[34.5, 32.2, 35.7, 34.6]], IS: [[63.2, -24.6, 66.6, -13.4]],
    LI: [[47.0, 9.4, 47.3, 9.7]], AD: [[42.4, 1.4, 42.7, 1.8]], SM: [[43.89, 12.40, 43.99, 12.52]], RS: [[42.2, 18.8, 46.2, 23.0]],
    BA: [[42.5, 15.7, 45.3, 19.7]], ME: [[41.8, 18.4, 43.6, 20.4]], MK: [[40.8, 20.4, 42.4, 23.1]], AL: [[39.6, 19.2, 42.7, 21.1]],
    // French overseas departments and collectivities (data published on transport.data.gouv.fr).
    GP: [[15.8, -61.9, 16.6, -61.0]], MQ: [[14.3, -61.3, 14.9, -60.8]], GF: [[2.1, -54.7, 5.8, -51.6]], RE: [[-21.4, 55.2, -20.8, 55.9]],
    YT: [[-13.1, 45.0, -12.6, 45.3]], PM: [[46.7, -56.5, 47.2, -56.1]], NC: [[-22.8, 163.5, -19.5, 168.2]], PF: [[-28.0, -155.0, -7.8, -134.0]],
    BL: [[17.85, -62.95, 17.97, -62.78]], MF: [[18.0, -63.2, 18.15, -62.95]], WF: [[-14.4, -178.3, -13.2, -176.1]]
};

// French overseas territories carried by the national access point under the FR country code.
export const FRANCE_OVERSEAS = ['GP', 'MQ', 'GF', 'RE', 'YT', 'PM', 'NC', 'PF', 'BL', 'MF', 'WF'];

export const COUNTRY_NAMES = {
    FR: 'France', MC: 'Monaco', CH: 'Suisse', BE: 'Belgique', LU: 'Luxembourg', DE: 'Allemagne', IT: 'Italie', ES: 'Espagne',
    PT: 'Portugal', NL: 'Pays-Bas', AT: 'Autriche', GB: 'Royaume-Uni', IE: 'Irlande', DK: 'Danemark', SE: 'Suède', NO: 'Norvège',
    FI: 'Finlande', PL: 'Pologne', CZ: 'Tchéquie', SK: 'Slovaquie', HU: 'Hongrie', SI: 'Slovénie', HR: 'Croatie', EE: 'Estonie',
    LV: 'Lettonie', LT: 'Lituanie', RO: 'Roumanie', BG: 'Bulgarie', GR: 'Grèce', MT: 'Malte', CY: 'Chypre', IS: 'Islande',
    LI: 'Liechtenstein', AD: 'Andorre', SM: 'Saint-Marin', RS: 'Serbie', BA: 'Bosnie-Herzégovine', ME: 'Monténégro',
    MK: 'Macédoine du Nord', AL: 'Albanie'
};

export const EUROPE = Object.keys(COUNTRY_NAMES);

// Priority order requested for the European extension (others follow alphabetically).
export const PRIORITY = ['FR', 'CH', 'BE', 'LU', 'DE', 'IT', 'ES', 'PT', 'NL', 'AT', 'GB', 'IE', 'DK', 'SE', 'NO', 'FI', 'PL', 'CZ'];

const inside = ([lat, lon], [south, west, north, east], margin = 0.3) =>
    lat >= south - margin && lat <= north + margin && lon >= west - margin && lon <= east + margin;

// Country (or French overseas territory) whose box contains a point; null when none does.
export function countryAt(point) {
    for (const [code, boxes] of Object.entries(COUNTRY_BOXES)) {
        if (code === 'FR' || code === 'MC') continue;
        if (boxes.some(box => inside(point, box, 0))) {
            if (['CH', 'BE', 'LU', 'DE', 'IT', 'ES', 'AD'].includes(code) && inside(point, COUNTRY_BOXES.FR[0], 0)) continue;
            return code;
        }
    }
    return inside(point, COUNTRY_BOXES.FR[0], 0) ? 'FR' : null;
}

export function inTerritory(point, country) {
    const codes = country === 'FR' ? ['FR', 'MC', ...FRANCE_OVERSEAS] : [country];
    return codes.some(code => (COUNTRY_BOXES[code] || []).some(box => inside(point, box)));
}
