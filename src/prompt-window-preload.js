// Preload of the Prompt Maker window: only its own calls, nothing else of the app's API.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("api", {
  info: () => ipcRenderer.invoke("pm-info"),
  saveRun: (rec) => ipcRenderer.invoke("pm-save-run", rec),
  runs: () => ipcRenderer.invoke("pm-runs"),
  transcribe: (audio, lang) => ipcRenderer.invoke("pm-transcribe", { audio, lang }),
  windowAction: (action) => ipcRenderer.invoke("pm-window", { action }),
});
