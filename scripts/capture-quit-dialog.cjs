const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const stage = process.argv[2];
if (!["before", "after"].includes(stage)) throw new Error("Choose before or after.");
const outputDir = path.join(root, "docs", "assets", "quit-app-validation");
fs.mkdirSync(outputDir, { recursive: true });
const output = path.join(outputDir, `quit-dialog-${stage}.png`);
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "archimedes-quit-dialog-"));

const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f7f7f5;color:#242424}
  main{padding:48px 56px} h1{font-size:28px;margin:0 0 24px} .card{border:1px solid #d8d8d3;border-radius:12px;padding:24px;background:#fff;max-width:720px}
  .tag{display:inline-block;border-radius:999px;background:#e8f0ff;color:#204a87;padding:4px 12px;margin-bottom:16px}
  p{line-height:1.6;margin:8px 0}
</style><main><h1>Archimedes</h1><div class="card"><span class="tag">研究会话</span>
<p>一个后台研究任务仍在运行。</p><p>退出前需要确认是否停止正在运行的工作。</p></div></main></html>`;

const main = `
const { app, BrowserWindow, dialog } = require("electron");
const { execFileSync } = require("node:child_process");
const stage = process.env.QUIT_CAPTURE_STAGE;
const output = process.env.QUIT_CAPTURE_OUTPUT;
app.commandLine.appendSwitch("disable-gpu");
app.setPath("userData", process.env.QUIT_CAPTURE_PROFILE);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 680, show: true, backgroundColor: "#f7f7f5", webPreferences: { nodeIntegration: false, contextIsolation: true } });
  win.center();
  await win.loadURL("data:text/html," + encodeURIComponent(${JSON.stringify(html)}));
  await new Promise(resolve => setTimeout(resolve, 900));
  if (stage === "after") {
    void dialog.showMessageBox(win, {
      type: "warning",
      message: "研究任务仍在运行",
      detail: "停止正在运行的工作并退出 Archimedes？",
      buttons: ["保持运行", "停止并退出"],
      defaultId: 0,
      cancelId: 0,
    }).catch(() => {});
  }
  await new Promise(resolve => setTimeout(resolve, 1200));
  execFileSync("screencapture", ["-x", "-t", "png", output], { stdio: "inherit" });
  app.exit(0);
});
`;

try {
  const mainPath = path.join(temporary, "main.cjs");
  fs.writeFileSync(mainPath, main);
  const result = spawnSync(require("electron"), [mainPath], {
    cwd: root,
    stdio: "inherit",
    timeout: 60_000,
    env: { ...process.env, QUIT_CAPTURE_STAGE: stage, QUIT_CAPTURE_OUTPUT: output, QUIT_CAPTURE_PROFILE: path.join(temporary, "profile") },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Electron capture exited with ${result.status}`);
  console.log(output);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
