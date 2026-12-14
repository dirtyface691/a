'use strict';
// Arma el instalador de Windows con NSIS (makensis) usando la versión de package.json.
// Requiere haber corrido antes "npm run build:win". En Windows instale NSIS (https://nsis.sourceforge.io);
// en Linux: apt install nsis.
const { execFileSync } = require('child_process');
const path = require('path');
const { version } = require('../package.json');
execFileSync('makensis', [`-DVERSION=${version}`, path.join(__dirname, 'CajaLuz.nsi')], { stdio: 'inherit' });
