const { BrowserWindow, dialog, shell } = require('electron');
const { appendFileSync, writeFileSync } = require('node:fs');

const report = process.env.WORKSPACE_TEST_HERDR_REPORT;
const record = event => appendFileSync(report, `${JSON.stringify(event)}\n`);
let prompts = 0;
shell.openExternal = async url => { record({ url }); };
dialog.showMessageBox = async options => {
  record({ ...options, windows: BrowserWindow.getAllWindows().length });
  if (process.env.WORKSPACE_TEST_HERDR_QUIT === '1') return { response: 2 };
  const installPath = process.env.WORKSPACE_TEST_HERDR_INSTALL_FIXTURE;
  if (!installPath) throw new Error('Unexpected Herdr installation prompt.');
  prompts++;
  if (prompts === 1) return { response: 0 };
  if (prompts === 2) {
    writeFileSync(installPath, '#!/bin/sh\n[ "$1" = --version ] || exit 1\nprintf "hc 0.1.21\\n"\n', { mode: 0o700 });
    return { response: 1 };
  }
  throw new Error('Expected startup to proceed after installing the Herdr fixture.');
};

require('../../../out/main/index.js');
