const path = require("path");
const { CHANNELS } = require("../../shared/channels");

describe("preload API contract", () => {
  let exposed;
  let ipcRenderer;

  beforeEach(() => {
    jest.resetModules();
    exposed = {};

    ipcRenderer = {
      invoke: jest.fn(),
      send: jest.fn(),
      sendSync: jest.fn(),
      on: jest.fn(),
      removeListener: jest.fn(),
    };

    jest.doMock("electron", () => ({
      contextBridge: {
        exposeInMainWorld: (name, value) => {
          exposed[name] = value;
        },
      },
      ipcRenderer,
    }));

    require(path.resolve(__dirname, "../../preload/index.js"));
  });

  test("exposes expected window APIs", () => {
    expect(Object.keys(exposed).sort()).toEqual(
      [
        "appInfoAPI",
        "appUpdateAPI",
        "localFileAPI",
        "osInfo",
        "roomAPI",
        "runtime",
        "settingsStorageAPI",
        "themeAPI",
        "voiceAPI",
        "windowStateAPI",
      ].sort(),
    );

    expect(exposed.runtime).toEqual({
      isElectron: true,
      platform: process.platform,
    });
    expect(exposed.osInfo).toEqual({
      platform: process.platform,
    });
  });

  test("local file API sends exactly { path } on its own channels (#484)", () => {
    expect(Object.keys(exposed.localFileAPI).sort()).toEqual(
      ["openLocalFile", "showLocalFileInFolder"].sort(),
    );
    exposed.localFileAPI.openLocalFile("/Users/red/report.pdf");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(CHANNELS.LOCAL_FILE.OPEN, {
      path: "/Users/red/report.pdf",
    });
    exposed.localFileAPI.showLocalFileInFolder("/Users/red/report.pdf");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.LOCAL_FILE.SHOW_IN_FOLDER,
      { path: "/Users/red/report.pdf" },
    );
    expect(Object.keys(ipcRenderer.invoke.mock.calls.at(-1)[1])).toEqual(["path"]);
  });

  test("voice API exposes only local transcription operations", () => {
    expect(Object.keys(exposed.voiceAPI).sort()).toEqual(
      ["getStatus", "installModel", "onInstallProgress", "requestMicrophone", "transcribe"].sort(),
    );
  });

  test("room API exposes owner operations and no credential surface (#556)", () => {
    expect(Object.keys(exposed.roomAPI).sort()).toEqual(
      [
        "addAgentToRoom",
        "addMember",
        "cancelMeeting",
        "closePoll",
        "createMeeting",
        "createRoom",
        "listAgents",
        "mergeAgents",
        "revokeAgent",
        "updateAgent",
        "deleteRoom",
        "discardFile",
        "getAgentFocus",
        "getBridgeStatus",
        "issueInvite",
        "listInvites",
        "listMeetings",
        "listMembers",
        "listProgress",
        "listRooms",
        "listTopics",
        "listTyping",
        "postMessage",
        "react",
        "readEvents",
        "removeMember",
        "removeProgress",
        "renameRoom",
        "renameThread",
        "reopenAgentSession",
        "revokeInvite",
        "revokeMemberAccess",
        "runAgentFocus",
        "searchMessages",
        "setBridgeEnabled",
        "setRoomRead",
        "setRoomSettings",
        "tagMessage",
        "updateMember",
        "updateTopic",
        "uploadFile",
        "vote",
      ].sort(),
    );
  });

  test("room file upload sends exactly the closed envelope (#588 BC-014)", async () => {
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: true, value: { file: {} } });
    const bytes = new Uint8Array([1, 2, 3]);
    await exposed.roomAPI.uploadFile("room_x", { name: "a.txt", mime: "text/plain", bytes });
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("room:upload-file", {
      schema: "openbridge.room.v1",
      room_id: "room_x",
      file: { name: "a.txt", mime: "text/plain", bytes },
    });
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: true, value: { file: {} } });
    await exposed.roomAPI.uploadFile("room_x", { name: "b", mime: "", bytes });
    expect(Object.keys(ipcRenderer.invoke.mock.calls.at(-1)[1].file).sort()).toEqual(["bytes", "name"]);
    ipcRenderer.invoke.mockResolvedValueOnce({ ok: true, value: {} });
    await exposed.roomAPI.discardFile("room_x", "file_y");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("room:discard-file", {
      schema: "openbridge.room.v1",
      room_id: "room_x",
      file_id: "file_y",
    });
  });

  test("settings storage API keeps required method surface", () => {
    expect(Object.keys(exposed.settingsStorageAPI).sort()).toEqual(
      [
        "bootstrap",
        "deleteNamespace",
        "getDbStats",
        "migrateLegacy",
        "onQuitDrainAbort",
        "onQuitDrainRequest",
        "resetSettings",
        "sendQuitDrainResult",
        "setNamespace",
      ].sort(),
    );

    ipcRenderer.sendSync.mockReturnValueOnce({
      available: true,
      namespaces: {},
    });
    const snapshot = exposed.settingsStorageAPI.bootstrap();
    expect(ipcRenderer.sendSync).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.BOOTSTRAP_READ,
    );
    expect(snapshot).toEqual({ available: true, namespaces: {} });

    exposed.settingsStorageAPI.setNamespace(
      "appearance",
      { theme_mode: "dark_mode" },
      { expectedRevision: 2 },
    );
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.SET_NAMESPACE,
      {
        namespace: "appearance",
        value: { theme_mode: "dark_mode" },
        options: { expectedRevision: 2 },
      },
    );

    exposed.settingsStorageAPI.deleteNamespace("ui");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.DELETE_NAMESPACE,
      { namespace: "ui" },
    );

    const migrationPayload = {
      migrationVersion: 1,
      settingsRoot: { app: { setup_completed: true } },
    };
    exposed.settingsStorageAPI.migrateLegacy(migrationPayload);
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.MIGRATE_LEGACY,
      migrationPayload,
    );

    exposed.settingsStorageAPI.resetSettings();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.RESET_SETTINGS,
    );

    exposed.settingsStorageAPI.getDbStats();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      CHANNELS.SETTINGS_STORAGE.DB_STATS,
    );
  });

  test("bridges call expected channels", () => {
    exposed.appInfoAPI.getVersion();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(CHANNELS.APP.GET_VERSION);

    exposed.appUpdateAPI.getState();
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(CHANNELS.UPDATE.GET_STATE);

    exposed.themeAPI.setThemeMode("dark_mode");
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(
      CHANNELS.THEME.SET_MODE,
      "dark_mode",
    );

    exposed.windowStateAPI.windowStateEventHandler("maximize");
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(
      CHANNELS.WINDOW_STATE.HANDLE_ACTION,
      "maximize",
    );
  });

  test("event listener bridges return unsubscribe", () => {
    const unsubUpdate = exposed.appUpdateAPI.onStateChange(() => {});
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      CHANNELS.UPDATE.STATE_CHANGED,
      expect.any(Function),
    );
    expect(typeof unsubUpdate).toBe("function");
    unsubUpdate();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      CHANNELS.UPDATE.STATE_CHANGED,
      expect.any(Function),
    );

    const unsubWindow = exposed.windowStateAPI.windowStateEventListener(() => {});
    expect(ipcRenderer.on).toHaveBeenCalledWith(
      CHANNELS.WINDOW_STATE.LISTENER_EVENT,
      expect.any(Function),
    );
    expect(typeof unsubWindow).toBe("function");
    unsubWindow();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(
      CHANNELS.WINDOW_STATE.LISTENER_EVENT,
      expect.any(Function),
    );
  });
});
