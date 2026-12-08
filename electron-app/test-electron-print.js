const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  let win = new BrowserWindow({ show: false });
  win.loadURL('https://github.com');
  win.webContents.on('did-finish-load', async () => {
    console.log('Loaded');
    try {
      // Try Promise
      const result = await win.webContents.print({ silent: true });
      console.log('Result:', result);
    } catch (err) {
      console.log('Error:', err);
    }
    app.quit();
  });
});
