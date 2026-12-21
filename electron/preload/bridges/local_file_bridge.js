const { CHANNELS } = require("../../shared/channels");

// window.localFileAPI — a local file a room message links to (#484). Each call
// sends exactly { path }; Main resolves it, opens only document and media
// types and reveals everything else (services/runtime/local_file_open.js).
const createLocalFileBridge = (ipcRenderer) => {
  if (!ipcRenderer) {
    throw new Error("createLocalFileBridge: ipcRenderer is required");
  }
  return {
    openLocalFile: (path = "") =>
      ipcRenderer.invoke(CHANNELS.LOCAL_FILE.OPEN, { path }),
    showLocalFileInFolder: (path = "") =>
      ipcRenderer.invoke(CHANNELS.LOCAL_FILE.SHOW_IN_FOLDER, { path }),
  };
};

module.exports = { createLocalFileBridge };
