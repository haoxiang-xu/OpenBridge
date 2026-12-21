import { assertBridgeMethod, hasBridgeMethod } from "../api.shared";

/* A local file a room message links to (#484), through window.localFileAPI.
   Main opens only document and media types and reveals everything else.
   Each call answers { ok, action, error }: action is "opened" | "revealed";
   error is one of invalid_path, not_found, not_a_file, open_failed. */
const toTrimmedString = (value) => (typeof value === "string" ? value.trim() : "");

const call = async (method, path) => {
  const response = await assertBridgeMethod("localFileAPI", method)(path);
  return {
    ok: Boolean(response?.ok),
    action: toTrimmedString(response?.action),
    error: toTrimmedString(response?.error),
  };
};

export const localFileBridge = {
  isOpenLocalFileAvailable: () => hasBridgeMethod("localFileAPI", "openLocalFile"),
  isShowLocalFileInFolderAvailable: () =>
    hasBridgeMethod("localFileAPI", "showLocalFileInFolder"),
  openLocalFile: (path = "") => call("openLocalFile", path),
  /* Shows the file in Finder / Explorer without opening it. */
  showLocalFileInFolder: (path = "") => call("showLocalFileInFolder", path),
};
