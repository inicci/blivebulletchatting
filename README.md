# Bilibili 直播弹幕机（前后端一体，纯前端可选）

一个 H5 弹幕机，可直接在浏览器运行；如果需要更高连接成功率或绕过匿名限制，可启用本地 Python 后端做弹幕/SC 转发。

## 目录结构
- `index.html`：页面骨架。
- `style.css`：样式、身份徽标、SC 高亮。
- `main.js`：前端逻辑，支持直连 B 站弹幕 WS 或接入本地后端。
- `server.py`：Python WebSocket 转发（基于 blivedm），向前端推送 DANMU/SC。
- `requirements.txt`：后端依赖。
- `setup_env.bat`：一键创建/激活 conda 环境并安装依赖。

## 前端使用（无需后端）
1. 双击 `index.html` 或在目录运行 `python -m http.server 8000` 后访问 `http://localhost:8000/`。
2. 取消勾选“使用本地后端”，填房间号（可选主播 UID / Cookie / uid / buvid），点击“连接”。
3. 弹幕/SC 会直接通过浏览器连接 B 站弹幕 WS 展示。

## 前端 + 本地后端模式（推荐）
1. 安装依赖（需 Git 可访问）：在 `c:\danmuji` 运行 `setup_env.bat`，或手动：
   ```bash
   conda create -n danmuji python=3.11 -y
   conda activate danmuji
   pip install -r requirements.txt
   ```
   如果访问 GitHub 受限，可手动下载 blivedm：`pip install https://github.com/xfgryujk/blivedm/archive/refs/heads/master.zip`
2. 启动后端：
   ```bash
   conda activate danmuji
   python server.py
   ```
   默认监听 `ws://0.0.0.0:8001/ws`。
3. 打开 `index.html`（或本地静态服），保持勾选“使用本地后端”，填房间号（可选 Cookie/uid/buvid/主播 UID），点击“连接”。

## Cookie / 登录
- 匿名可能被风控，建议从已登录的浏览器复制 Cookie（至少包含 `SESSDATA`，最好连 `bili_jct`、`DedeUserID`、`buvid3`）。
- 前端输入框可直接填 Cookie；或后端用环境变量固定（示例）：
  ```bash
  set BILI_COOKIE=SESSDATA=...; bili_jct=...; DedeUserID=...; buvid3=...
  python server.py
  ```

## 常见问题
- 连接失败：尝试填写 Cookie/uid/buvid，或切换到本地后端模式。
- 未收到弹幕：确认后端终端无错误，前端勾选“使用本地后端”，房间号有效，网络可达 B 站。
- websockets deprecation 警告：可忽略，不影响功能。

## 清理说明
已清理掉安装残留的空白文件（如 `0.2.0`、`1.1.1` 等）。核心文件仅上述列表。***
