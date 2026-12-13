const crypto = require('crypto');
const { generateMarket, evaluateRule } = require('./rules');

const START_CASH = 100000;
const START_PRICE = 10000;
const MIN_PRICE = 100;
const GOAL = 10000000;
const INTERMISSION_MS = 6000;
const MAX_PLAYERS = 10;
const REVEAL_ROUNDS = [4, 8, 12, 16]; // 이 라운드부터 공개 비율 25/50/75/100%

const SHOP = {
  fragment: { name: '규칙 조각', rate: 0.10, min: 10000 },
  live: { name: '실시간 동향', rate: 0.05, min: 5000 },
  spy: { name: '염탐', rate: 0.08, min: 8000 },
};

const newToken = () => crypto.randomBytes(12).toString('hex');

class Room {
  constructor(code, onChange) {
    this.code = code;
    this.onChange = onChange; // 상태 변경 시 호출 (브로드캐스트)
    this.players = []; // {token,name,socketId,connected,isHost,cash,hold,secretUsed,extraReveal,liveRound,minAssets,intel}
    this.phase = 'lobby'; // lobby | trading | intermission | ended
    this.settings = { roundSeconds: 180, totalRounds: 20 };
    this.round = 0;
    this.stocks = [];
    this.secrets = []; // {sid, from, to, by}
    this.pendingSecrets = [];
    this.timer = null;
    this.endsAt = 0;
    this.paused = false;
    this.remainingMs = 0;
    this.lastResult = null;
    this.events = [];
    this.lastActivity = Date.now();
  }

  // ───────── 플레이어 ─────────
  addPlayer(name) {
    name = String(name || '').trim().slice(0, 10);
    if (!name) throw new Error('닉네임을 입력하세요');
    if (this.phase !== 'lobby') throw new Error('이미 게임이 시작됐어요');
    if (this.players.length >= MAX_PLAYERS) throw new Error(`최대 ${MAX_PLAYERS}명까지 참가할 수 있어요`);
    if (this.players.some((p) => p.name === name)) throw new Error('이미 사용 중인 닉네임이에요');
    const p = {
      token: newToken(), name, socketId: null, connected: false,
      isHost: this.players.length === 0,
      cash: START_CASH, hold: {}, cost: {}, secretUsed: false, extraReveal: {},
      liveRound: -1, minAssets: START_CASH, intel: [],
    };
    this.players.push(p);
    this.touch();
    return p;
  }

  getPlayer(token) { return this.players.find((p) => p.token === token); }

  removePlayer(token) {
    if (this.phase !== 'lobby') return;
    const idx = this.players.findIndex((p) => p.token === token);
    if (idx < 0) return;
    const wasHost = this.players[idx].isHost;
    this.players.splice(idx, 1);
    if (wasHost && this.players[0]) this.players[0].isHost = true;
    this.touch();
  }

  touch() { this.lastActivity = Date.now(); this.onChange(); }

  // ───────── 진행 ─────────
  updateSettings(token, s) {
    const p = this.getPlayer(token);
    if (!p?.isHost || this.phase !== 'lobby') return;
    const sec = Number(s.roundSeconds);
    const rounds = Number(s.totalRounds);
    if (sec >= 30 && sec <= 600) this.settings.roundSeconds = Math.round(sec);
    if (rounds >= 5 && rounds <= 30) this.settings.totalRounds = Math.round(rounds);
    this.touch();
  }

  start(token) {
    const p = this.getPlayer(token);
    if (!p?.isHost) throw new Error('방장만 시작할 수 있어요');
    if (this.phase !== 'lobby') return;
    if (this.players.length < 2) throw new Error('2명 이상 필요해요');
    this.stocks = generateMarket(this.players.length, START_PRICE).map((s) => ({
      ...s, prevChange: 0, history: [{ round: 1, price: s.price }], stats: [],
      liveBuy: 0, liveSell: 0, liveTrades: 0,
    }));
    this.round = 1;
    this.log(`게임 시작! 총 ${this.settings.totalRounds}라운드`);
    this.beginTrading();
  }

  beginTrading() {
    this.phase = 'trading';
    for (const s of this.stocks) { s.liveBuy = 0; s.liveSell = 0; s.liveTrades = 0; }
    this.setTimer(this.settings.roundSeconds * 1000, () => this.settle());
    this.touch();
  }

  setTimer(ms, fn) {
    clearTimeout(this.timer);
    this.endsAt = Date.now() + ms;
    this.timerFn = fn;
    this.timer = setTimeout(fn, ms);
  }

  togglePause(token) {
    const p = this.getPlayer(token);
    if (!p?.isHost || (this.phase !== 'trading' && this.phase !== 'intermission')) return;
    if (!this.paused) {
      clearTimeout(this.timer);
      this.remainingMs = Math.max(0, this.endsAt - Date.now());
      this.paused = true;
      this.log('⏸ 방장이 게임을 일시정지했어요');
    } else {
      this.paused = false;
      this.setTimer(this.remainingMs, this.timerFn);
      this.log('▶ 게임 재개');
    }
    this.touch();
  }

  skipRound(token) {
    const p = this.getPlayer(token);
    if (!p?.isHost || this.paused) return;
    if (this.phase === 'trading') { clearTimeout(this.timer); this.settle(); }
    else if (this.phase === 'intermission') { clearTimeout(this.timer); this.timerFn(); }
  }

  isHidden(sid, round = this.round) {
    return this.secrets.some((s) => s.sid === sid && s.from <= round && round <= s.to);
  }

  // 해당 라운드 데이터가 현재 시점에 공개되어도 되는지
  isVisible(sid, round) {
    if (this.phase === 'ended') return true;
    return !this.secrets.some((s) => s.sid === sid && s.from <= round && round <= s.to && this.round <= s.to);
  }

  anyHiddenNow() { return this.stocks.some((s) => this.isHidden(s.id)); }

  totalAssets(p) {
    let t = p.cash;
    for (const s of this.stocks) t += (p.hold[s.id] || 0) * s.price;
    return t;
  }

  ranking() {
    return this.players
      .map((p) => ({ p, total: this.totalAssets(p) }))
      .sort((a, b) => b.total - a.total || b.p.minAssets - a.p.minAssets);
  }

  holdersOf(sid) { return this.players.filter((p) => (p.hold[sid] || 0) > 0).length; }

  // 라운드 종료 → 규칙 판정 → 새 주가
  settle() {
    if (this.phase !== 'trading') return;
    const r = this.round;
    const byId = {};
    for (const s of this.stocks) {
      const stat = { round: r, buy: s.liveBuy, sell: s.liveSell, trades: s.liveTrades, holders: this.holdersOf(s.id) };
      s.stats.push(stat);
      byId[s.id] = { id: s.id, price: s.price, prevChange: s.prevChange, ...stat };
    }
    const leader = this.ranking()[0]?.p;
    const anySecret = this.stocks.some((s) => this.isHidden(s.id, r));
    const result = [];
    for (const s of this.stocks) {
      const ctx = {
        round: r, settleIndex: r - 1, nPlayers: this.players.length,
        stock: byId[s.id], stocks: byId, anySecret,
        leaderHolds: (sid) => !!leader && (leader.hold[sid] || 0) > 0,
      };
      const change = evaluateRule(s, ctx);
      const oldPrice = s.price;
      const newPrice = Math.max(MIN_PRICE, Math.floor(oldPrice * (1 + change / 100)));
      s.nextPrice = newPrice;
      result.push({ sid: s.id, oldPrice, newPrice });
    }
    for (const s of this.stocks) {
      s.prevChange = s.nextPrice - s.price;
      s.price = s.nextPrice;
      delete s.nextPrice;
      s.history.push({ round: r + 1, price: s.price });
    }
    // 이번 라운드에 사용된 시크릿 → 다음 라운드부터 2라운드
    for (const ps of this.pendingSecrets) this.secrets.push({ sid: ps.sid, from: r + 1, to: r + 2, by: ps.by });
    this.pendingSecrets = [];

    for (const p of this.players) p.minAssets = Math.min(p.minAssets, this.totalAssets(p));
    this.lastResult = { round: r, changes: result };

    if (r >= this.settings.totalRounds) {
      this.round = r + 1;
      this.finish();
      return;
    }
    this.round = r + 1;
    this.phase = 'intermission';
    this.log(`라운드 ${r} 종료 · 주가 변동!`);
    this.setTimer(INTERMISSION_MS, () => this.beginTrading());
    this.touch();
  }

  finish() {
    clearTimeout(this.timer);
    this.phase = 'ended';
    this.log('🏁 게임 종료! 최종 순위를 확인하세요');
    this.touch();
  }

  // ───────── 거래 ─────────
  trade(token, sid, side, qty) {
    const p = this.getPlayer(token);
    if (!p) throw new Error('플레이어를 찾을 수 없어요');
    if (this.phase !== 'trading' || this.paused) throw new Error('지금은 거래할 수 없어요');
    const s = this.stocks.find((x) => x.id === sid);
    if (!s) throw new Error('종목을 찾을 수 없어요');
    qty = Math.floor(Number(qty));
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('수량을 확인하세요');
    if (side === 'buy') {
      const cost = s.price * qty;
      if (cost > p.cash) throw new Error('현금이 부족해요');
      p.cash -= cost;
      p.hold[sid] = (p.hold[sid] || 0) + qty;
      p.cost[sid] = (p.cost[sid] || 0) + cost;
      s.liveBuy += qty;
    } else if (side === 'sell') {
      const have = p.hold[sid] || 0;
      if (have < qty) throw new Error('보유 수량이 부족해요');
      p.cost[sid] = Math.round((p.cost[sid] || 0) * (have - qty) / have);
      p.hold[sid] -= qty;
      p.cash += s.price * qty;
      s.liveSell += qty;
    } else throw new Error('잘못된 요청');
    s.liveTrades += 1;
    this.touch();
    return { side, qty, name: s.name, hidden: this.isHidden(sid) };
  }

  // ───────── 시크릿 ─────────
  useSecret(token, sid) {
    const p = this.getPlayer(token);
    if (!p) throw new Error('플레이어를 찾을 수 없어요');
    if (this.phase !== 'trading' || this.paused) throw new Error('거래 시간에만 사용할 수 있어요');
    if (p.secretUsed) throw new Error('시크릿은 1번만 쓸 수 있어요');
    if (this.round >= this.settings.totalRounds) throw new Error('마지막 라운드에는 쓸 수 없어요');
    const s = this.stocks.find((x) => x.id === sid);
    if (!s) throw new Error('종목을 찾을 수 없어요');
    p.secretUsed = true;
    this.pendingSecrets.push({ sid, by: p.name });
    this.log(`🤫 누군가 시크릿을 사용했어요 (다음 라운드부터 적용)`);
    this.touch();
  }

  // ───────── 정보 상점 ─────────
  shopPrice(p, item) {
    const it = SHOP[item];
    return Math.max(it.min, Math.floor(this.totalAssets(p) * it.rate));
  }

  publicRevealCount(stock) {
    const n = stock.rule.revealOrder.length;
    if (this.phase === 'ended') return n;
    const step = REVEAL_ROUNDS.filter((r) => this.round >= r).length;
    return Math.ceil((n * step) / REVEAL_ROUNDS.length);
  }

  revealCount(p, stock) {
    return Math.min(stock.rule.revealOrder.length, this.publicRevealCount(stock) + (p?.extraReveal[stock.id] || 0));
  }

  buy(token, item, arg) {
    const p = this.getPlayer(token);
    if (!p) throw new Error('플레이어를 찾을 수 없어요');
    if (this.phase !== 'trading' || this.paused) throw new Error('거래 시간에만 구매할 수 있어요');
    if (!SHOP[item]) throw new Error('없는 상품이에요');
    const price = this.shopPrice(p, item);
    if (price > p.cash) throw new Error(`현금이 부족해요 (필요: ${price.toLocaleString()}원)`);

    let msg;
    if (item === 'fragment') {
      const s = this.stocks.find((x) => x.id === arg);
      if (!s) throw new Error('종목을 선택하세요');
      if (this.revealCount(p, s) >= s.rule.revealOrder.length) throw new Error('이미 모든 규칙이 공개됐어요');
      p.extraReveal[s.id] = (p.extraReveal[s.id] || 0) + 1;
      msg = `🔍 ${s.name} 규칙 조각 1개를 열었어요`;
    } else if (item === 'live') {
      if (p.liveRound === this.round) throw new Error('이번 라운드에 이미 구매했어요');
      p.liveRound = this.round;
      msg = `📡 라운드 ${this.round} 실시간 동향을 볼 수 있어요`;
    } else if (item === 'spy') {
      const t = this.players.find((x) => x.name === arg && x !== p);
      if (!t) throw new Error('대상을 선택하세요');
      const holdings = this.stocks
        .filter((s) => (t.hold[s.id] || 0) > 0)
        .map((s) => `${s.name} ${t.hold[s.id].toLocaleString()}주`);
      p.intel.unshift({
        round: this.round,
        text: `👀 R${this.round} ${t.name}의 보유 종목: ${holdings.length ? holdings.join(', ') : '없음 (전액 현금)'}`,
      });
      msg = `👀 ${t.name}님을 염탐했어요 (내 정보 탭 확인)`;
    }
    p.cash -= price;
    this.touch();
    return { msg, price };
  }

  log(text) {
    this.events.unshift({ t: Date.now(), text });
    this.events = this.events.slice(0, 30);
  }

  // ───────── 플레이어별 화면 데이터 ─────────
  viewFor(token) {
    const me = this.getPlayer(token);
    const hideAssets = this.phase !== 'ended' && this.anyHiddenNow();
    const ranking = this.ranking();
    const rankOf = (p) => ranking.findIndex((x) => x.p === p) + 1;
    const live = me && me.liveRound === this.round && this.phase === 'trading';

    const stocks = this.stocks.map((s) => {
      const hiddenNow = this.phase !== 'ended' && this.isHidden(s.id);
      const rc = this.revealCount(me, s);
      const shown = new Set(s.rule.revealOrder.slice(0, rc));
      const segments = s.rule.segments.map((seg, i) =>
        !seg.h || shown.has(i) ? { t: seg.t } : { t: '□'.repeat(Math.max(2, [...seg.t].length)), masked: true });
      const history = s.history.map((h) => ({ round: h.round, price: this.isVisible(s.id, h.round) ? h.price : null }));
      const stats = s.stats.map((st) => (this.isVisible(s.id, st.round) ? st : { round: st.round, hidden: true }));
      return {
        id: s.id, name: s.name,
        price: hiddenNow ? null : s.price,
        hidden: hiddenNow,
        history, stats,
        rule: { segments, revealed: rc, total: s.rule.revealOrder.length, type: this.phase === 'ended' ? s.rule.name : null },
        myQty: me?.hold[s.id] || 0,
        myCost: me?.cost[s.id] || 0,
        live: live && !hiddenNow ? { buy: s.liveBuy, sell: s.liveSell, trades: s.liveTrades, holders: this.holdersOf(s.id) } : null,
      };
    });

    const players = ranking.map(({ p, total }, i) => ({
      name: p.name, rank: i + 1, isHost: p.isHost, connected: p.connected,
      total: hideAssets ? null : total,
      me: p === me, goal: this.phase === 'ended' && total >= GOAL,
      minAssets: this.phase === 'ended' ? p.minAssets : undefined,
    }));

    const view = {
      code: this.code, phase: this.phase, round: this.round,
      settings: this.settings, paused: this.paused,
      remainingMs: this.paused ? this.remainingMs : Math.max(0, this.endsAt - Date.now()),
      goal: GOAL, startCash: START_CASH, hideAssets,
      stocks, players, events: this.events.slice(0, 15),
      lastResult: this.lastResult ? {
        round: this.lastResult.round,
        changes: this.lastResult.changes.map((c) => (this.phase === 'ended' || !this.isHidden(c.sid) ? c : { sid: c.sid, hidden: true })),
      } : null,
      pendingSecret: me ? this.pendingSecrets.some((x) => x.by === me.name) : false,
    };
    if (me) {
      const total = this.totalAssets(me);
      view.me = {
        name: me.name, isHost: me.isHost, cash: me.cash,
        total: hideAssets ? null : total,
        stockValue: hideAssets ? null : total - me.cash,
        rank: rankOf(me), secretUsed: me.secretUsed, intel: me.intel,
        hasLive: !!live,
        shopPrices: this.phase === 'lobby' ? {} : Object.fromEntries(Object.keys(SHOP).map((k) => [k, this.shopPrice(me, k)])),
      };
    }
    if (this.phase === 'ended') {
      view.secrets = this.secrets.map((s) => ({ ...s, name: this.stocks.find((x) => x.id === s.sid)?.name }));
    }
    return view;
  }
}

module.exports = { Room, GOAL, START_CASH };
