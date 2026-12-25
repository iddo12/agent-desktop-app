// Preload of the Roster window: the roster data, the unsealed note, and the two asks calls (list, answer) THYRA uses. Nothing else of the app's API.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("api", {
  rosterData: () => ipcRenderer.invoke("roster-data"),
  rosterSend: (req) => ipcRenderer.invoke("roster-send", req),
  dockAsksList: () => ipcRenderer.invoke("dock-asks-list"),
  dockAskAnswer: (req) => ipcRenderer.invoke("dock-ask-answer", req),
});
