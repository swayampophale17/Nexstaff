// CommonJS on purpose: sandboxed preload scripts cannot be ES modules (package.json has "type": "module").
const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot require os/crypto, so the main process computes the desk binding.
let clientBinding = '';
try { clientBinding = String(ipcRenderer.sendSync('nexstaff:client-binding') || ''); } catch { /* browser-style fallback: no binding */ }
let bootId = '';
try { bootId = String(ipcRenderer.sendSync('nexstaff:boot-id') || ''); } catch { /* no boot id */ }
contextBridge.exposeInMainWorld('nexstaff', {
  clientBinding,
  bootId,
  onWindowShown: (cb) => {
    const h = () => cb();
    ipcRenderer.on('nexstaff:window-shown', h);
    return () => ipcRenderer.removeListener('nexstaff:window-shown', h);
  }
});

contextBridge.exposeInMainWorld('nexstaffDesktop', {
  platform: process.platform,
  isElectron: true,
  version: '1.0.0',
  port: Number(process.env.PORT) || 8888,
  openPath: (p) => ipcRenderer.invoke('nexstaff:open-path', p),
  printToPdf: (defaultName) => ipcRenderer.invoke('nexstaff:print-pdf', defaultName),
  pickFolder: () => ipcRenderer.invoke('nexstaff:pick-folder'),
  pickUpdateFile: () => ipcRenderer.invoke('nexstaff:pick-update-file'),
  pickLicenseFile: () => ipcRenderer.invoke('nexstaff:pick-license-file'),
  confirmUpdate: (version) => ipcRenderer.invoke('nexstaff:confirm-update', version),
  relaunch: () => ipcRenderer.invoke('nexstaff:relaunch'),
  fixFirewall: () => ipcRenderer.invoke('nexstaff:fix-firewall'),
  getRunInBackground: () => ipcRenderer.invoke('nexstaff:get-login-item'),
  setRunInBackground: (on) => ipcRenderer.invoke('nexstaff:set-login-item', on)
});
