// Code generé par ia, controlé OK Bechir Abidi

// Data licences. The software licence of My Bus Finder (MIT) says nothing about the data: every source keeps its own
// licence, and only sources whose terms are known and allow reuse are integrated automatically.
//
// `ok`: reuse and redistribution allowed (attribution kept). `conditional`: reuse allowed with specific obligations,
// documented in the report. `unknown` / `restricted`: never integrated automatically.
const KNOWN = [
    { id: 'etalab-2.0', name: 'Licence Ouverte 2.0 (Etalab)', url: 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/', policy: 'ok',
        match: [/^lov2$/, /^fr-lo$/, /etalab-2\.0/, /licence-ouverte/i] },
    { id: 'ODbL-1.0', name: 'Open Database License (ODbL) 1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/', policy: 'conditional',
        obligations: 'Attribution ; partage à l’identique d’une base de données dérivée diffusée publiquement.',
        match: [/^odc-odbl$/, /opendatacommons\.org\/licenses\/odbl/, /spdx\.org\/licenses\/ODbL/] },
    { id: 'licence-mobilites', name: 'Licence Mobilités', url: 'https://wiki.lafabriquedesmobilites.fr/wiki/Licence_Mobilit%C3%A9s', policy: 'conditional',
        obligations: 'Attribution ; réciprocité des données issues de la réutilisation (voir les termes de la licence).', match: [/^mobility-licence$/] },
    { id: 'CC-BY-4.0', name: 'Creative Commons BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', policy: 'ok',
        match: [/creativecommons\.org\/licenses\/by\/4\.0/, /opendefinition\.org\/licenses\/cc-by/, /data\.gov\.ie\/licence/] },
    { id: 'CC0-1.0', name: 'Creative Commons Zero 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/', policy: 'ok',
        match: [/creativecommons\.org\/publicdomain\/zero\/1\.0/] },
    { id: 'OGL-UK-3.0', name: 'Open Government Licence v3.0', url: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/', policy: 'ok',
        match: [/nationalarchives\.gov\.uk\/doc\/open-government-licence\/version\/3/] },
    { id: 'DL-DE-BY-2.0', name: 'Datenlizenz Deutschland – Namensnennung 2.0', url: 'https://www.govdata.de/dl-de/by-2-0', policy: 'ok',
        match: [/govdata\.de\/dl-de\/by-2-0/] },
    { id: 'NLOD-2.0', name: 'Norwegian Licence for Open Government Data 2.0', url: 'https://data.norge.no/nlod/en/2.0', policy: 'ok',
        match: [/data\.norge\.no\/nlod/] },
    { id: 'CDLA-Permissive-2.0', name: 'Community Data License Agreement – Permissive 2.0', url: 'https://cdla.dev/permissive-2-0/', policy: 'ok',
        match: [/cdla\.dev\/permissive-2-0/] }
];

export function normalizeLicense(value, overrides = {}) {
    const raw = String(value || '').trim();
    if (!raw || raw === 'notspecified') return { id: null, raw, policy: 'unknown', name: 'Licence non précisée' };
    if (overrides[raw]) return { raw, ...overrides[raw] };
    for (const license of KNOWN) {
        if (license.match.some(pattern => pattern.test(raw))) {
            const { match, ...rest } = license;
            return { ...rest, raw };
        }
    }
    return { id: null, raw, policy: 'unknown', name: 'Conditions à vérifier (' + raw.slice(0, 120) + ')' };
}

export const integrable = license => license.policy === 'ok' || license.policy === 'conditional';
