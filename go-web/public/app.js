// 围棋 AI 网页前端：棋盘渲染 + 与后端通信（棋盘/提子/规则由服务端权威判定）
'use strict';

const LETTERS = 'ABCDEFGHJKLMNOPQRST'; // 跳过 I

// ---------- 状态 ----------
const state = {
  boardSize: 19,
  moves: [],        // [{color:'B'|'W', vertex:'Q16'|'pass'}]
  board: null,      // Int8Array 0空 1黑 2白（来自服务端，含提子）
  lastXY: null,
  aiThinking: false,
  humanColor: 'B',
  analysis: null,
  gameOver: false,
  score: null,      // 数子结果
  ownership: null,  // 领地图
  caps: { B: 0, W: 0 }, // 提子数
};

const $ = (id) => document.getElementById(id);
const canvas = $('board');
const ctx = canvas.getContext('2d');

// ---------- 落子音效（Web Audio 合成木棋"嗒"声，无需音频文件） ----------
let audioCtx = null;
function ensureAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  } catch { return null; }
}

function playStoneSound(isBlack, isPass) {
  if (!$('chk-sound').checked) return;
  const ac = ensureAudio();
  if (!ac) return;
  const t = ac.currentTime;
  if (!isPass) {
    const vol = isBlack ? 0.55 : 0.5;
    // 高频瞬态："嗒"的撞击声
    const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.025), ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    const noise = ac.createBufferSource();
    noise.buffer = buf;
    const nGain = ac.createGain();
    nGain.gain.setValueAtTime(vol, t);
    nGain.gain.exponentialRampToValueAtTime(0.001, t + 0.025);
    const hp = ac.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1200;
    noise.connect(hp);
    hp.connect(nGain);
    nGain.connect(ac.destination);
    noise.start(t);
    // 低频主体：木盘共振
    const dur = 0.16;
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isBlack ? 210 : 185, t);
    osc.frequency.exponentialRampToValueAtTime(105, t + dur);
    const oGain = ac.createGain();
    oGain.gain.setValueAtTime(vol * 0.9, t);
    oGain.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(oGain);
    oGain.connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur);
  } else {
    // 停一手：轻轻一声
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(330, t);
    osc.frequency.exponentialRampToValueAtTime(250, t + 0.12);
    const oGain = ac.createGain();
    oGain.gain.setValueAtTime(0.3, t);
    oGain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    osc.connect(oGain);
    oGain.connect(ac.destination);
    osc.start(t);
    osc.stop(t + 0.12);
  }
}

const idx = (x, y, s) => y * s + x;
const inB = (x, y, s) => x >= 0 && x < s && y >= 0 && y < s;

// ---------- 渲染 ----------
function draw() {
  if (!state.board) return;
  const s = state.boardSize;
  const dpr = window.devicePixelRatio || 1;
  const css = canvas.clientWidth || 600;
  canvas.width = css * dpr;
  canvas.height = css * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const W = css;
  const pad = 26;
  const cell = (W - 2 * pad) / (s - 1);

  // 棋盘木色（渐变 + 边缘暗角）
  const wood = ctx.createLinearGradient(0, 0, W, W);
  wood.addColorStop(0, '#e8c67e');
  wood.addColorStop(0.55, '#dab25f');
  wood.addColorStop(1, '#c69743');
  ctx.fillStyle = wood;
  ctx.fillRect(0, 0, W, W);
  const vig = ctx.createRadialGradient(W / 2, W / 2, W * 0.28, W / 2, W / 2, W * 0.74);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(55,36,10,0.25)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, W);

  ctx.strokeStyle = '#5a4632';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < s; i++) {
    const p = pad + i * cell;
    ctx.moveTo(pad, p); ctx.lineTo(W - pad, p);
    ctx.moveTo(p, pad); ctx.lineTo(p, W - pad);
  }
  ctx.stroke();

  const starSets = {
    9: [[2,2],[6,2],[2,6],[6,6],[4,4]],
    13: [[3,3],[9,3],[3,9],[9,9],[6,6]],
    19: [[3,3],[9,3],[15,3],[3,9],[9,9],[15,9],[3,15],[9,15],[15,15]],
  };
  ctx.fillStyle = '#5a4632';
  for (const [sx, sy] of (starSets[s] || [])) {
    ctx.beginPath();
    ctx.arc(pad + sx * cell, pad + sy * cell, cell * 0.12, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = '#5a4632';
  ctx.font = '11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < s; i++) {
    ctx.fillText(LETTERS[i], pad + i * cell, W - pad + 16);
    ctx.fillText(String(s - i), pad - 16, pad + i * cell);
  }

  // 领地图（数子时显示）
  if (state.ownership && state.ownership.length === s * s) {
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        const v = state.ownership[y * s + x];
        if (Math.abs(v) < 0.2) continue;
        ctx.fillStyle = v > 0 ? 'rgba(20,20,20,' + (Math.abs(v) * 0.38).toFixed(3) + ')' : 'rgba(255,255,255,' + (Math.abs(v) * 0.42).toFixed(3) + ')';
        ctx.fillRect(pad + x * cell - cell / 2, pad + y * cell - cell / 2, cell, cell);
      }
    }
  }

  // 棋子
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      const v = state.board[idx(x, y, s)];
      if (v) drawStone(pad + x * cell, pad + y * cell, cell * 0.46, v === 1 ? '#111' : '#f5f5f5', v === 1);
    }
  }

  // 最后一手标记
  if (state.lastXY && !state.gameOver) {
    const [lx, ly] = state.lastXY;
    const px = pad + lx * cell, py = pad + ly * cell;
    ctx.fillStyle = state.board[idx(lx, ly, s)] === 1 ? '#fff' : '#111';
    ctx.beginPath();
    ctx.arc(px, py, cell * 0.16, 0, Math.PI * 2);
    ctx.fill();
  }

  // 候选点分析标签
  if ($('chk-show-cands').checked && state.analysis && state.analysis.topMoves) {
    for (const t of state.analysis.topMoves) {
      const xy = vertexToXY(t.move, s);
      if (!xy) continue;
      const px = pad + xy[0] * cell, py = pad + xy[1] * cell;
      const pct = (t.winrate * 100).toFixed(1);
      ctx.fillStyle = 'rgba(20,20,20,.78)';
      ctx.beginPath();
      ctx.roundRect(px - 26, py - 11, 52, 22, 4);
      ctx.fill();
      ctx.fillStyle = t.order === 0 ? '#ffd75e' : '#e6e6e6';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(pct + '%', px, py + 1);
    }
  }

  // 悬停指示（按人的颜色显示）
  if (hover && !state.aiThinking && !state.gameOver) {
    const px = pad + hover[0] * cell, py = pad + hover[1] * cell;
    if (state.board[idx(hover[0], hover[1], s)] === 0) {
      const isBlack = state.humanColor === 'B';
      ctx.globalAlpha = 0.45;
      drawStone(px, py, cell * 0.46, isBlack ? '#111' : '#f5f5f5', isBlack);
      ctx.globalAlpha = 1;
    }
  }
}

function drawStone(x, y, r, color, isBlack) {
  ctx.save();
  // 棋子投影，增强立体感
  ctx.shadowColor = 'rgba(0,0,0,.45)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetY = 2.5;
  const g = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, r * 0.15, x, y, r);
  if (isBlack) {
    g.addColorStop(0, '#4a4a4a');
    g.addColorStop(1, '#0a0a0a');
  } else {
    g.addColorStop(0, '#ffffff');
    g.addColorStop(1, '#d8d8d8');
  }
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = isBlack ? '#000' : '#b0b0b0';
  ctx.lineWidth = 0.8;
  ctx.stroke();
}

// ---------- 坐标转换 ----------
function vertexToXY(v, s) {
  if (v === 'pass') return null;
  const m = /^([A-HJ-Z])(\d{1,2})$/i.exec(v);
  if (!m) return null;
  const x = LETTERS.indexOf(m[1].toUpperCase());
  const y = parseInt(m[2], 10) - 1;
  if (x < 0 || x >= s || y < 0 || y >= s) return null;
  return [x, y];
}
const xyToVertex = (x, y) => LETTERS[x] + String(y + 1);

// ---------- 与后端通信 ----------
async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok && data.error) throw new Error(data.error);
  return data;
}

// ---------- 对局操作 ----------
function showMsg(t) { $('msg').textContent = t || ''; }

function setStatus(text, busy) {
  $('status-text').textContent = text;
  $('status-bar').classList.toggle('busy', !!busy);
}

function updateStatusBar() {
  const caps = state.caps || { B: 0, W: 0 };
  $('status-caps').textContent = '提子 黑 ' + caps.B + ' : 白 ' + caps.W;
  if (state.gameOver && state.score) {
    const s = state.score;
    const winner = s.lead > 0 ? '黑' : (s.lead < 0 ? '白' : '和棋');
    setStatus('对局结束：' + winner + '胜');
    $('status-winrate').textContent = '黑 ' + fmtArea(s.blackArea) + ' 子 : 白 ' + fmtArea(s.whiteArea) + ' 子';
    $('status-score').textContent = '结果 ' + s.result;
    return;
  }
  const a = state.analysis;
  if (a && a.winrate != null) {
    $('status-winrate').textContent = '黑胜率 ' + (a.winrate * 100).toFixed(1) + '%';
    $('status-score').textContent = (a.scoreLead != null ? '目差 ' + (a.scoreLead >= 0 ? '+' : '') + a.scoreLead.toFixed(1) : '') + (a.visits != null ? ' · ' + a.visits + ' visits' : '');
  } else {
    $('status-winrate').textContent = '';
    $('status-score').textContent = '';
  }
}

function fmtArea(v) {
  return (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
}

function renderMoveList() {
  const ol = $('move-list');
  ol.innerHTML = '';
  state.moves.forEach((m, i) => {
    const li = document.createElement('li');
    const colorName = m.color === 'B' ? '黑' : '白';
    const v = m.vertex === 'pass' ? '停一手' : m.vertex;
    li.innerHTML = `<b>${i + 1}.</b> ${colorName} ${v}`;
    ol.appendChild(li);
  });
  ol.scrollTop = ol.scrollHeight;
}

function setThinking(t) {
  state.aiThinking = t;
  if (!state.gameOver) {
    setStatus(t ? 'AI 思考中…' : '轮到你（' + (state.humanColor === 'B' ? '黑' : '白') + '）', t);
  }
  updateStatusBar();
}

// 从服务端拉取真实棋盘（含提子），前端只做渲染
let lastMovesLen = 0; // 用于检测新手并播放落子音效
async function refreshState() {
  const r = await api('state');
  state.boardSize = r.boardSize;
  state.moves = r.moves;
  state.board = Int8Array.from(r.board);
  state.caps = r.caps || { B: 0, W: 0 };
  state.lastXY = null;
  for (let i = state.moves.length - 1; i >= 0; i--) {
    if (state.moves[i].vertex !== 'pass') {
      const xy = vertexToXY(state.moves[i].vertex, state.boardSize);
      if (xy) { state.lastXY = xy; break; }
    }
  }
  // 有新落子（人数增加）时播放音效；悔棋/新对局（人数减少）不播
  if (r.moves.length > lastMovesLen && r.moves.length > 0) {
    const last = r.moves[r.moves.length - 1];
    playStoneSound(last.color === 'B', last.vertex === 'pass');
  }
  lastMovesLen = r.moves.length;
  renderMoveList();
}

async function undo() {
  if (state.aiThinking || state.gameOver) return;
  if (!state.moves.length) { showMsg('没有可悔的棋'); return; }
  const last = state.moves[state.moves.length - 1];
  const n = last.color !== state.humanColor ? 2 : 1;
  try {
    await api('undo', { n });
    await refreshState();
    state.analysis = null;
    draw();
    updateStatusBar();
    showMsg('');
  } catch (e) { showMsg(e.message); }
}

async function playHuman(vertex) {
  if (state.aiThinking || state.gameOver) return;
  if (vertex !== 'pass') {
    const xy = vertexToXY(vertex, state.boardSize);
    if (!xy) { showMsg('非法坐标'); return; }
    // 快速本地检查（棋盘来自服务端，占用判断准确；提子/禁入点/打劫由服务端判定）
    if (state.board[idx(xy[0], xy[1], state.boardSize)] !== 0) {
      showMsg('该点已有棋子');
      return;
    }
  }
  try {
    await api('play', { vertex });
    await refreshState();
    draw();
    showMsg('');
    updateStatusBar();
    await aiMove();
  } catch (e) { showMsg(e.message); }
}

async function aiMove() {
  if (state.aiThinking || state.gameOver) return;
  const maxVisits = parseInt($('sel-visits').value, 10);
  setThinking(true);
  try {
    const r = await api('ai-move', { maxVisits });
    await refreshState();
    state.analysis = r.analysis;
    if (r.move.vertex === 'pass') showMsg(r.move.color === 'W' ? 'AI（白）停一手' : 'AI（黑）停一手');
    draw();
    updateStatusBar();
    maybeGameEnd();
  } catch (e) {
    showMsg('AI 出错: ' + e.message);
  } finally {
    setThinking(false);
    draw();
  }
}

async function newGame() {
  if (state.aiThinking) return;
  const size = parseInt($('sel-size').value, 10);
  try {
    await api('new-game', { boardSize: size });
    state.boardSize = size;
    state.analysis = null;
    state.gameOver = false;
    state.score = null;
    state.ownership = null;
    // 开局选择：执黑（先行）或执白（后行，AI 先下黑棋）
    state.humanColor = $('sel-color').value === 'W' ? 'W' : 'B';
    hideScoreModal();
    await refreshState();
    draw();
    updateStatusBar();
    showMsg('');
    // 执白时由 AI 先下黑棋
    if (state.humanColor === 'W') await aiMove();
  } catch (e) { showMsg(e.message); }
}

async function doAnalyze() {
  if (state.aiThinking) return;
  const maxVisits = parseInt($('sel-visits').value, 10);
  try {
    const r = await api('analyze', { maxVisits });
    state.analysis = { winrate: r.winrate, scoreLead: r.scoreLead, visits: r.visits, topMoves: r.topMoves };
    draw();
    updateStatusBar();
  } catch (e) { showMsg('分析失败: ' + e.message); }
}

// ---------- 数子 ----------
function maybeGameEnd() {
  const n = state.moves.length;
  if (n >= 2 && state.moves[n - 1].vertex === 'pass' && state.moves[n - 2].vertex === 'pass') {
    state.gameOver = true;
    requestScore();
  }
}

async function requestScore() {
  const maxVisits = Math.min(parseInt($('sel-visits').value, 10), 200);
  showScoreModal('计分中…');
  try {
    const r = await api('score', { maxVisits });
    state.score = {
      result: r.result,
      lead: r.lead,
      blackArea: r.blackArea,
      whiteArea: r.whiteArea,
      total: r.total,
      komi: r.komi,
    };
    state.ownership = r.ownership;
    state.analysis = { winrate: r.winrate, topMoves: r.topMoves };
    draw();
    updateStatusBar();
    renderScoreModal();
  } catch (e) {
    showScoreModal('计分失败：' + e.message);
    state.gameOver = false;
  }
}

function renderScoreModal() {
  const s = state.score;
  if (!s) return;
  const winner = s.lead > 0 ? '黑胜' : (s.lead < 0 ? '白胜' : '和棋');
  const half = s.total / 2;
  const margin = Math.abs(s.lead);
  let title = `${winner}`;
  if (s.lead !== 0) title += ` ${fmtArea(margin)} 目`;
  $('score-result').textContent = title;
  const b = fmtArea(s.blackArea), w = fmtArea(s.whiteArea);
  $('score-detail').innerHTML =
    `黑 ${b} 子 : 白 ${w} 子（共 ${s.total} 点，贴目 ${s.komi}）<br>` +
    (s.lead !== 0
      ? `${winner === '黑胜' ? '黑' : '白'}超过半数 ${fmtArea(margin)} 子（${half} 子）`
      : '双方相等');
}

function showScoreModal(text) {
  $('score-modal').classList.remove('hidden');
  if (text) {
    $('score-result').textContent = text;
    $('score-detail').textContent = '';
  }
}
function hideScoreModal() {
  $('score-modal').classList.add('hidden');
  state.ownership = null;
  draw();
}

// 同意：结束对局
function agreeScore() {
  hideScoreModal();
  state.gameOver = true;
  updateStatusBar();
  showMsg('对局结束：' + (state.score.lead > 0 ? '黑胜' : (state.score.lead < 0 ? '白胜' : '和棋')));
}

// 拒绝：撤回双方停一手，继续对局
async function rejectScore() {
  hideScoreModal();
  state.gameOver = false;
  state.score = null;
  const n = Math.min(2, state.moves.length);
  try {
    await api('undo', { n });
    await refreshState();
    state.analysis = null;
    draw();
    updateStatusBar();
    showMsg('继续对局');
  } catch (e) { showMsg(e.message); }
}

// ---------- 模型切换 ----------
async function switchModel(name) {
  try {
    await api('model', { name });
    showMsg('已切换模型：' + name + '（引擎加载中…）');
    setStatus('引擎加载中…', true);
  } catch (e) {
    showMsg(e.message);
  }
}

// ---------- 事件 ----------
let hover = null;

canvas.addEventListener('click', (ev) => {
  ensureAudio(); // 在用户手势中初始化音频（浏览器自动播放策略）
  const rect = canvas.getBoundingClientRect();
  const s = state.boardSize;
  const pad = 26;
  const cell = (rect.width - 2 * pad) / (s - 1);
  const mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
  const x = Math.round((mx - pad) / cell);
  const y = Math.round((my - pad) / cell);
  if (!inB(x, y, s)) return;
  const dist = Math.hypot(mx - (pad + x * cell), my - (pad + y * cell));
  if (dist > cell * 0.55) return;
  playHuman(xyToVertex(x, y));
});

canvas.addEventListener('mousemove', (ev) => {
  const rect = canvas.getBoundingClientRect();
  const s = state.boardSize;
  const pad = 26;
  const cell = (rect.width - 2 * pad) / (s - 1);
  const x = Math.round((ev.clientX - rect.left - pad) / cell);
  const y = Math.round((ev.clientY - rect.top - pad) / cell);
  hover = inB(x, y, s) ? [x, y] : null;
  draw();
});
canvas.addEventListener('mouseleave', () => { hover = null; draw(); });

$('btn-new').addEventListener('click', newGame);
$('btn-undo').addEventListener('click', undo);
$('btn-pass').addEventListener('click', () => { ensureAudio(); playHuman('pass'); });
$('btn-ai').addEventListener('click', () => { if (!state.aiThinking && !state.gameOver) aiMove(); });
$('btn-score').addEventListener('click', () => { if (!state.aiThinking) requestScore(); });
$('btn-score-agree').addEventListener('click', agreeScore);
$('btn-score-reject').addEventListener('click', rejectScore);
$('chk-show-cands').addEventListener('change', () => { if ($('chk-show-cands').checked) doAnalyze(); else { state.analysis = null; draw(); } });
$('sel-size').addEventListener('change', newGame);
$('sel-color').addEventListener('change', newGame); // 切换执黑/执白 → 立即开始新对局
$('sel-model').addEventListener('change', (e) => switchModel(e.target.value));

window.addEventListener('resize', draw);

// ---------- 启动 ----------
(async function init() {
  try {
    const h = await api('health');
    if (!h.ok) throw new Error('引擎未就绪');
    await refreshState();
    draw();
    setStatus('就绪，轮到你（' + (state.humanColor === 'B' ? '黑' : '白') + '）先行');
  } catch (e) {
    setStatus('后端未就绪: ' + e.message);
  }
})();
