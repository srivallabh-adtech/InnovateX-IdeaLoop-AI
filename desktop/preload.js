const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nexus", {
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSettings: (s) => ipcRenderer.invoke("settings:set", s),
  pickFile: (filters) => ipcRenderer.invoke("dialog:file", filters),
  pickFolder: () => ipcRenderer.invoke("dialog:folder"),
  saveFile: (name, data) => ipcRenderer.invoke("dialog:save", { name, data }),
  openFolder: (p) => ipcRenderer.invoke("open:folder", p),
  notify: (title, body) => ipcRenderer.invoke("notify", { title, body }),
  localai: {
    state: () => ipcRenderer.invoke("localai:state"),
    boot: () => ipcRenderer.invoke("localai:boot"),
    structure: (text, department) => ipcRenderer.invoke("localai:structure", { text, department }),
    onState: (cb) => { const h = (_e, st) => cb(st); ipcRenderer.on("localai:state", h); return () => ipcRenderer.removeListener("localai:state", h); },
  },
  tts: {
    voices: () => ipcRenderer.invoke("tts:voices"),
    synth: (text, voice) => ipcRenderer.invoke("tts:synth", { text, voice }),
  },
  agent: {
    start: (opts) => ipcRenderer.invoke("agent:start", opts),
    stop: (ticketId) => ipcRenderer.invoke("agent:stop", ticketId),
    say: (ticketId, text) => ipcRenderer.invoke("agent:say", { ticketId, text }),
    approve: (ticketId, id, ok) => ipcRenderer.invoke("agent:approve", { ticketId, id, ok }),
    onEvent: (cb) => { const h = (_e, ev) => cb(ev); ipcRenderer.on("agent:event", h); return () => ipcRenderer.removeListener("agent:event", h); },
  },
});
