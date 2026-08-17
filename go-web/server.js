// 围棋 AI 网页应用后端
// 负责：启动 KataGo analysis 引擎（JSONL 协议）、维护对局状态、GTP 计分、REST API、托管静态页面
'use strict';

const { spawn } = require('child_process');
const readline = require('readline');
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8787;
const HOST = process.env.HOST || '127.0.0.1';

// 优先使用 AVX2 版本（i7-13700H 等现代 CPU 快约 1.7 倍），否则回退普通 eigen
const BIN_DIR = fs.existsSync(path.join(__dirname, '..', 'katago', 'bin-avx2', 'katago.exe'))
  ? path.join(__dirname, '..', 'katago', 'bin-avx2')
  : path.join(__dirname, '..', 'katago', 'bin');
const KATAGO_EXE = path.join(BIN_DIR, 'katago.exe');
const GTP_CFG = path.join(BIN_DIR, 'default_gtp.cfg');
const CFG_FILE = path.join(__dirname, 'web_analysis.cfg');
const PUBLIC_DIR = path.join(__dirname, 'public');

// 每手搜索的硬性时间上限（秒）：与 web_analysis.cfg 的 maxTime 保持一致，
// 保证任何 AI 落子 ≤ 12 秒 + 通信开销 < 15 秒
const MAX_SEARCH_TIME = 12;

// 可用模型：b18（快）/ b28（强）
const MODELS = {
  b18: path.join(__dirname, '..', 'katago', 'model.bin.gz'),
  b28: path.join(__dirname, '..', 'katago', 'model-b28.bin.gz'),
};
let modelName = 'b28';

// GTP 计分引擎固定用 b18：加载快（~2 秒）、省内存（~500MB vs b28 的 ~1.5GB），
// 数子只需规则引擎 + 死子判断，b18 完全够用，避免与 b28 分析引擎同时占内存导致换页卡死
const SCORE_MODEL = MODELS.b18;

// ---------- 对局状态 ----------
let game = {
  boardSize: 19,
  komi: 7.5,
  rules: 'chinese',
  moves: [],        // [{color:'B'|'W', vertex:'Q16'|'pass'}]
  board: null,      // Int8Array 0空 1黑 2白（服务端权威，含提子）
  snapshots: [],    // 每手后的局面快照（打劫检测）
  caps: { B: 0, W: 0 }, // 提子数
};

const LETTERS = 'ABCDEFGHJKLMNOPQRST'; // 跳过 I

function vertexToXY(vertex, size) {
  if (vertex === 'pass') return null;
  const m = /^([A-HJ-Z])(\d{1,2})$/i.exec(vertex);
  if (!m) return null;
  const x = LETTERS.indexOf(m[1].toUpperCase());
  const y = parseInt(m[2], 10) - 1;
  if (x < 0 || x >= size || y < 0 || y >= size) return null;
  return [x, y];
}

function nextColor() {
  return game.moves.length % 2 === 0 ? 'B' : 'W';
}

// ---------- 提子规则引擎（服务端权威） ----------
function neighborsOf(x, y, s) {
  const r = [];
  if (x > 0) r.push([x - 1, y]);
  if (x < s - 1) r.push([x + 1, y]);
  if (y > 0) r.push([x, y - 1]);
  if (y < s - 1) r.push([x, y + 1]);
  return r;
}

function floodGroup(board, s, x, y) {
  const color = board[y * s + x];
  const seen = new Uint8Array(s * s);
  const group = [];
  const stack = [[x, y]];
  seen[y * s + x] = 1;
  while (stack.length) {
    const [cx, cy] = stack.pop();
    group.push([cx, cy]);
    for (const [nx, ny] of neighborsOf(cx, cy, s)) {
      const ni = ny * s + nx;
      if (!seen[ni] && board[ni] === color) { seen[ni] = 1; stack.push([nx, ny]); }
    }
  }
  return group;
}

function libCount(board, s, group) {
  const libs = new Set();
  for (const [x, y] of group) {
    for (const [nx, ny] of neighborsOf(x, y, s)) {
      if (board[ny * s + nx] === 0) libs.add(ny * s + nx);
    }
  }
  return libs.size;
}

// 在 board 上落子（直接修改 board，提子已移除）。
// 返回 {ok:true, captured} 或 {ok:false, reason}
function applyMove(board, s, x, y, color) {
  const i = y * s + x;
  if (board[i] !== 0) return { ok: false, reason: '该点已有棋子' };
  board[i] = color;
  const opp = color === 1 ? 2 : 1;
  let captured = 0;
  for (const [nx, ny] of neighborsOf(x, y, s)) {
    if (board[ny * s + nx] === opp) {
      const g = floodGroup(board, s, nx, ny);
      if (libCount(board, s, g) === 0) {
        captured += g.length;
        for (const [gx, gy] of g) board[gy * s + gx] = 0;
      }
    }
  }
  const own = floodGroup(board, s, x, y);
  if (libCount(board, s, own) === 0) {
    board[i] = 0; // 还原
    return { ok: false, reason: '禁入点（自杀）' };
  }
  return { ok: true, captured };
}

// 从棋谱重放，重建棋盘/提子数/快照（悔棋、新对局、劫还原用）
function rebuildFromMoves() {
  const s = game.boardSize;
  const board = new Int8Array(s * s);
  const caps = { B: 0, W: 0 };
  const snapshots = [board.join('')];
  for (const m of game.moves) {
    if (m.vertex === 'pass') { snapshots.push(board.join('')); continue; }
    const xy = vertexToXY(m.vertex, s);
    const res = applyMove(board, s, xy[0], xy[1], m.color === 'B' ? 1 : 2);
    if (!res.ok) throw new Error('棋谱中存在非法手: ' + m.color + m.vertex);
    if (res.captured) caps[m.color] += res.captured;
    snapshots.push(board.join(''));
  }
  game.board = board;
  game.caps = caps;
  game.snapshots = snapshots;
}

// 提交一手棋（含提子、禁入点、打劫校验），成功则更新 game 状态
function commitMove(color, vertex) {
  const s = game.boardSize;
  if (vertex !== 'pass') {
    const xy = vertexToXY(vertex, s);
    if (!xy) return { ok: false, reason: '非法坐标: ' + vertex };
    const res = applyMove(game.board, s, xy[0], xy[1], color === 'B' ? 1 : 2);
    if (!res.ok) return res;
    // 简单打劫检测：落子后与两手前的局面相同 → 劫
    const nextSnap = game.board.join('');
    if (game.snapshots.length >= 2 && nextSnap === game.snapshots[game.snapshots.length - 2]) {
      rebuildFromMoves(); // 还原棋盘
      return { ok: false, reason: '违反打劫规则' };
    }
    if (res.captured) game.caps[color] += res.captured;
  }
  game.moves.push({ color, vertex });
  game.snapshots.push(game.board.join(''));
  return { ok: true };
}

function resetGame(boardSize) {
  game = {
    boardSize: boardSize || 19,
    komi: 7.5,
    rules: 'chinese',
    moves: [],
    board: null,
    snapshots: [],
    caps: { B: 0, W: 0 },
  };
  rebuildFromMoves();
}

// ---------- KataGo analysis 引擎 ----------
let engine = null;
let engineGen = 0; // 引擎代数：切换模型时递增，旧引擎的 exit 回调据此判断是否已被取代
let engineModel = null;
let engineState = 'starting'; // starting | ready | dead
let nextReqId = 1;
const pending = new Map(); // id -> {resolve, reject, timer}

function startEngine() {
  const gen = ++engineGen;
  // 拒绝旧引擎的挂起请求
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error('引擎已重启，请重试'));
  }
  pending.clear();
  if (engine) {
    try { engine.kill(); } catch {}
  }
  engineModel = modelName;
  engineState = 'starting';
  engine = spawn(KATAGO_EXE, ['analysis', '-model', MODELS[modelName], '-config', CFG_FILE], {
    cwd: __dirname,
    windowsHide: true,
  });

  const rl = readline.createInterface({ input: engine.stdout });
  rl.on('line', (line) => {
    let obj;
    try { obj = JSON.parse(line); } catch { return; }
    if (!obj || typeof obj.id !== 'string') return;
    const p = pending.get(obj.id);
    if (!p) return;
    // 错误响应没有 isDuringSearch 字段，必须单独处理，否则请求会永远挂起
    if (obj.error) {
      pending.delete(obj.id);
      clearTimeout(p.timer);
      p.reject(new Error('引擎: ' + obj.error));
    } else if (obj.isDuringSearch === false) {
      pending.delete(obj.id);
      clearTimeout(p.timer);
      p.resolve(obj);
    }
  });

  engine.stderr.on('data', (d) => {
    const s = d.toString().trim();
    if (s) console.log('[engine]', s.slice(0, 300));
  });

  engine.on('exit', (code) => {
    // 已被新引擎取代（切换模型时的主动 kill），不再处理
    if (gen !== engineGen) return;
    engineState = 'dead';
    console.log('[engine] exited with code', code);
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('引擎已退出'));
    }
    pending.clear();
    // 意外退出时自动重启（仅当仍是当前引擎）
    setTimeout(() => {
      if (engineState === 'dead' && gen === engineGen) startEngine();
    }, 2000);
  });

  engineState = 'ready';
  console.log('[engine] spawned, model=' + modelName + ', pid=' + engine.pid);

  // 预热：引擎就绪后立刻做一次极小搜索，把神经网络权重加载进内存，
  // 避免用户第一手棋等上十几秒（只预热一次）
  setTimeout(() => {
    if (gen === engineGen && engineState !== 'dead') {
      const warm = {
        id: 'warmup',
        moves: [],
        rules: 'chinese',
        komi: 7.5,
        boardXSize: 19,
        boardYSize: 19,
        analyzeTurns: [0],
        maxVisits: 5,
      };
      try { engine.stdin.write(JSON.stringify(warm) + '\n'); } catch {}
    }
  }, 1000);
}

function analyze(currentMoves, maxVisits, includeOwnership) {
  return new Promise((resolve, reject) => {
    if (engineState === 'dead') {
      reject(new Error('引擎未运行'));
      return;
    }
    const id = 'req' + (nextReqId++);
    const req = {
      id,
      moves: currentMoves.map((m) => [m.color, m.vertex]),
      initialStones: [],
      rules: game.rules,
      komi: game.komi,
      boardXSize: game.boardSize,
      boardYSize: game.boardSize,
      analyzeTurns: [currentMoves.length],
      maxVisits: maxVisits || 200,
      // 注意：分析引擎忽略请求级 maxTime 字段，时间上限在 web_analysis.cfg 里配置（maxTime = 12）
      includeOwnership: !!includeOwnership,
    };
    const p = { resolve, reject, timer: null };
    p.timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('引擎响应超时'));
      }
    }, 120000);
    pending.set(id, p);
    engine.stdin.write(JSON.stringify(req) + '\n');
  });
}

// ---------- GTP 计分（临时进程，用后即焚，节省内存） ----------
function gtpFinalScore(moves, size, komi) {
  return new Promise((resolve, reject) => {
    const proc = spawn(KATAGO_EXE, [
      'gtp', '-model', SCORE_MODEL, '-config', GTP_CFG,
      // 限制计分搜索预算：final_score 的死子判断默认要 30 秒+，限流后约 6 秒
      '-override-config', 'rules=chinese,maxVisits=20,maxTime=1',
    ], { cwd: __dirname, windowsHide: true });

    let lineAcc = '';
    let lastCmd = null; // {type, resolve, reject}
    let finished = false;

    const kill = () => { try { proc.kill(); } catch {} };
    const timer = setTimeout(() => {
      if (!finished) { finished = true; kill(); reject(new Error('计分超时')); }
    }, 40000);

    proc.stderr.on('data', (d) => {
      const s = d.toString().trim();
      if (s) console.log('[gtp]', s.slice(0, 200));
    });

    proc.stdout.on('data', (d) => {
      lineAcc += d.toString();
      let nl;
      while ((nl = lineAcc.indexOf('\n')) >= 0) {
        const line = lineAcc.slice(0, nl).replace(/\r$/, '');
        lineAcc = lineAcc.slice(nl + 1);
        if (!lastCmd) continue;
        if (line.startsWith('=') || line.startsWith('?')) {
          const ok = line.startsWith('=');
          const val = line.slice(1).trim();
          const cmd = lastCmd;
          lastCmd = null;
          if (!ok) {
            finished = true; kill(); clearTimeout(timer);
            reject(new Error('GTP: ' + val));
            return;
          }
          if (cmd.type === 'score') {
            finished = true; kill(); clearTimeout(timer);
            resolve(val);
          } else {
            cmd.resolve(val);
          }
        }
      }
    });

    proc.on('error', (e) => {
      if (!finished) { finished = true; clearTimeout(timer); reject(e); }
    });

    const send = (type, text) => new Promise((res, rej) => {
      lastCmd = { type, resolve: res, reject: rej };
      proc.stdin.write(text + '\n');
    });

    (async () => {
      await send('init', 'boardsize ' + size);
      await send('init', 'komi ' + komi);
      await send('init', 'clear_board');
      for (const m of moves) {
        await send('init', `play ${m.color} ${m.vertex}`);
      }
      const score = await send('score', 'final_score');
      // 已在响应处理器中 resolve；此处仅兜底
      if (!finished) { finished = true; kill(); clearTimeout(timer); resolve(score); }
    })().catch((e) => {
      if (!finished) { finished = true; kill(); clearTimeout(timer); reject(e); }
    });
  });
}

// final_score 结果解析：'B+5.5' / 'W+3' / '0'
function parseScore(gtpScore, size, komi) {
  const total = size * size;
  let lead = 0; // 黑方视角
  const m = /^([BW])\+?([0-9.]+)$/.exec(gtpScore.trim());
  if (m) lead = m[1] === 'B' ? parseFloat(m[2]) : -parseFloat(m[2]);
  const blackArea = (total + komi + lead) / 2;
  const whiteArea = total - blackArea;
  return { lead, blackArea, whiteArea, gtp: gtpScore.trim() };
}

// ---------- REST API ----------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

function serveStatic(req, res, urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: 'forbidden' });
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

async function handleApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]
  if (parts[0] !== 'api') return false;

  try {
    if (parts[1] === 'health') {
      sendJson(res, 200, {
        ok: true,
        engine: engineState,
        model: engineModel,
        boardSize: game.boardSize,
        moves: game.moves.length,
        komi: game.komi,
      });
      return true;
    }

    if (parts[1] === 'state') {
      sendJson(res, 200, {
        boardSize: game.boardSize,
        komi: game.komi,
        rules: game.rules,
        moves: game.moves,
        board: Array.from(game.board), // 真实棋盘（含提子），服务端权威
        caps: game.caps, // 提子数 {B, W}
        model: modelName,
      });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'model') {
      const body = await readBody(req);
      const name = body.name;
      if (!MODELS[name]) {
        sendJson(res, 400, { error: '未知模型: ' + name + '（可选: ' + Object.keys(MODELS).join(', ') + '）' });
        return true;
      }
      if (name !== modelName) {
        modelName = name;
        startEngine();
      }
      sendJson(res, 200, { ok: true, model: modelName });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'new-game') {
      const body = await readBody(req);
      const size = [9, 13, 19].includes(body.boardSize) ? body.boardSize : 19;
      resetGame(size);
      sendJson(res, 200, { ok: true, boardSize: size });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'play') {
      const body = await readBody(req);
      // 落子颜色以当前轮次为准（防止同色连下、颜色错乱）
      const color = nextColor();
      const vertex = String(body.vertex || '').toUpperCase();
      const v = vertex === 'PASS' ? 'pass' : vertex;
      const mv = commitMove(color, v); // 服务端规则校验：提子/禁入点/打劫
      if (!mv.ok) {
        sendJson(res, 400, { error: mv.reason });
        return true;
      }
      sendJson(res, 200, { ok: true, move: { color, vertex: v }, next: nextColor(), caps: game.caps });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'undo') {
      const body = await readBody(req);
      const n = Math.max(1, Math.min(parseInt(body.n, 10) || 1, game.moves.length));
      game.moves.splice(game.moves.length - n, n);
      rebuildFromMoves();
      sendJson(res, 200, { ok: true, moves: game.moves.length });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'ai-move') {
      const body = await readBody(req);
      const maxVisits = Math.max(10, Math.min(parseInt(body.maxVisits, 10) || 200, 5000));
      // 分析结果永远是对「当前轮到的一方」的落子建议，颜色以 nextColor 为准
      const color = nextColor();
      const resp = await analyze(game.moves, maxVisits, false);
      const infos = (resp.moveInfos || []).slice().sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      const best = infos[0];
      if (!best) {
        sendJson(res, 500, { error: '引擎没有返回落子建议' });
        return true;
      }
      const moveVertex = best.move || 'pass';
      const mv = commitMove(color, moveVertex); // AI 落子同样走规则校验
      if (!mv.ok) {
        sendJson(res, 400, { error: 'AI 落子被规则拒绝: ' + mv.reason });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        move: { color, vertex: moveVertex },
        next: nextColor(),
        caps: game.caps,
        analysis: {
          winrate: resp.rootInfo ? resp.rootInfo.winrate : null,
          scoreLead: resp.rootInfo ? resp.rootInfo.scoreLead : null,
          visits: resp.rootInfo ? resp.rootInfo.visits : null,
          topMoves: infos.slice(0, 5).map((i) => ({
            move: i.move,
            winrate: i.winrate,
            scoreLead: i.scoreLead,
            visits: i.visits,
            pv: (i.pv || []).slice(0, 6),
          })),
        },
      });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'analyze') {
      const body = await readBody(req);
      const maxVisits = Math.max(10, Math.min(parseInt(body.maxVisits, 10) || 200, 5000));
      const resp = await analyze(game.moves, maxVisits, !!body.includeOwnership);
      const infos = (resp.moveInfos || []).slice().sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      sendJson(res, 200, {
        ok: true,
        winrate: resp.rootInfo ? resp.rootInfo.winrate : null,
        scoreLead: resp.rootInfo ? resp.rootInfo.scoreLead : null,
        visits: resp.rootInfo ? resp.rootInfo.visits : null,
        ownership: resp.ownership || null,
        topMoves: infos.slice(0, 8).map((i) => ({
          move: i.move,
          winrate: i.winrate,
          scoreLead: i.scoreLead,
          visits: i.visits,
          pv: (i.pv || []).slice(0, 6),
        })),
      });
      return true;
    }

    if (req.method === 'POST' && parts[1] === 'score') {
      const body = await readBody(req);
      const maxVisits = Math.max(10, Math.min(parseInt(body.maxVisits, 10) || 100, 2000));
      if (!game.moves.length) {
        sendJson(res, 400, { error: '还没有落子，无法计分' });
        return true;
      }
      // 串行执行：先 GTP 计分（临时引擎，加载 b18 快），再分析拿领地图。
      // 不要 Promise.all 并发——两引擎同时占内存会触发换页，导致数秒变 40 秒+
      const gtpScore = await gtpFinalScore(game.moves, game.boardSize, game.komi);
      const analysisResp = await analyze(game.moves, maxVisits, true);
      const sc = parseScore(gtpScore, game.boardSize, game.komi);
      const infos = (analysisResp.moveInfos || []).slice().sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
      sendJson(res, 200, {
        ok: true,
        result: sc.gtp,
        lead: sc.lead,
        blackArea: sc.blackArea,
        whiteArea: sc.whiteArea,
        total: game.boardSize * game.boardSize,
        komi: game.komi,
        winrate: analysisResp.rootInfo ? analysisResp.rootInfo.winrate : null,
        ownership: analysisResp.ownership || null,
        topMoves: infos.slice(0, 8).map((i) => ({
          move: i.move,
          winrate: i.winrate,
          scoreLead: i.scoreLead,
          visits: i.visits,
          pv: (i.pv || []).slice(0, 6),
        })),
      });
      return true;
    }

    sendJson(res, 404, { error: '未知接口' });
  } catch (e) {
    console.error('[api error]', e.message);
    sendJson(res, 500, { error: e.message });
  }
  return true;
}

// ---------- HTTP 服务 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) sendJson(res, 500, { error: e.message });
  }
});

// ---------- 启动 ----------
if (!fs.existsSync(KATAGO_EXE)) {
  console.error('找不到 katago.exe:', KATAGO_EXE);
  process.exit(1);
}
for (const [name, f] of Object.entries(MODELS)) {
  if (!fs.existsSync(f)) console.warn('模型文件缺失（' + name + '）:', f);
}

resetGame(19);
startEngine();
server.listen(PORT, HOST, () => {
  console.log(`围棋 AI 服务已启动: http://${HOST}:${PORT}`);
  console.log('默认模型:', modelName, '->', MODELS[modelName]);
});
