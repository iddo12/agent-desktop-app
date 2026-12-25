// Preload of the THYRA dock window: ONLY the approvals calls and the two asks calls (list, answer), nothing else of the app's API.
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("api", {
  approvalsList: () => ipcRenderer.invoke("approvals-list"),
  approvalsOpenAgent: (agentPath) => ipcRenderer.invoke("approvals-open-agent", { agentPath }),
  approvalsDecide: (decisions, via) => ipcRenderer.invoke("approvals-decide", { decisions, via }),
  dockAsksList: () => ipcRenderer.invoke("dock-asks-list"),   // v1.154.0 "Questions for you"
  dockAskAnswer: (req) => ipcRenderer.invoke("dock-ask-answer", req),
  dockAskReply: (req) => ipcRenderer.invoke("dock-ask-reply", req),   // v1.155.0 free-text reply from the dock
  dockAskKeep: (req) => ipcRenderer.invoke("dock-ask-keep", req),   // v1.155.0 "Still waiting"
  dockAskUndo: (req) => ipcRenderer.invoke("dock-ask-undo", req),   // v1.155.0 restore an automatically cleared question
  askAttachOpen: (askId, index, asFolder) => ipcRenderer.invoke("ask-attach-open", askId, index, asFolder === true),   // v1.156.0 click a link/file/folder attached to an ask (main re-reads the ask file)
  askAttachThumb: (askId, index, big) => ipcRenderer.invoke("ask-attach-thumb", askId, index, !!big),
  dockAskOpenShell: (id, command, shell) => ipcRenderer.invoke("dock-ask-open-shell", { id, command, shell }),   // v1.197.6: the THYRA window has its own preload; 1.197.5 only added this to preload.js, so the Open PowerShell button never showed here
  dockAskRefresh: (req) => ipcRenderer.invoke("dock-ask-refresh", req),   // v1.202.0 THYRA card Refresh: ask the owning agent(s) if a card is still relevant (main re-reads the ask files, builds the message, 5 min gap per card)
  dockAskDismiss: (req) => ipcRenderer.invoke("dock-ask-dismiss", req),   // v1.154.1 "No longer needed": clears an ask, no answer, no seal
  thyraTasksLoad: () => ipcRenderer.invoke("thyra-tasks-load"),   // v1.156.0 Task list tab (read-only)
  thyraIdeasLoad: () => ipcRenderer.invoke("thyra-ideas-load"),   // v1.156.0 Ideas tab
  thyraIdeaSend: (req) => ipcRenderer.invoke("thyra-idea-send", req),
  thyraIdeaPriority: (req) => ipcRenderer.invoke("thyra-idea-priority", req),
  thyraIdeaBuilt: (req) => ipcRenderer.invoke("thyra-idea-built", req),
  onApprovalsChanged: (callback) => { ipcRenderer.on("approvals-changed", () => callback()); },
  approvalsWindow: (action) => ipcRenderer.invoke("approvals-window", { action }),   // "close" | "ontop-toggle" | "state"
});
