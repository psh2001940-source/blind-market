// 밸런스 시뮬레이션: 규칙을 아는 오라클 1명 vs 랜덤 플레이어들
const { Room } = require('../game');
const { evaluateRule } = require('../rules');

function predict(room, oracle, targetSid) {
  // 오라클이 전량 targetSid에 투자했다고 가정하고 각 종목 변동률 계산
  const byId = {};
  for (const s of room.stocks) {
    let buy = s.liveBuy, sell = s.liveSell, trades = s.liveTrades;
    const had = oracle.hold[s.id] || 0;
    if (had > 0 && s.id !== targetSid) { sell += had; trades++; }
    let holders = room.players.filter(p => p !== oracle && (p.hold[s.id] || 0) > 0).length;
    if (s.id === targetSid) { holders++; buy += 1; trades++; }
    byId[s.id] = { id: s.id, price: s.price, prevChange: s.prevChange, buy, sell, trades, holders };
  }
  const ranking = room.ranking();
  const leader = ranking[0].p;
  const anySecret = room.stocks.some(s => room.isHidden(s.id, room.round));
  const s = room.stocks.find(x => x.id === targetSid);
  return evaluateRule(s, { round: room.round, settleIndex: room.round - 1, nPlayers: room.players.length,
    stock: byId[s.id], stocks: byId, anySecret,
    leaderHolds: sid => leader === oracle ? sid === targetSid : (leader.hold[sid] || 0) > 0 });
}

function run(n, verbose) {
  const room = new Room('SIM', () => {});
  for (let i = 0; i < n; i++) room.addPlayer('P' + i);
  room.start(room.players[0].token);
  const oracle = room.players[0];
  for (let r = 1; r <= 20; r++) {
    // 랜덤 플레이어
    for (const p of room.players.slice(1)) {
      if (Math.random() < 0.5) {
        for (const s of room.stocks) if (p.hold[s.id] && Math.random() < 0.5) room.trade(p.token, s.id, 'sell', p.hold[s.id]);
        const s = room.stocks[Math.floor(Math.random() * 7)];
        const q = Math.floor(p.cash * Math.random() / s.price);
        if (q > 0) room.trade(p.token, s.id, 'buy', q);
      }
    }
    // 오라클: 최고 기대 종목에 올인 (현금 보유도 고려)
    let best = null, bestC = 0;
    for (const s of room.stocks) { const c = predict(room, oracle, s.id); if (c > bestC) { bestC = c; best = s; } }
    for (const s of room.stocks) if (oracle.hold[s.id] && (!best || s.id !== best.id)) room.trade(oracle.token, s.id, 'sell', oracle.hold[s.id]);
    if (best) { const q = Math.floor(oracle.cash / best.price); if (q > 0) room.trade(oracle.token, best.id, 'buy', q); }
    clearTimeout(room.timer); room.settle(); clearTimeout(room.timer);
    if (room.phase === 'ended') break;
    room.beginTrading(); clearTimeout(room.timer);
  }
  const rk = room.ranking();
  if (verbose) for (const s of room.stocks) console.log(s.name, s.rule.type, s.price);
  return { oracle: room.totalAssets(oracle), bestRandom: Math.max(...room.players.slice(1).map(p => room.totalAssets(p))) };
}

const N = Number(process.argv[2] || 8), T = Number(process.argv[3] || 300);
const res = Array.from({ length: T }, () => run(N));
const o = res.map(r => r.oracle).sort((a, b) => a - b);
const q = (a, x) => Math.round(a[Math.floor(a.length * x)]).toLocaleString();
console.log(`players=${N} trials=${T}`);
console.log('oracle  p10', q(o, .1), 'p50', q(o, .5), 'p90', q(o, .9), ' >=10M:', (o.filter(x => x >= 1e7).length / T * 100).toFixed(1) + '%');
const b = res.map(r => r.bestRandom).sort((a, b) => a - b);
console.log('random best p50', q(b, .5), 'p90', q(b, .9));
