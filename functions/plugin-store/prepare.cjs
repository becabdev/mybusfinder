'use strict';

const { copyFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const output = join(__dirname, 'shared');
mkdirSync(output, { recursive: true });
for (const name of ['network-plugins.js', 'network-plugin-gtfs.js', 'transit.js', 'gtfs-realtime.proto']) {
    copyFileSync(join(__dirname, '..', '..', 'app', name), join(output, name));
}
