// 주가 변동 규칙 정의
// 각 규칙은 라운드 종료 시, 그 라운드의 데이터로 판정되어 다음 라운드 주가를 결정한다.

const STOCK_NAMES = [
  '달토끼제과', '번개물산', '고래해운', '두부바이오', '은하로켓',
  '꿀벌에너지', '너구리게임즈', '펭귄냉동', '거북이택배', '부엉이보안',
];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

// 세그먼트 헬퍼: 일반 텍스트 / 가려지는 텍스트
const T = (t) => ({ t, h: false });
const H = (t) => ({ t, h: true });

const pct = (n) => (n >= 0 ? `+${n}%` : `${n}%`);

// ctx: { round, settleIndex, nPlayers, stock, stocks(byId), leaderHolds(sid), anySecret }
// stock fields used: price, prevChange, buy, sell, trades, holders
const RULE_TYPES = {
  // ───────── 확정 추리형 ─────────
  trend: {
    name: '대세', group: 'deduce',
    make() {
      const k = pick([3, 4]);
      const up = pick([20, 25, 30]);
      const down = -pick([10, 15]);
      return {
        params: { k, up, down },
        segments: [T('직전 주가 변동에서 '), H('상승한 종목'), T('이 '), H(`${k}개 이상`), T('이면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      const ups = Object.values(ctx.stocks).filter((s) => s.prevChange > 0).length;
      return ups >= p.k ? p.up : p.down;
    },
  },
  follow: {
    name: '추종', group: 'deduce', needsTarget: true,
    make(target) {
      const up = pick([20, 25]);
      const down = -pick([10, 15]);
      return {
        params: { target: target.id, up, down },
        segments: [H(target.name), T(' 주가가 직전 변동에서 '), H('올랐으면'), T(' '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.stocks[p.target].prevChange > 0 ? p.up : p.down;
    },
  },
  contrarian: {
    name: '청개구리', group: 'deduce', needsTarget: true,
    make(target) {
      const up = pick([25, 30]);
      const down = -pick([10, 15]);
      return {
        params: { target: target.id, up, down },
        segments: [H(target.name), T(' 주가가 직전 변동에서 '), H('내렸으면'), T(' '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.stocks[p.target].prevChange < 0 ? p.up : p.down;
    },
  },
  seesaw: {
    name: '시소', group: 'deduce', needsTarget: true,
    make(target) {
      const up = pick([20, 25]);
      const down = -pick([10, 15]);
      return {
        params: { target: target.id, up, down },
        segments: [T('현재가가 '), H(target.name), T('보다 '), H('싸면'), T(' '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.stock.price < ctx.stocks[p.target].price ? p.up : p.down;
    },
  },
  parity: {
    name: '홀짝', group: 'deduce',
    make() {
      const even = Math.random() < 0.5;
      const up = pick([20, 25]);
      const down = -pick([10, 15]);
      return {
        params: { even, up, down },
        segments: [T('현재가의 '), H('천 원 자리'), T(' 숫자가 '), H(even ? '짝수' : '홀수'), T('면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      const d = Math.floor(ctx.stock.price / 1000) % 10;
      return (d % 2 === 0) === p.even ? p.up : p.down;
    },
  },
  rhythm: {
    name: '리듬', group: 'deduce',
    make() {
      const pattern = pick([
        [30, 30, -25],
        [25, 25, -20],
        [35, 35, 35, -40],
        [25, -15],
        [20, 20, 20, -30],
      ]);
      const segs = [T('라운드마다 '), H('정해진 순서'), T('로 움직인다: ')];
      pattern.forEach((v, i) => {
        if (i > 0) segs.push(T(' → '));
        segs.push(H(pct(v)));
      });
      segs.push(T(' '), H('반복'));
      return { params: { pattern }, segments: segs };
    },
    evaluate(p, ctx) {
      return p.pattern[ctx.settleIndex % p.pattern.length];
    },
  },

  // ───────── 눈치 싸움형 ─────────
  crowd: {
    name: '적정인원', group: 'social',
    make(_t, nPlayers) {
      const lo = Math.max(1, Math.floor(nPlayers * 0.2));
      const hi = nPlayers >= 6 ? lo + 1 : lo;
      const up = pick([25, 30]);
      const down = -pick([10, 15]);
      const range = lo === hi ? `${lo}명` : `${lo}~${hi}명`;
      return {
        params: { lo, hi, up, down },
        segments: [T('라운드 종료 시 이 종목 '), H('보유자 수'), T('가 '), H(range), T('이면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      const h = ctx.stock.holders;
      return h >= p.lo && h <= p.hi ? p.up : p.down;
    },
  },
  reverse: {
    name: '역발상', group: 'social',
    make() {
      const up = pick([25, 30]);
      const down = -pick([15, 20]);
      return {
        params: { up, down },
        segments: [T('이번 라운드 '), H('순매수량'), T('(매수−매도)이 '), H('0 이하'), T('면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.stock.buy - ctx.stock.sell <= 0 ? p.up : p.down;
    },
  },
  volume: {
    name: '거래량 대결', group: 'social', needsTarget: true,
    make(target) {
      const up = pick([20, 25]);
      const down = -pick([10, 15]);
      return {
        params: { target: target.id, up, down },
        segments: [T('이번 라운드 '), H('총 거래량'), T('(매수+매도)이 '), H(target.name), T('보다 '), H('많으면'), T(' '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      const me = ctx.stock.buy + ctx.stock.sell;
      const t = ctx.stocks[p.target];
      return me > t.buy + t.sell ? p.up : p.down;
    },
  },
  leader: {
    name: '견제', group: 'social',
    make() {
      const up = pick([20, 25]);
      const down = -pick([20, 25]);
      return {
        params: { up, down },
        segments: [T('라운드 종료 시 '), H('자산 1위'), T(' 플레이어가 이 종목을 '), H('보유 중'), T('이면 '), H(pct(down)), T(', 아니면 '), H(pct(up))],
      };
    },
    evaluate(p, ctx) {
      return ctx.leaderHolds(ctx.stock.id) ? p.down : p.up;
    },
  },
  silence: {
    name: '침묵', group: 'social',
    make() {
      const up = pick([35, 40]);
      const down = -pick([10, 15]);
      return {
        params: { up, down },
        segments: [T('이번 라운드 '), H('거래'), T('가 '), H('0건'), T('이면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.stock.trades === 0 ? p.up : p.down;
    },
  },
  secret: {
    name: '비밀', group: 'social',
    make() {
      const up = pick([30, 35]);
      const down = -pick([10, 15]);
      return {
        params: { up, down },
        segments: [T('이번 라운드에 '), H('시크릿'), T('으로 가려진 종목이 '), H('하나라도'), T(' 있으면 '), H(pct(up)), T(', 아니면 '), H(pct(down))],
      };
    },
    evaluate(p, ctx) {
      return ctx.anySecret ? p.up : p.down;
    },
  },
};

const DEDUCE = Object.keys(RULE_TYPES).filter((k) => RULE_TYPES[k].group === 'deduce');
const SOCIAL = Object.keys(RULE_TYPES).filter((k) => RULE_TYPES[k].group === 'social');

// 7개 종목과 규칙을 생성
function generateMarket(nPlayers, startPrice = 10000) {
  const names = shuffle(STOCK_NAMES).slice(0, 7);
  const stocks = names.map((name, i) => ({ id: `s${i}`, name, price: startPrice }));

  const d = shuffle(DEDUCE);
  const s = shuffle(SOCIAL);
  const chosen = [...d.slice(0, 3), ...s.slice(0, 3)];
  const rest = shuffle([...d.slice(3), ...s.slice(3)]);
  chosen.push(rest[0]);
  const types = shuffle(chosen);

  stocks.forEach((stock, i) => {
    const type = types[i];
    const def = RULE_TYPES[type];
    const target = def.needsTarget ? pick(stocks.filter((x) => x.id !== stock.id)) : null;
    const { params, segments } = def.make(target, nPlayers);
    const hiddenIdx = segments.map((seg, idx) => (seg.h ? idx : -1)).filter((x) => x >= 0);
    stock.rule = { type, name: def.name, params, segments, revealOrder: shuffle(hiddenIdx) };
  });
  return stocks;
}

function evaluateRule(stock, ctx) {
  const def = RULE_TYPES[stock.rule.type];
  return def.evaluate(stock.rule.params, ctx);
}

module.exports = { generateMarket, evaluateRule, RULE_TYPES, STOCK_NAMES };
