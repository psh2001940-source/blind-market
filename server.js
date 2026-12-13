const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room } = require('./game');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (_req, res) => res.send('ok'));

const rooms = new Map();

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

// 방 상태 변경 시 모든 참가자에게 각자의 화면 데이터를 전송 (짧게 묶어서)
function scheduleBroadcast(room) {
  if (room._bcast) return;
  room._bcast = setTimeout(() => {
    room._bcast = null;
    for (const p of room.players) {
      if (!p.socketId) continue;
      const view = room.viewFor(p.token);
      const key = JSON.stringify({ ...view, remainingMs: 0 });
      if (key === p._lastKey && p._lastSocket === p.socketId) continue; // 변화 없으면 생략
      p._lastKey = key; p._lastSocket = p.socketId;
      io.to(p.socketId).emit('state', view);
    }
  }, 120);
}

function createRoom() {
  const code = makeCode();
  const room = new Room(code, () => scheduleBroadcast(room));
  rooms.set(code, room);
  return room;
}

io.on('connection', (socket) => {
  let room = null;
  let token = null;

  const bind = (r, p) => {
    room = r; token = p.token;
    p.socketId = socket.id; p.connected = true;
    socket.emit('joined', { code: r.code, token: p.token });
    r.touch();
  };

  const handle = (fn) => (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      const res = fn(data || {});
      reply({ ok: true, ...(res || {}) });
    } catch (e) {
      reply({ ok: false, error: e.message || '오류가 발생했어요' });
    }
  };

  socket.on('create', handle(({ name }) => {
    const r = createRoom();
    try {
      const p = r.addPlayer(name);
      bind(r, p);
    } catch (e) { rooms.delete(r.code); throw e; }
  }));

  socket.on('join', handle(({ code, name }) => {
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) throw new Error('방을 찾을 수 없어요');
    const p = r.addPlayer(name);
    bind(r, p);
  }));

  socket.on('rejoin', handle(({ code, token: t }) => {
    const r = rooms.get(String(code || '').toUpperCase());
    const p = r?.getPlayer(t);
    if (!p) throw new Error('이전 게임을 찾을 수 없어요');
    bind(r, p);
  }));

  const need = () => { if (!room) throw new Error('방에 먼저 들어가세요'); return room; };

  socket.on('leave', handle(() => {
    if (room) { room.removePlayer(token); room = null; token = null; }
  }));
  socket.on('settings', handle((s) => need().updateSettings(token, s)));
  socket.on('start', handle(() => need().start(token)));
  socket.on('pause', handle(() => need().togglePause(token)));
  socket.on('skip', handle(() => need().skipRound(token)));
  socket.on('trade', handle(({ sid, side, qty }) => ({ result: need().trade(token, sid, side, qty) })));
  socket.on('secret', handle(({ sid }) => need().useSecret(token, sid)));
  socket.on('shop', handle(({ item, arg }) => need().buy(token, item, arg)));

  socket.on('disconnect', () => {
    if (!room) return;
    const p = room.getPlayer(token);
    if (p && p.socketId === socket.id) { p.connected = false; p.socketId = null; room.touch(); }
  });
});

// 오래된 방 정리 (3시간 무활동)
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (now - r.lastActivity > 3 * 60 * 60 * 1000) { clearTimeout(r.timer); rooms.delete(code); }
  }
}, 10 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`블라인드 마켓 서버 실행 중: http://localhost:${PORT}`));
