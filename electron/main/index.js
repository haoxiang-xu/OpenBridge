const {
  app,
  BrowserWindow,
  ipcMain,
  webContents,
  nativeTheme,
  shell,
  net: electronNet,
  systemPreferences,
  utilityProcess,
} = require("electron");
const path = require("path");
const fs = require("fs");
const http = require("http");
const sqlite = require("node:sqlite");

const { createMainWindowService } = require("./window/main_window");
const { createUpdateService } = require("./services/update/service");
const {
  createSettingsStorageService,
} = require("./services/settings_storage/service");
const {
  createSettingsQuitCoordinator,
} = require("./services/settings_storage/quit_coordinator");
const { createRoomService } = require("./services/room/service");
const { registerRoomHandlers } = require("./services/room/register_handlers");
const { createVoiceService } = require("./services/voice/service");
const { registerVoiceHandlers } = require("./services/voice/register_handlers");
const { CHANNELS } = require("../shared/channels");
const { registerIpcHandlers } = require("./ipc/register_handlers");
const { createLocalFileOpener } = require("./services/runtime/local_file_open");

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch (error) {
  console.warn(
    "[updater] electron-updater is not installed; in-app updates are disabled.",
    error?.message || error,
  );
}

// Unpackaged runs: Electron caches the dev server's bundle across reloads,
// which shows up as "rebuilt, reloaded, still running the old code".
if (!app.isPackaged) {
  app.commandLine.appendSwitch("disable-http-cache");
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  const windowService = createMainWindowService({
    app,
    BrowserWindow,
    shell,
    fs,
    path,
    nativeTheme,
  });

  // settings.db: theme, appearance and the other app preferences.
  const settingsStorageService = createSettingsStorageService({
    app,
    fs,
    path,
    sqlite,
  });

  // Rooms: rooms.db plus the loopback Agent Bridge that agents connect to.
  const roomService = createRoomService({ app, fs, path, sqlite, http });
  registerRoomHandlers({ ipcMain, roomService });

  // Local voice input: SenseVoice in a utilityProcess, model downloaded on
  // first use. Only the main window's top frame may call it.
  const voiceService = createVoiceService({
    app,
    utilityProcess,
    // Chromium's network stack, so the system proxy applies to the download.
    fetchImpl: (url) => electronNet.fetch(url),
    systemPreferences,
    emitInstallProgress: (progress) => {
      const window = windowService.getMainWindow();
      if (window && !window.isDestroyed()) {
        window.webContents.send(CHANNELS.VOICE.INSTALL_PROGRESS, progress);
      }
    },
  });
  registerVoiceHandlers({
    ipcMain,
    voiceService,
    isTrustedSender: (event) => {
      const window = windowService.getMainWindow();
      return Boolean(
        window &&
          event.sender === window.webContents &&
          event.senderFrame === window.webContents.mainFrame,
      );
    },
  });

  const updateService = createUpdateService({
    app,
    webContents,
    autoUpdater,
    fs,
    path,
  });

  registerIpcHandlers({
    ipcMain,
    app,
    services: {
      windowService,
      updateService,
      settingsStorageService,
      localFileService: createLocalFileOpener({ app, shell, fs, path }),
    },
  });

  const settingsQuitCoordinator = createSettingsQuitCoordinator({
    app,
    ipcMain,
    getMainWindow: windowService.getMainWindow,
    getWindowCount: () => BrowserWindow.getAllWindows().length,
  });
  settingsQuitCoordinator.start();

  app.on("will-quit", () => {
    settingsQuitCoordinator.dispose({ abortRenderer: false });
    roomService.close();
    voiceService.stop();
    settingsStorageService.close();
  });

  app.on("second-instance", () => {
    const existingMainWindow = windowService.getMainWindow();
    if (existingMainWindow && !existingMainWindow.isDestroyed()) {
      windowService.focusMainWindow();
      return;
    }
    windowService.createMainWindow();
  });

  app.whenReady().then(async () => {
    // Must complete before the window exists: the renderer reads its settings
    // synchronously at boot. init() never throws; a broken settings.db puts
    // the service in degraded mode and leaves the file in place.
    await settingsStorageService.init();
    // A broken rooms.db disables rooms only.
    await roomService.init();

    if (process.platform === "darwin" && app.dock) {
      const dockIconPath = windowService.getPublicAssetPath("logo512.png");
      try {
        const { nativeImage } = require("electron");
        const icon = nativeImage.createFromPath(dockIconPath);
        if (!icon.isEmpty()) {
          app.dock.setIcon(icon);
        }
      } catch {
        // Silently ignore if icon cannot be loaded.
      }
    }

    windowService.createMainWindow();
    updateService.scheduleStartupAutoUpdateCheck();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        windowService.createMainWindow();
      } else {
        windowService.focusMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
}
