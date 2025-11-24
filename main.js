// Bilibili H5 弹幕机主逻辑（前端 + 可选后端转发）
// 默认优先使用本地后端 WebSocket (ws://localhost:8001/ws)，否则回退为直接连接 B 站弹幕 WS。
// 直接模式依赖 CDN： https://cdn.jsdelivr.net/npm/bilibili-live-ws@7/dist/browser.mjs
// 如需备用 CDN： https://unpkg.com/bilibili-live-ws@7/dist/browser.mjs
const CDN_URL = 'https://cdn.jsdelivr.net/npm/bilibili-live-ws@7/dist/browser.mjs';
const BACKEND_URL = 'ws://localhost:8001/ws';

let LiveWSExport = null;
let live = null; // 前端直连 LiveWS
let backendSocket = null; // 后端转发 WebSocket
let reconnectTimer = null;
let reconnectAttempts = 0;
let manualClose = false;
let currentMode = 'backend'; // backend | direct

const state = {
  messages: [],
  scCards: new Map(), // id -> card
  autoScroll: true,
  onlySc: false,
  onlyPrivileged: false,
  currentRoom: null,
  ownerUid: null,
};

const dom = {
  roomId: document.getElementById('roomId'),
  ownerUid: document.getElementById('ownerUid'),
  cookie: document.getElementById('cookie'),
  uid: document.getElementById('uid'),
  buvid: document.getElementById('buvid'),
  useBackend: document.getElementById('useBackend'),
  connectBtn: document.getElementById('connectBtn'),
  disconnectBtn: document.getElementById('disconnectBtn'),
  statusText: document.getElementById('statusText'),
  statusDot: document.getElementById('statusDot'),
  toggleScroll: document.getElementById('toggleScroll'),
  onlySc: document.getElementById('onlySc'),
  onlyPrivileged: document.getElementById('onlyPrivileged'),
  clearBtn: document.getElementById('clearBtn'),
  messageList: document.getElementById('messageList'),
  scBoard: document.getElementById('scBoard'),
  toast: document.getElementById('toast'),
};

function setStatus(text, type = 'idle') {
  dom.statusText.textContent = text;
  dom.statusDot.className = 'status-dot';
  if (type === 'ok') dom.statusDot.classList.add('ok');
  if (type === 'bad') dom.statusDot.classList.add('bad');
  if (type === 'loading') dom.statusDot.classList.add('loading');
  if (type === 'reconnecting') dom.statusDot.classList.add('reconnecting');
}

function showToast(msg) {
  dom.toast.textContent = msg;
  dom.toast.classList.add('show');
  setTimeout(() => dom.toast.classList.remove('show'), 1600);
}

async function loadLib() {
  if (LiveWSExport) return LiveWSExport;
  try {
    LiveWSExport = await import(CDN_URL);
    return LiveWSExport;
  } catch (err) {
    console.error('加载 bilibili-live-ws 失败', err);
    setStatus('加载弹幕库失败，请检查网络或更换 CDN', 'bad');
    showToast('加载弹幕库失败');
    throw err;
  }
}

function formatTime(ts = Date.now()) {
  const d = new Date(ts);
  return d.toTimeString().slice(0, 8);
}

function computeIdentity({ uid, guardLevel = 0, isAdmin = false }, ownerUid) {
  if (ownerUid && uid && Number(uid) === Number(ownerUid)) return 'owner';
  if (isAdmin) return 'admin';
  if (guardLevel === 1) return 'guard-1'; // 总督
  if (guardLevel === 2) return 'guard-2'; // 提督
  if (guardLevel === 3) return 'guard-3'; // 舰长
  return 'normal';
}

function parseDanmu(detail, ownerUid) {
  const info = detail?.info || [];
  const text = info?.[1] ?? detail?.data?.text ?? '';
  const ts = ((info?.[0]?.[4] ?? Math.floor(Date.now() / 1000)) * 1000);

  const userArr = Array.isArray(info?.[2]) ? info[2] : [];
  const medalArr = Array.isArray(info?.[3]) ? info[3] : null;
  const guardLevel = Number(info?.[7] ?? 0);

  const uid = Number(userArr?.[0] ?? detail?.data?.uid ?? 0);
  const uname = userArr?.[1] ?? detail?.data?.uname ?? '未知用户';
  const isAdmin = userArr?.[2] === 1;

  const identity = computeIdentity({ uid, guardLevel, isAdmin }, ownerUid);

  let medal = null;
  if (medalArr && medalArr.length >= 2) {
    medal = { level: medalArr[0], name: medalArr[1] };
  }

  return { text, ts, uid, uname, identity, guardLevel, medal };
}

function guardName(level) {
  if (level === 1) return '总督';
  if (level === 2) return '提督';
  if (level === 3) return '舰长';
  return '';
}

function bind(ws, event, handler) {
  if (typeof ws.on === 'function') {
    ws.on(event, handler);
  } else if (typeof ws.addEventListener === 'function') {
    ws.addEventListener(event, handler);
  }
}

function renderMessages() {
  const list = dom.messageList;
  list.innerHTML = '';
  const filtered = state.messages.filter((m) => {
    if (state.onlySc && m.type !== 'sc') return false;
    if (state.onlyPrivileged && m.type !== 'sc' && (!m.identity || m.identity === 'normal')) return false;
    return true;
  });

  filtered.forEach((m) => {
    const el = document.createElement('div');
    el.className = 'message' + (m.type === 'sc' ? ' sc' : '');

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.innerHTML = `<span class="time">${m.time}</span><span>${m.type === 'sc' ? 'SC' : '弹幕'}</span>`;

    const content = document.createElement('div');
    content.className = 'content';

    const user = document.createElement('div');
    user.className = 'user';

    if (m.medal) {
      const medal = document.createElement('span');
      medal.className = 'badge medal';
      medal.textContent = `${m.medal.name} ${m.medal.level}`;
      user.appendChild(medal);
    }

    if (m.identity && m.identity !== 'normal') {
      const badge = document.createElement('span');
      badge.className = `badge ${m.identity}`;
      badge.textContent = m.identity === 'owner'
        ? '主播'
        : m.identity === 'admin'
        ? '房管'
        : guardName(m.guardLevel) || '舰队';
      user.appendChild(badge);
    }

    const uname = document.createElement('span');
    uname.textContent = m.uname;
    user.appendChild(uname);

    const text = document.createElement('div');
    text.textContent = m.text;

    content.appendChild(user);
    content.appendChild(text);

    const copyBtn = document.createElement('button');
    copyBtn.className = 'copy-btn';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await navigator.clipboard.writeText(m.copyText);
        showToast('已复制');
      } catch (err) {
        console.error(err);
        showToast('复制失败，请检查权限');
      }
    });

    el.appendChild(meta);
    el.appendChild(content);
    el.appendChild(copyBtn);
    list.appendChild(el);
  });

  if (state.autoScroll) {
    list.scrollTop = list.scrollHeight;
  }
}

function renderScBoard() {
  const now = Date.now();
  const container = dom.scBoard;
  container.innerHTML = '';
  for (const [id, card] of state.scCards.entries()) {
    if (card.expireAt && card.expireAt < now) {
      state.scCards.delete(id);
      continue;
    }
    const remain = card.expireAt ? Math.max(0, Math.floor((card.expireAt - now) / 1000)) : Math.max(0, card.time ?? 0);
    const el = document.createElement('div');
    el.className = 'sc-card';
    el.innerHTML = `
      <div class="sc-top"><div>¥${card.price}</div><div>#${id}</div></div>
      <div class="sc-user">${card.uname}</div>
      <div class="sc-msg">${card.message || '(无内容)'}</div>
      <div class="sc-time">剩余 ${remain}s</div>
    `;
    container.appendChild(el);
  }
}

function addDanmu(detail) {
  const parsed = parseDanmu(detail, state.ownerUid);
  const msg = {
    type: 'danmu',
    time: formatTime(parsed.ts),
    uname: parsed.uname,
    uid: parsed.uid,
    identity: parsed.identity,
    guardLevel: parsed.guardLevel,
    medal: parsed.medal,
    text: parsed.text,
    copyText: `[${formatTime(parsed.ts)}] ${parsed.uname}${parsed.identity !== 'normal' ? `(${parsed.identity})` : ''}：${parsed.text}`,
  };
  state.messages.push(msg);
  if (state.messages.length > 400) state.messages.shift();
  renderMessages();
}

function addDanmuFromBackend(data) {
  if (!data) return;
  const identity = computeIdentity({ uid: data.uid, guardLevel: data.guard_level, isAdmin: data.is_admin }, state.ownerUid);
  const ts = (data.timestamp_ms ?? Date.now());
  const medal = data.medal_name ? { name: data.medal_name, level: data.medal_level || 0 } : null;
  const msg = {
    type: 'danmu',
    time: formatTime(ts),
    uname: data.uname || '未知用户',
    uid: data.uid,
    identity,
    guardLevel: data.guard_level || 0,
    medal,
    text: data.text || '',
    copyText: `[${formatTime(ts)}] ${data.uname || '未知用户'}${identity !== 'normal' ? `(${identity})` : ''}：${data.text || ''}`,
  };
  state.messages.push(msg);
  if (state.messages.length > 400) state.messages.shift();
  renderMessages();
}

function addSuperChat(detail) {
  const data = detail?.data || detail?.detail?.data || detail;
  if (!data) return;
  const now = Date.now();
  const start = (data.start_time ?? now / 1000) * 1000;
  const expireAt = data.end_time ? data.end_time * 1000 : start + (data.time ?? 0) * 1000;
  const uname = data.user_info?.uname ?? 'SC 用户';
  const price = data.price ?? data.rmb ?? 0;
  const message = data.message ?? data.message_jpn ?? data.message_trans ?? '';

  const scMsg = {
    type: 'sc',
    time: formatTime(start),
    uname,
    uid: data.uid ?? data.user_info?.uid,
    identity: 'sc',
    text: message || '(空白 SC)',
    guardLevel: 0,
    medal: null,
    copyText: `[${formatTime(start)}][SC ¥${price}] ${uname}: ${message}`,
  };

  state.messages.push(scMsg);
  if (state.messages.length > 400) state.messages.shift();

  const id = data.id ?? `${start}-${price}`;
  state.scCards.set(id, {
    id,
    uname,
    price,
    message,
    expireAt,
    time: data.time,
  });

  renderMessages();
  renderScBoard();
}

function addSuperChatFromBackend(data) {
  if (!data) return;
  const start = (data.start_time ?? Date.now() / 1000) * 1000;
  const expireAt = data.end_time ? data.end_time * 1000 : start + (data.time ?? 0) * 1000;
  const price = data.price ?? data.rmb ?? 0;
  const message = data.message || '';

  const scMsg = {
    type: 'sc',
    time: formatTime(start),
    uname: data.uname || 'SC 用户',
    uid: data.uid,
    identity: 'sc',
    text: message || '(空白 SC)',
    guardLevel: 0,
    medal: null,
    copyText: `[${formatTime(start)}][SC ¥${price}] ${data.uname || 'SC 用户'}: ${message}`,
  };

  state.messages.push(scMsg);
  if (state.messages.length > 400) state.messages.shift();

  const id = data.id ?? `${start}-${price}`;
  state.scCards.set(id, {
    id,
    uname: data.uname || 'SC 用户',
    price,
    message,
    expireAt,
    time: data.time,
  });

  renderMessages();
  renderScBoard();
}

function clearAll() {
  state.messages = [];
  state.scCards.clear();
  renderMessages();
  renderScBoard();
}

function setupDirectListeners(ws) {
  bind(ws, 'open', () => {
    setStatus('已连接（直连）', 'ok');
    reconnectAttempts = 0;
    dom.connectBtn.disabled = true;
    dom.disconnectBtn.disabled = false;
  });

  bind(ws, 'close', () => {
    dom.connectBtn.disabled = false;
    dom.disconnectBtn.disabled = true;
    if (manualClose) {
      setStatus('已断开', 'bad');
      return;
    }
    setStatus('断开，重连中…', 'reconnecting');
    scheduleReconnect();
  });

  bind(ws, 'error', (err) => {
    console.error('连接出错', err);
    setStatus('连接出错，可能需要登录 Cookie', 'bad');
    if (!manualClose) scheduleReconnect();
  });

  bind(ws, 'DANMU_MSG', (e) => addDanmu(e.detail || e));
  bind(ws, 'SUPER_CHAT_MESSAGE', (e) => addSuperChat(e.detail || e));
  bind(ws, 'SUPER_CHAT_MESSAGE_JPN', (e) => addSuperChat(e.detail || e));
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  reconnectAttempts += 1;
  const delay = Math.min(30000, 3000 * reconnectAttempts); // 简单退避
  reconnectTimer = setTimeout(() => {
    if (!state.currentRoom) return;
    if (currentMode === 'backend') {
      connectBackend(state.currentRoom, true);
    } else {
      connectDirect(state.currentRoom, true);
    }
  }, delay);
}

function buildBackendUrl(roomId) {
  const params = new URLSearchParams({ roomid: roomId });
  if (state.ownerUid) params.set('owner_uid', state.ownerUid);
  if (dom.cookie.value.trim()) params.set('cookie', dom.cookie.value.trim());
  if (dom.uid.value) params.set('uid', dom.uid.value);
  if (dom.buvid.value.trim()) params.set('buvid', dom.buvid.value.trim());
  return `${BACKEND_URL}?${params.toString()}`;
}

async function connectBackend(roomIdInput, isRetry = false) {
  const roomId = Number(roomIdInput || dom.roomId.value);
  if (!roomId) {
    showToast('请输入房间号');
    return;
  }
  manualClose = false;
  clearTimeout(reconnectTimer);
  currentMode = 'backend';

  state.currentRoom = roomId;
  state.ownerUid = dom.ownerUid.value ? Number(dom.ownerUid.value) : null;

  setStatus(isRetry ? '重连中…(后端)' : '连接中…(后端)', 'loading');
  dom.connectBtn.disabled = true;

  try {
    if (backendSocket) backendSocket.close();
    const wsUrl = buildBackendUrl(roomId);
    backendSocket = new WebSocket(wsUrl);
  } catch (err) {
    console.error('后端 WS 创建失败', err);
    setStatus('后端连接失败，检查后端服务', 'bad');
    showToast('后端连接失败');
    dom.connectBtn.disabled = false;
    return;
  }

  backendSocket.onopen = () => {
    setStatus('已连接（后端）', 'ok');
    reconnectAttempts = 0;
    dom.disconnectBtn.disabled = false;
  };

  backendSocket.onmessage = (ev) => {
    try {
      const payload = JSON.parse(ev.data);
      if (!payload || !payload.type) return;
      if (payload.type === 'danmaku') return addDanmuFromBackend(payload.data);
      if (payload.type === 'superchat') return addSuperChatFromBackend(payload.data);
      if (payload.type === 'status') setStatus(payload.message || '已连接（后端）', 'ok');
      if (payload.type === 'error') {
        setStatus(payload.message || '后端错误', 'bad');
        showToast(payload.message || '后端错误');
      }
    } catch (err) {
      console.error('解析后端消息失败', err);
    }
  };

  backendSocket.onclose = () => {
    dom.connectBtn.disabled = false;
    dom.disconnectBtn.disabled = true;
    if (manualClose) {
      setStatus('已断开', 'bad');
      return;
    }
    setStatus('断开，重连中…', 'reconnecting');
    scheduleReconnect();
  };

  backendSocket.onerror = (err) => {
    console.error('后端 WS 出错', err);
    setStatus('后端连接出错', 'bad');
    if (!manualClose) scheduleReconnect();
  };
}

async function connectDirect(roomIdInput, isRetry = false) {
  const roomId = Number(roomIdInput || dom.roomId.value);
  if (!roomId) {
    showToast('请输入房间号');
    return;
  }
  manualClose = false;
  clearTimeout(reconnectTimer);
  currentMode = 'direct';

  state.currentRoom = roomId;
  state.ownerUid = dom.ownerUid.value ? Number(dom.ownerUid.value) : null;

  setStatus(isRetry ? '重连中…' : '连接中…', 'loading');
  dom.connectBtn.disabled = true;

  try {
    const { LiveWS } = await loadLib();
    if (live) live.close();

    const opts = {};
    if (dom.cookie.value.trim()) opts.cookie = dom.cookie.value.trim();
    if (dom.uid.value) opts.uid = Number(dom.uid.value);
    if (dom.buvid.value.trim()) opts.buvid = dom.buvid.value.trim();

    live = new LiveWS(roomId, opts);
    setupDirectListeners(live);
  } catch (err) {
    console.error('连接失败', err);
    setStatus('连接失败，可能需要登录 Cookie', 'bad');
    showToast('连接失败');
    dom.connectBtn.disabled = false;
  }
}

function disconnect() {
  manualClose = true;
  clearTimeout(reconnectTimer);
  if (backendSocket) {
    backendSocket.close();
    backendSocket = null;
  }
  if (live) {
    live.close();
    live = null;
  }
  setStatus('已断开', 'bad');
  dom.connectBtn.disabled = false;
  dom.disconnectBtn.disabled = true;
}

// UI 事件绑定
dom.connectBtn.addEventListener('click', () => {
  const useBackend = dom.useBackend?.checked;
  if (useBackend) {
    connectBackend();
  } else {
    connectDirect();
  }
});
dom.disconnectBtn.addEventListener('click', disconnect);
dom.clearBtn.addEventListener('click', clearAll);

dom.toggleScroll.addEventListener('change', (e) => {
  state.autoScroll = e.target.checked;
  if (state.autoScroll) {
    dom.messageList.scrollTop = dom.messageList.scrollHeight;
  }
});
dom.onlySc.addEventListener('change', (e) => {
  state.onlySc = e.target.checked;
  renderMessages();
});
dom.onlyPrivileged.addEventListener('change', (e) => {
  state.onlyPrivileged = e.target.checked;
  renderMessages();
});

window.addEventListener('beforeunload', () => disconnect());

// SC 倒计时刷新
setInterval(renderScBoard, 1000);

// 初始状态
setStatus('未连接', 'bad');
