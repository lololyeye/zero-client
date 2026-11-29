import { contextBridge, ipcRenderer } from 'electron';

// The voice overlay page receives the list it draws. The only thing it sends is "done moving", with no data.
contextBridge.exposeInMainWorld('overlay', {
  onData: (cb: (d: unknown) => void) => { ipcRenderer.on('overlay:data', (_e, d) => cb(d)); },
  done: () => ipcRenderer.send('overlay:done'),
});
