// The bridge between the screens and the main process. Screens can only call
// the functions listed here (no direct file or network access).

const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('sz', {
  state: () => call('state:get'),
  data: () => call('data:get'),
  board: () => call('board:get'),
  openBoard: () => call('board:open'),
  closeBoard: () => call('board:close'),
  sync: opts => call('sync:run', opts),
  testShipStation: keys => call('ss:test', keys),
  testShopify: keys => call('shopify:test', keys),
  saveConnections: c => call('connections:save', c),
  savePeople: people => call('people:save', people),
  addPeopleFromLogins: () => call('people:addFromLogins'),
  excuseDay: (personId, day, reason, note) => call('excuse:set', { personId, day, reason, note }),
  saveEmail: (connection, schedule) => call('email:save', { connection, schedule }),
  testEmail: (connection, to) => call('email:test', { connection, to }),
  previewEmail: (personId, kind) => call('email:preview', { personId, kind }),
  sendReportsNow: kind => call('email:sendNow', kind),
  setBackground: patch => call('app:setBackground', patch),
  supportReport: () => call('support:report'),
  installUpdate: () => call('update:install'),
  ignoreUser: userId => call('people:ignoreUser', userId),
  saveSettings: patch => call('settings:save', patch),
  saveReview: (key, decision) => call('review:save', { key, decision }),
  addMistake: m => call('mistake:add', m),
  deleteMistake: id => call('mistake:delete', id),
  setShare: on => call('share:set', on),
  exportSetup: passphrase => call('setup:export', passphrase),
  pickSetupFile: () => call('setup:pick'),
  importSetup: (filePath, passphrase) => call('setup:import', { filePath, passphrase }),
  saveReport: kind => call('report:save', kind),
  suggestTargets: () => call('targets:suggest'),
  checkUpdate: () => call('update:check'),
  open: url => call('open:external', url),
  erase: () => call('app:erase'),
  onProgress: fn => ipcRenderer.on('sync:progress', (_e, p) => fn(p)),
  onDataChanged: fn => ipcRenderer.on('data:changed', () => fn()),
});
