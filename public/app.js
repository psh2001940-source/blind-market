/* 블라인드 마켓 클라이언트 */
const socket = io();
const $app = document.getElementById('app');
const SESSION_KEY = 'bm_session';

let V = null; // 서버에서 받은 화면 데이터
let receivedAt = 0;
const ui = {
  tab: 'market', detail: null, order: null,
  shopFrag: '', shopSpy: '', seenResult: 0, resultOpen: false,
  name: localStorage.getItem('bm_name') || '',
  code: new URLSearchParams(location.search).get('code') || '',
  busy: false,
};

// ───────── 유틸 ─────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = (n) => (n == null ? '???' : `${Math.round(n).toLocaleString('ko-KR')}원`);
const num = (n) => (n == null ? '???' : Math.round(n).toLocaleString('ko-KR'));
const pctTxt = (p) => (p == null ? '' : `${p > 0 ? '+' : ''}${p.toFixed(2)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : 'sub');
const COLORS = ['#f04452', '#3b8cff', '#f5b83d', '#3ecf8e', '#b06cff', '#ff8a3d', '#22c5d6'];
const stockColor = (s) => COLORS[Number(s.id.slice(1)) % COLORS.length];
const shortMoney = (n) => {
  if (n == null) return '???';
  if (n >= 1e8) return `${(n / 1e8).toFixed(2)}억`;
  if (n >= 1e6) return `${Math.round(n / 1e4).toLocaleString('ko-KR')}만`;
  return num(n);
};

function toast(msg, err) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = `show${err ? ' err' : ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.className = ''; }, 2200);
}

function emit(ev, data) {
  return new Promise((resolve) => {
    socket.emit(ev, data, (res) => {
      if (!res?.ok) toast(res?.error || '오류가 발생했어요', true);
      resolve(res || { ok: false });
    });
  });
}

function prevPrice(s) {
  const h = s.history;
  if (h.length < 2) return null;
  return h[h.length - 2].price;
}
function changePct(s) {
  const prev = prevPrice(s);
  if (s.price == null || prev == null) return null;
  return ((s.price - prev) / prev) * 100;
}

// ───────── 소켓 ─────────
socket.on('connect', () => {
  const sess = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
  if (sess) {
    socket.emit('rejoin', sess, (res) => {
      if (!res?.ok) { localStorage.removeItem(SESSION_KEY); V = null; render(); }
    });
  }
});
socket.on('joined', ({ code, token }) => {
  localStorage.setItem(SESSION_KEY, JSON.stringify({ code, token }));
  history.replaceState(null, '', `?code=${code}`);
});
socket.on('state', (view) => {
  const prevPhase = V?.phase;
  V = view;
  receivedAt = performance.now();
  if (V.lastResult && V.lastResult.round > ui.seenResult && V.phase === 'intermission') {
    ui.resultOpen = true;
  }
  if (V.phase === 'trading' && prevPhase === 'intermission') {
    if (ui.resultOpen && V.lastResult) ui.seenResult = V.lastResult.round;
    ui.resultOpen = false;
  }
  if (V.phase !== 'trading') ui.order = null;
  // 드롭다운이 열려 있으면 닫히지 않도록 렌더를 미룸
  if (document.activeElement?.tagName === 'SELECT') { ui.pendingRender = true; return; }
  render();
});
document.addEventListener('focusout', (e) => {
  if (e.target.tagName === 'SELECT' && ui.pendingRender) { ui.pendingRender = false; setTimeout(render, 0); }
});
socket.on('disconnect', () => toast('연결이 끊겼어요. 재연결 중…', true));

// ───────── 렌더 ─────────
function render() {
  const active = document.activeElement;
  const focusId = active?.id;
  const selStart = active?.selectionStart;
  const scrollSheet = document.querySelector('.sheet')?.scrollTop;

  const screen = !V || !V.me ? 'home' : V.phase === 'lobby' || V.phase === 'ended' ? V.phase : 'game';
  if (screen !== ui.screen) { ui.screen = screen; window.scrollTo(0, 0); }
  if (!V || !V.me) $app.innerHTML = renderHome();
  else if (V.phase === 'lobby') $app.innerHTML = renderLobby();
  else if (V.phase === 'ended') $app.innerHTML = renderEnded();
  else $app.innerHTML = renderGame();

  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) { el.focus(); try { if (selStart != null) el.setSelectionRange(selStart, selStart); } catch (e) { /* noop */ } }
  }
  const sh = document.querySelector('.sheet');
  if (sh && scrollSheet != null) sh.scrollTop = scrollSheet;
  tick();
}

function renderHome() {
  return `<div class="wrap home">
    <div class="logo">블라인드<span>마켓</span></div>
    <div class="tagline">숨겨진 규칙을 추리해서 10만 원을 1,000만 원으로!</div>
    <div class="field"><label>닉네임</label>
      <input id="in-name" class="input" maxlength="10" placeholder="최대 10자" value="${esc(ui.name)}" data-bind="name"></div>
    <button class="btn" data-act="create">새 방 만들기</button>
    <div class="divider">또는 친구 방에 입장</div>
    <div class="field"><label>방 코드</label>
      <input id="in-code" class="input" maxlength="4" placeholder="예: AB12" style="text-transform:uppercase;letter-spacing:4px"
        value="${esc(ui.code)}" data-bind="code"></div>
    <button class="btn gray" data-act="join">입장하기</button>
    <div class="card" style="margin-top:28px">${howTo()}</div>
  </div>`;
}

function howTo() {
  return `<div class="howto">
    <h3>📖 게임 방법</h3>
    <p>• 7개 종목은 각각 <b>숨겨진 주가 변동 규칙</b>을 하나씩 갖고 있어요. 매 라운드 종료 시 그 라운드의 데이터로 규칙이 판정돼 다음 라운드 주가가 정해져요.</p>
    <p>• 라운드 중에는 가격이 고정이고, 1주 단위로 자유롭게 사고팔 수 있어요.</p>
    <p>• 규칙 카드는 빈칸(□)으로 가려져 있고 <b>4·8·12라운드</b>에 조금씩, <b>16라운드</b>에 전부 공개돼요.</p>
    <p>• <b>🤫 시크릿</b> (1인 1회 무료): 한 종목을 다음 라운드부터 2라운드 동안 가격·거래정보를 가려요. 가려진 동안엔 모두의 자산도 숨겨져요. 누가 썼는지는 비밀!</p>
    <p>• <b>🛒 정보 상점</b>: 돈을 내고 규칙 조각 · 실시간 동향 · 염탐을 살 수 있어요. 가격은 내 총자산에 비례해요.</p>
    <p>• 시작 자금 10만 원. 목표는 <b>1,000만 원</b>! 최종 순위는 마지막 라운드 후 총자산으로 정해요 (동점이면 게임 중 최저 자산이 높은 사람이 승리).</p>
  </div>`;
}

function renderLobby() {
  const me = V.me;
  const link = `${location.origin}/?code=${V.code}`;
  return `<div class="wrap home">
    <div class="logo">블라인드<span>마켓</span></div>
    <div class="tagline">친구들이 입장하면 방장이 시작해요</div>
    <div class="card" style="text-align:center">
      <div class="sub small">방 코드</div>
      <div class="code-big">${esc(V.code)}</div>
      <button class="btn sm gray" data-act="copy" data-text="${esc(link)}" style="margin-top:8px">🔗 초대 링크 복사</button>
    </div>
    <div class="card">
      <h3>참가자 ${V.players.length}/10</h3>
      <ul class="plist">${V.players.map((p) => `<li><span><span class="dot ${p.connected ? '' : 'off'}"></span>${esc(p.name)}${p.isHost ? '<span class="badge host">방장</span>' : ''}${p.me ? '<span class="badge">나</span>' : ''}</span></li>`).join('')}</ul>
    </div>
    <div class="card">
      <h3>설정</h3>
      ${me.isHost ? `<div class="row">
        <div class="field"><label>라운드 시간(초)</label><input id="set-sec" class="input" type="number" inputmode="numeric" value="${V.settings.roundSeconds}"></div>
        <div class="field"><label>라운드 수</label><input id="set-rounds" class="input" type="number" inputmode="numeric" value="${V.settings.totalRounds}"></div>
      </div><button class="btn sm gray" data-act="save-settings">설정 저장</button>`
      : `<div class="sub">라운드 ${V.settings.roundSeconds}초 × ${V.settings.totalRounds}라운드</div>`}
    </div>
    ${me.isHost
      ? `<button class="btn" data-act="start" ${V.players.length < 2 ? 'disabled' : ''}>게임 시작 (${V.players.length}명)</button>`
      : '<div class="card sub" style="text-align:center">방장이 게임을 시작하길 기다리는 중…</div>'}
    <button class="btn gray" data-act="leave" style="margin-top:10px">나가기</button>
    <div class="card" style="margin-top:20px">${howTo()}</div>
  </div>`;
}

function renderTop() {
  const phase = V.phase === 'trading' ? '거래 중' : '주가 변동 정산 중';
  return `<div class="top">
    ${V.paused ? '<div class="pause-banner">⏸ 일시정지됨</div>' : ''}
    <div class="top-row">
      <span class="round-tag">ROUND ${Math.min(V.round, V.settings.totalRounds)} / ${V.settings.totalRounds}</span>
      <div><div class="timer" id="timer">-:--</div><div class="phase-note">${phase}</div></div>
    </div>
  </div>`;
}

function goalPct(total) {
  if (total == null) return null;
  const r = Math.log(Math.max(total, 1) / V.startCash) / Math.log(V.goal / V.startCash);
  return Math.max(0, Math.min(1, r)) * 100;
}

function renderSummary() {
  const me = V.me;
  const ret = me.total == null ? null : ((me.total - V.startCash) / V.startCash) * 100;
  const gp = goalPct(me.total);
  return `<div class="summary">
    <div class="label">${esc(me.name)}님의 총자산 · ${me.rank}위</div>
    <div class="total num">${won(me.total)}</div>
    <div class="meta"><span>현금 <b class="num" style="color:var(--text)">${won(me.cash)}</b></span>
      <span>수익률 <b class="${cls(ret)}">${ret == null ? '???' : pctTxt(ret)}</b></span></div>
    <div class="goal"><div class="goal-bar"><div class="goal-fill" style="width:${gp ?? 0}%"></div></div>
      <div class="goal-txt"><span>🎯 목표 1,000만 원</span><span>${me.total == null ? '시크릿 발동 중 🤫' : me.total >= V.goal ? '달성! 🏆' : `${(V.goal / me.total).toFixed(1)}배 남음`}</span></div></div>
    ${V.hideAssets ? '<div class="small sub" style="margin-top:6px">🤫 시크릿이 발동 중이라 자산이 가려져 있어요</div>' : ''}
  </div>`;
}

function renderMarket() {
  return `${renderSummary()}
    <div class="section-title"><span>종목 ${V.stocks.length}</span><span>현재가 · 등락</span></div>
    <div class="stock-list">${V.stocks.map((s) => {
      const c = changePct(s);
      return `<button class="stock-item" data-act="open" data-sid="${s.id}">
        <div class="si-left"><div class="si-icon" style="background:${stockColor(s)}22;color:${stockColor(s)}">${esc(s.name[0])}</div>
          <div style="min-width:0"><div class="si-name">${esc(s.name)}${s.hidden ? '<span class="secret-chip">🤫 시크릿</span>' : ''}</div>
          <div class="si-hold">${s.myQty ? `${num(s.myQty)}주 보유` : '&nbsp;'}</div></div></div>
        <div class="si-right"><div class="si-price">${won(s.price)}</div>
          <div class="si-chg ${cls(c)}">${s.hidden ? '???' : c == null ? '-' : pctTxt(c)}</div></div>
      </button>`;
    }).join('')}</div>`;
}

function chartSvg(s) {
  const W = 340, H = 210, padL = 8, padR = 52, padT = 14, padB = 22;
  const pts = s.history;
  const total = V.settings.totalRounds + 1;
  const vals = pts.map((p) => p.price).filter((p) => p != null);
  if (!vals.length) return '<div class="sub" style="text-align:center;padding:60px 0">🤫 가려진 데이터</div>';
  let min = Math.min(...vals), max = Math.max(...vals);
  if (min === max) { min *= 0.9; max *= 1.1; }
  const span = max - min;
  min -= span * 0.08; max += span * 0.08;
  const x = (r) => padL + ((r - 1) / Math.max(1, total - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - min) / (max - min)) * (H - padT - padB);
  const first = vals[0], last = vals[vals.length - 1];
  const color = last >= first ? 'var(--up)' : 'var(--down)';

  // 가려진 구간에서 선 끊기
  const segs = [];
  let cur = [];
  for (const p of pts) {
    if (p.price == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(p);
  }
  if (cur.length) segs.push(cur);
  const lines = segs.map((sg) => `<polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"
      points="${sg.map((p) => `${x(p.round).toFixed(1)},${y(p.price).toFixed(1)}`).join(' ')}"/>`).join('');
  const dots = pts.map((p) => (p.price == null
    ? `<text x="${x(p.round)}" y="${H / 2}" fill="#7c5cff" font-size="12" text-anchor="middle">?</text>`
    : `<circle cx="${x(p.round)}" cy="${y(p.price)}" r="2.6" fill="${color}"/>`)).join('');
  const grid = [0, 0.5, 1].map((f) => {
    const v = min + (max - min) * (1 - f);
    const yy = padT + f * (H - padT - padB);
    return `<line x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}" stroke="#262a33" stroke-dasharray="3 4"/>
      <text x="${W - padR + 6}" y="${yy + 4}" fill="#8b93a1" font-size="10">${shortMoney(v)}</text>`;
  }).join('');
  const xl = [1, Math.ceil(total / 2), total].map((r) => `<text x="${x(r)}" y="${H - 5}" fill="#8b93a1" font-size="10" text-anchor="middle">${r > V.settings.totalRounds ? '종료' : `R${r}`}</text>`).join('');
  const nowX = x(Math.min(V.round, total));
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}
    <line x1="${nowX}" x2="${nowX}" y1="${padT}" y2="${H - padB}" stroke="#3a3f4b"/>
    ${lines}${dots}${xl}</svg>`;
}

function ruleCard(s) {
  const r = s.rule;
  return `<div class="rule-card">
    <div class="rt"><span>📜 주가 규칙${r.type ? ` · ${esc(r.type)}` : ''}</span><span>${r.revealed}/${r.total} 공개</span></div>
    <div class="rx">${r.segments.map((g) => (g.masked ? `<span class="masked">${esc(g.t)}</span>` : esc(g.t))).join('')}</div>
  </div>`;
}

function renderDetail() {
  const s = V.stocks.find((x) => x.id === ui.detail);
  if (!s) return '';
  const c = changePct(s);
  const value = s.price == null ? null : s.price * s.myQty;
  const pnl = value == null || !s.myQty ? null : value - s.myCost;
  const avg = s.myQty ? s.myCost / s.myQty : null;
  const rows = s.stats.slice().reverse().map((st) => {
    const h = s.history.find((x) => x.round === st.round);
    return st.hidden
      ? `<tr><td>R${st.round}</td><td colspan="4" style="text-align:center;color:#7c5cff">🤫 가려짐</td></tr>`
      : `<tr><td>R${st.round}</td><td>${num(h?.price)}</td><td>${num(st.buy)}</td><td>${num(st.sell)}</td><td>${st.holders}명</td></tr>`;
  }).join('');
  const trading = V.phase === 'trading' && !V.paused;
  return `<div class="sheet">
    <div class="sheet-head"><button class="back" data-act="close">‹</button><div class="t">${esc(s.name)}</div>
      ${s.hidden ? '<span class="secret-chip">🤫 시크릿 발동 중</span>' : ''}</div>
    <div class="d-price"><div class="p">${won(s.price)}</div>
      <div class="${cls(c)} small">${s.hidden ? '가격이 가려졌어요' : c == null ? '시작가' : `지난 라운드 대비 ${pctTxt(c)}`}</div></div>
    <div class="chart-box">${chartSvg(s)}</div>
    <div style="padding:8px 14px">
      <div class="card"><h3>내 보유</h3>
        <div class="mypos">
          <div><div class="k">보유 수량</div><div class="v">${num(s.myQty)}주</div></div>
          <div><div class="k">평가 금액</div><div class="v">${s.myQty ? won(value) : '-'}</div></div>
          <div><div class="k">평균 매수가</div><div class="v">${avg ? won(avg) : '-'}</div></div>
          <div><div class="k">평가 손익</div><div class="v ${cls(pnl)}">${pnl == null ? (s.myQty ? '???' : '-') : `${pnl > 0 ? '+' : ''}${won(pnl)}`}</div></div>
        </div></div>
      ${ruleCard(s)}
      ${s.live ? `<div class="card"><h3>📡 이번 라운드 실시간 동향</h3>
        <div class="kv"><span class="k">매수량</span><span class="num">${num(s.live.buy)}주</span></div>
        <div class="kv"><span class="k">매도량</span><span class="num">${num(s.live.sell)}주</span></div>
        <div class="kv"><span class="k">거래 건수</span><span class="num">${num(s.live.trades)}건</span></div>
        <div class="kv"><span class="k">현재 보유자</span><span class="num">${s.live.holders}명</span></div></div>` : ''}
      <div class="card"><h3>라운드별 기록</h3>
        ${rows ? `<table class="stats"><tr><th>라운드</th><th>가격</th><th>매수</th><th>매도</th><th>보유자</th></tr>${rows}</table>`
          : '<div class="sub small">첫 라운드가 끝나면 기록이 쌓여요</div>'}
      </div>
      ${!V.me.secretUsed && !V.pendingSecret && V.round < V.settings.totalRounds
        ? `<button class="btn gray" data-act="secret" data-sid="${s.id}" ${trading ? '' : 'disabled'}>🤫 이 종목에 시크릿 사용 (1회)</button>` : ''}
    </div>
    <div class="order-bar">
      <button class="btn blue" data-act="order" data-side="sell" ${trading && s.myQty ? '' : 'disabled'}>매도</button>
      <button class="btn red" data-act="order" data-side="buy" ${trading ? '' : 'disabled'}>매수</button>
    </div>
    ${ui.order ? renderOrder(s) : ''}
  </div>`;
}

function maxQty(s, side) {
  if (side === 'sell') return s.myQty;
  if (s.price == null) return null;
  return Math.floor(V.me.cash / s.price);
}

function renderOrder(s) {
  const o = ui.order;
  const isBuy = o.side === 'buy';
  const q = Number(o.qty) || 0;
  const mx = maxQty(s, o.side);
  const amount = s.price == null ? null : s.price * q;
  return `<div class="backdrop" data-act="close-order"></div>
  <div class="panel">
    <h3 class="${isBuy ? 'up' : 'down'}">${esc(s.name)} ${isBuy ? '매수' : '매도'}</h3>
    <div class="sub small" style="margin-bottom:12px">현재가 ${won(s.price)} · ${isBuy ? `주문 가능 ${mx == null ? '???' : num(mx)}주` : `보유 ${num(s.myQty)}주`}</div>
    <input id="in-qty" class="input qty-input num" type="text" inputmode="numeric" autocomplete="off" placeholder="수량" value="${esc(o.qty)}" data-bind="qty">
    <div class="chips">
      <button class="chip" data-act="qty-add" data-n="1">+1</button>
      <button class="chip" data-act="qty-add" data-n="10">+10</button>
      <button class="chip" data-act="qty-add" data-n="100">+100</button>
      <button class="chip" data-act="qty-pct" data-p="50">50%</button>
      <button class="chip" data-act="qty-pct" data-p="100">최대</button>
    </div>
    <div class="kv"><span class="k">예상 ${isBuy ? '주문' : '판매'} 금액</span><b class="num">${won(amount)}</b></div>
    ${s.price == null ? '<div class="small" style="color:#b6a6ff;margin-top:4px">🤫 가격이 가려진 종목이에요. 현금이 부족하면 주문이 거절돼요.</div>' : ''}
    <div class="row" style="margin-top:14px">
      <button class="btn gray" data-act="close-order">취소</button>
      <button class="btn ${isBuy ? 'red' : 'blue'}" data-act="submit-order" ${q > 0 && !ui.busy ? '' : 'disabled'}>${isBuy ? '매수하기' : '매도하기'}</button>
    </div>
  </div>`;
}

function renderShop() {
  const me = V.me;
  const sp = me.shopPrices;
  const trading = V.phase === 'trading' && !V.paused;
  const others = V.players.filter((p) => !p.me);
  return `<div style="padding:16px 14px">
    <div class="sub small" style="margin:0 4px 12px">보유 현금 <b class="num" style="color:var(--text)">${won(me.cash)}</b> · 가격은 내 총자산에 비례해요</div>
    <div class="card shop-item"><div class="ic">🔍</div><div class="body">
      <div class="name">규칙 조각</div>
      <div class="desc">선택한 종목 규칙의 빈칸 1개를 나만 먼저 봐요.</div>
      <select id="sel-frag" class="input" data-bind="shopFrag">
        <option value="">종목 선택</option>
        ${V.stocks.map((s) => `<option value="${s.id}" ${ui.shopFrag === s.id ? 'selected' : ''} ${s.rule.revealed >= s.rule.total ? 'disabled' : ''}>${esc(s.name)} (${s.rule.revealed}/${s.rule.total})</option>`).join('')}
      </select>
      <button class="btn sm" data-act="shop" data-item="fragment" ${trading ? '' : 'disabled'}>${won(sp.fragment)}에 구매</button>
    </div></div>
    <div class="card shop-item"><div class="ic">📡</div><div class="body">
      <div class="name">실시간 동향</div>
      <div class="desc">이번 라운드 동안 종목별 매수·매도량, 거래 건수, 보유자 수를 실시간으로 봐요. (종목 상세 화면에 표시)</div>
      <button class="btn sm" data-act="shop" data-item="live" ${trading && !me.hasLive ? '' : 'disabled'}>${me.hasLive ? '이번 라운드 구매 완료' : `${won(sp.live)}에 구매`}</button>
    </div></div>
    <div class="card shop-item"><div class="ic">👀</div><div class="body">
      <div class="name">염탐</div>
      <div class="desc">플레이어 1명의 현재 보유 종목과 수량을 몰래 봐요. (기록 탭에 저장)</div>
      <select id="sel-spy" class="input" data-bind="shopSpy">
        <option value="">대상 선택</option>
        ${others.map((p) => `<option value="${esc(p.name)}" ${ui.shopSpy === p.name ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
      </select>
      <button class="btn sm" data-act="shop" data-item="spy" ${trading ? '' : 'disabled'}>${won(sp.spy)}에 구매</button>
    </div></div>
    <div class="card shop-item"><div class="ic">🤫</div><div class="body">
      <div class="name">시크릿 (무료 · 1회)</div>
      <div class="desc">${me.secretUsed ? '이미 사용했어요.' : V.pendingSecret ? '사용 완료! 다음 라운드부터 적용돼요.' : '종목 상세 화면에서 사용할 수 있어요. 다음 라운드부터 2라운드 동안 그 종목의 정보가 가려져요.'}</div>
    </div></div>
  </div>`;
}

function renderRank() {
  return `<div style="padding:16px 14px">
    <div class="card"><h3>🏆 순위</h3>
      ${V.players.map((p) => `<div class="rank-row ${p.me ? 'me' : ''}">
        <div class="rank-no">${p.rank}</div>
        <div class="nm"><span class="dot ${p.connected ? '' : 'off'}"></span>${esc(p.name)}${p.isHost ? '<span class="badge host">방장</span>' : ''}</div>
        <div class="val">${p.total == null ? '🤫 ???' : won(p.total)}</div></div>`).join('')}
    </div>
    ${V.me.isHost ? `<div class="card"><h3>방장 메뉴</h3><div class="row">
      <button class="btn sm gray" data-act="pause">${V.paused ? '▶ 재개' : '⏸ 일시정지'}</button>
      <button class="btn sm gray" data-act="skip">⏭ ${V.phase === 'trading' ? '라운드 즉시 종료' : '다음 라운드 시작'}</button>
    </div></div>` : ''}
  </div>`;
}

function renderLog() {
  const me = V.me;
  return `<div style="padding:16px 14px">
    <div class="card"><h3>🕵️ 내 정보 기록</h3>
      ${me.intel.length ? me.intel.map((i) => `<div class="log-item">${esc(i.text)}</div>`).join('') : '<div class="sub small">염탐 결과가 여기에 저장돼요</div>'}
    </div>
    <div class="card"><h3>📢 거래소 소식</h3>
      ${V.events.map((e) => `<div class="log-item">${esc(e.text)}</div>`).join('')}
    </div>
  </div>`;
}

function renderResultOverlay() {
  const r = V.lastResult;
  if (!r) return '';
  return `<div class="overlay" data-act="close-result"><div class="result-box">
    <h2>📈 라운드 ${r.round} 결과</h2>
    <div class="sub small" style="text-align:center;margin-bottom:12px">곧 라운드 ${r.round + 1}가 시작돼요</div>
    ${r.changes.map((c) => {
      const s = V.stocks.find((x) => x.id === c.sid);
      if (c.hidden) return `<div class="result-row"><span>${esc(s?.name)}</span><span style="color:#b6a6ff">🤫 ???</span></div>`;
      const p = ((c.newPrice - c.oldPrice) / c.oldPrice) * 100;
      return `<div class="result-row"><span>${esc(s?.name)}</span><span>${num(c.newPrice)} <b class="${cls(p)}">${pctTxt(p)}</b></span></div>`;
    }).join('')}
    <button class="btn gray" style="margin-top:14px">확인</button>
  </div></div>`;
}

function renderGame() {
  const tabs = [['market', '📊', '종목'], ['shop', '🛒', '정보상점'], ['rank', '🏆', '순위'], ['log', '📜', '기록']];
  const body = { market: renderMarket, shop: renderShop, rank: renderRank, log: renderLog }[ui.tab]();
  return `<div class="wrap">
    ${renderTop()}
    <div class="content">${body}</div>
    <nav class="tabs">${tabs.map(([k, ic, t]) => `<button class="tab ${ui.tab === k ? 'on' : ''}" data-act="tab" data-tab="${k}"><span class="ic">${ic}</span>${t}</button>`).join('')}</nav>
    ${ui.detail ? renderDetail() : ''}
    ${ui.resultOpen ? renderResultOverlay() : ''}
  </div>`;
}

function renderEnded() {
  const winner = V.players[0];
  return `<div class="wrap home" style="padding-top:28px">
    <div class="logo" style="text-align:center">🏁 게임 종료</div>
    <div class="tagline" style="text-align:center">우승: <b style="color:var(--gold)">${esc(winner?.name)}</b> · ${won(winner?.total)}</div>
    <div class="card"><h3>최종 순위</h3>
      ${V.players.map((p) => `<div class="rank-row ${p.me ? 'me' : ''}">
        <div class="rank-no">${p.rank === 1 ? '🥇' : p.rank === 2 ? '🥈' : p.rank === 3 ? '🥉' : p.rank}</div>
        <div class="nm">${esc(p.name)}${p.goal ? '<span class="badge gold">🏆 1,000만 달성</span>' : ''}
          <div class="small sub">게임 중 최저 자산 ${won(p.minAssets)}</div></div>
        <div class="val">${won(p.total)}</div></div>`).join('')}
    </div>
    <div class="card"><h3>📜 공개된 규칙</h3>
      ${V.stocks.map((s) => `<div style="margin-bottom:12px"><div style="font-weight:700;margin-bottom:4px">${esc(s.name)} <span class="sub small">· 최종가 ${won(s.price)}</span></div>${ruleCard(s)}</div>`).join('')}
    </div>
    <div class="card"><h3>🤫 시크릿 사용 기록</h3>
      ${V.secrets.length ? V.secrets.map((s) => `<div class="log-item"><b>${esc(s.by)}</b> → ${esc(s.name)} (R${s.from}~R${s.to})</div>`).join('') : '<div class="sub small">아무도 사용하지 않았어요</div>'}
    </div>
    <button class="btn" data-act="new-game">처음으로</button>
  </div>`;
}

// ───────── 타이머 ─────────
function tick() {
  const el = document.getElementById('timer');
  if (!el || !V) return;
  const ms = V.paused ? V.remainingMs : Math.max(0, V.remainingMs - (performance.now() - receivedAt));
  const sec = Math.ceil(ms / 1000);
  el.textContent = `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  el.classList.toggle('warn', V.phase === 'trading' && sec <= 30);
}
setInterval(tick, 250);

// ───────── 이벤트 ─────────
document.addEventListener('input', (e) => {
  const b = e.target.dataset?.bind;
  if (!b) return;
  if (b === 'name') ui.name = e.target.value;
  if (b === 'code') ui.code = e.target.value.toUpperCase();
  if (b === 'qty' && ui.order) { ui.order.qty = e.target.value.replace(/[^0-9]/g, ''); render(); }
});
document.addEventListener('change', (e) => {
  const b = e.target.dataset?.bind;
  if (b === 'shopFrag') ui.shopFrag = e.target.value;
  if (b === 'shopSpy') ui.shopSpy = e.target.value;
});

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const s = ui.detail && V?.stocks.find((x) => x.id === ui.detail);

  switch (act) {
    case 'create':
    case 'join': {
      if (!ui.name.trim()) return toast('닉네임을 입력하세요', true);
      localStorage.setItem('bm_name', ui.name.trim());
      if (act === 'create') await emit('create', { name: ui.name });
      else {
        if (!ui.code.trim()) return toast('방 코드를 입력하세요', true);
        await emit('join', { name: ui.name, code: ui.code });
      }
      break;
    }
    case 'copy': {
      const text = el.dataset.text;
      try { await navigator.clipboard.writeText(text); toast('초대 링크를 복사했어요'); } catch { prompt('링크를 복사하세요', text); }
      break;
    }
    case 'save-settings':
      await emit('settings', { roundSeconds: document.getElementById('set-sec').value, totalRounds: document.getElementById('set-rounds').value });
      toast('설정을 저장했어요');
      break;
    case 'start': await emit('start'); break;
    case 'leave':
      await emit('leave');
      localStorage.removeItem(SESSION_KEY); V = null; history.replaceState(null, '', '/'); render();
      break;
    case 'new-game':
      localStorage.removeItem(SESSION_KEY); V = null; ui.code = ''; history.replaceState(null, '', '/');
      socket.disconnect(); socket.connect(); render();
      break;
    case 'tab': ui.tab = el.dataset.tab; window.scrollTo(0, 0); render(); break;
    case 'open': ui.detail = el.dataset.sid; ui.order = null; render(); document.querySelector('.sheet')?.scrollTo(0, 0); break;
    case 'close': ui.detail = null; ui.order = null; render(); break;
    case 'order': ui.order = { side: el.dataset.side, qty: '' }; render(); break;
    case 'close-order': ui.order = null; render(); break;
    case 'qty-add': ui.order.qty = String((Number(ui.order.qty) || 0) + Number(el.dataset.n)); render(); break;
    case 'qty-pct': {
      const mx = maxQty(s, ui.order.side);
      if (mx == null) return toast('가격이 가려져서 최대 수량을 계산할 수 없어요', true);
      ui.order.qty = String(Math.floor((mx * Number(el.dataset.p)) / 100));
      render();
      break;
    }
    case 'submit-order': {
      ui.busy = true; render();
      const res = await emit('trade', { sid: s.id, side: ui.order.side, qty: Number(ui.order.qty) });
      ui.busy = false;
      if (res.ok) {
        toast(`${s.name} ${num(res.result.qty)}주 ${res.result.side === 'buy' ? '매수' : '매도'} 완료`);
        ui.order = null;
      }
      render();
      break;
    }
    case 'secret': {
      const st = V.stocks.find((x) => x.id === el.dataset.sid);
      if (!confirm(`${st.name}에 시크릿을 사용할까요?\n다음 라운드부터 2라운드 동안 가격·거래 정보가 가려지고, 모두의 자산도 숨겨져요.\n(1회만 사용 가능)`)) return;
      const res = await emit('secret', { sid: st.id });
      if (res.ok) toast('🤫 시크릿 사용 완료!');
      break;
    }
    case 'shop': {
      const item = el.dataset.item;
      let arg;
      if (item === 'fragment') { arg = ui.shopFrag; if (!arg) return toast('종목을 선택하세요', true); }
      if (item === 'spy') { arg = ui.shopSpy; if (!arg) return toast('대상을 선택하세요', true); }
      const res = await emit('shop', { item, arg });
      if (res.ok) toast(res.msg);
      break;
    }
    case 'pause': await emit('pause'); break;
    case 'skip':
      if (confirm(V.phase === 'trading' ? '이번 라운드를 지금 종료할까요?' : '다음 라운드를 바로 시작할까요?')) await emit('skip');
      break;
    case 'close-result':
      ui.resultOpen = false; if (V.lastResult) ui.seenResult = V.lastResult.round; render();
      break;
    default: break;
  }
});

render();
