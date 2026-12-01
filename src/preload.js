const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);

contextBridge.exposeInMainWorld('api', {
  getAll: invoke('get-all'),
  updateBook: invoke('update-book'),
  deleteBook: invoke('delete-book'),
  addBook: invoke('add-book'),
  relookupBook: invoke('relookup-book'),
  addIsbn: invoke('add-isbn'),
  searchTitle: invoke('search-title'),
  addCandidate: invoke('add-candidate'),
  addPhoto: invoke('add-photo'),
  acceptInbox: invoke('accept-inbox'),
  acceptAll: invoke('accept-all'),
  rejectInbox: invoke('reject-inbox'),
  updateInbox: invoke('update-inbox'),
  chooseCandidate: invoke('choose-candidate'),
  clearJobs: invoke('clear-jobs'),
  addLocation: invoke('add-location'),
  renameLocation: invoke('rename-location'),
  addField: invoke('add-field'),
  mobileInfo: invoke('mobile-info'),
  resetToken: invoke('reset-token'),
  saveSettings: invoke('save-settings'),
  chooseDataDir: invoke('choose-data-dir'),
  openDataDir: invoke('open-data-dir'),
  exportData: invoke('export'),
  refreshAll: invoke('refresh-all'),
  daily: invoke('daily'),
  seriesCheck: invoke('series-check'),
  seriesAiGroup: invoke('series-ai-group'),
  seriesUpdate: invoke('series-update'),
  seriesOwn: invoke('series-own'),
  setCover: invoke('set-cover'),
  aiClassify: invoke('ai-classify'),
  shelfPhoto: invoke('shelf-photo'),
  shelfAdd: invoke('shelf-add'),
  shelfUpdate: invoke('shelf-update'),
  shelfDelete: invoke('shelf-delete'),
  planMake: invoke('plan-make'),
  planApply: invoke('plan-apply'),
  planAdvice: invoke('plan-advice'),
  onChanged: (fn) => ipcRenderer.on('changed', () => fn()),
  onDetectBarcodes: (fn) => ipcRenderer.on('detect-barcodes', async (_e, { reqId, dataUrl }) => {
    try {
      const codes = await fn(dataUrl);
      ipcRenderer.send(`barcode-result:${reqId}`, { codes });
    } catch (e) {
      ipcRenderer.send(`barcode-result:${reqId}`, { error: e.message || String(e) });
    }
  }),
});
