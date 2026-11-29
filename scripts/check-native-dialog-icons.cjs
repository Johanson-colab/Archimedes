// macOS visual audit: electron scripts/check-native-dialog-icons.cjs <output-directory>
// Uses an isolated window/profile and cancels both dialogs without running App code.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { app, BrowserWindow, dialog, nativeImage, nativeTheme, screen } = require("electron");
const { configureAppIcon, createAppDialog, windowIconPath } = require("../electron/app-icons.cjs");

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-dialog-icons-"));
app.setPath("userData", temporary);
const execute = promisify(execFile);
app.whenReady().then(async () => {
  assert.equal(process.platform, "darwin", "This native visual audit runs on macOS.");
  const output = path.resolve(process.argv[2] || "docs/assets/native-dialog-icons");
  fs.mkdirSync(output, { recursive: true });
  nativeTheme.themeSource = "light";
  configureAppIcon(app);
  assert.equal(nativeImage.createFromPath(windowIconPath()).isEmpty(), false);
  const area = screen.getPrimaryDisplay().workArea;
  const window = new BrowserWindow({ x: area.x + 20, y: area.y + 20, width: Math.min(1000, area.width - 40), height: Math.min(880, area.height - 40), backgroundColor: "#faf7f2", webPreferences: { sandbox: true } });
  await window.loadURL("data:text/html," + encodeURIComponent('<body style="margin:40px;color:#37332f;font-family:system-ui"><p>RESEARCH APPS</p><h1>scRNA-seq QC Studio</h1><p>Isolated native installation dialog audit</p></body>'));
  for (const [name, api] of [["before", dialog], ["after", createAppDialog(app, dialog)]]) {
    window.show(); window.focus();
    const controller = new AbortController();
    const result = api.showMessageBox(window, {
      type: "question", title: "Install Research App", message: "scRNA-seq QC Studio",
      detail: "/workspace/research-apps/scrna-qc-studio\n\npython-http: app.py\n\nNo Environment keys requested.\n\nLocal App code runs with your user permissions; it is not an OS sandbox. The embedded page has no access to the Archimedes host bridge. Only approve code you have reviewed. Installing does not start it automatically.",
      buttons: ["Cancel", "Install"], defaultId: 0, cancelId: 0, signal: controller.signal,
    });
    try {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const { x, y, width, height } = window.getBounds();
      await execute("/usr/sbin/screencapture", ["-x", "-R", `${x},${y},${width},${height}`, path.join(output, `${name}.png`)]);
    } finally { controller.abort(); }
    assert.equal((await result).response, 0, "Audit must cancel rather than grant installation.");
  }
  window.destroy();
  console.log(JSON.stringify({ platform: process.platform, icon: path.basename(windowIconPath()), dialogsCancelled: 2, output }));
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
app.on("will-quit", () => fs.rmSync(temporary, { recursive: true, force: true }));
