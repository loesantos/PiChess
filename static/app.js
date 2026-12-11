"use strict";
const $ = id => document.getElementById(id);
let state = null, token = "", flipped = false, selected = null, viewPly = null;
let busy = false, lastBoardKey = "", lastHistoryKey = "", toastTimer;
let connectionOK = false;
let engineList = [];
// Análise: o que a interface quer (analysisWanted) e o último pedido enviado ao servidor.
const ANALYSIS_KEY = "pichess-analise";
const analysisPrefs = Object.assign({path: "", multipv: 3},
  (() => { try { return JSON.parse(localStorage.getItem(ANALYSIS_KEY) || "{}"); } catch (_) { return {}; } })());
let analysisWanted = false, lastAnalysisKey = "", lastIdleRetry = 0, lastAnalysisError = "";
const pieceNames = {p: "peão", n: "cavalo", b: "bispo", r: "torre", q: "dama", k: "rei"};

// ---------------------------------------------------------------------------------------------
// Preferências de aparência (guardadas neste navegador)
// ---------------------------------------------------------------------------------------------
const PIECE_SETS = [
  {id: "merida", name: "Merida"},
  {id: "celtic", name: "Celta"},
  {id: "fantasy", name: "Fantasia"},
  {id: "cburnett", name: "Clássico"},
  {id: "pichess", name: "Original"},
];
const BOARDS = [
  {id: "verde", name: "Verde", light: "#edf0df", dark: "#7d9884"},
  {id: "madeira", name: "Madeira", light: "#f0d9b5", dark: "#b58863"},
  {id: "azul", name: "Azul", light: "#e3e9ee", dark: "#8ca2b3"},
  {id: "cinza", name: "Cinza", light: "#e8e6e1", dark: "#9a9790"},
];
const TEXT_SIZES = [{px: 16, name: "Normal"}, {px: 18, name: "Grande"}, {px: 20, name: "Maior"}, {px: 23, name: "Muito grande"}];
const ANIMATIONS = [{ms: 380, name: "Suave"}, {ms: 220, name: "Rápido"}, {ms: 0, name: "Sem animação"}];
const SOUND_LEVELS = [{v: 0, name: "Desligado"}, {v: 0.35, name: "Baixo"}, {v: 0.7, name: "Normal"}, {v: 1, name: "Alto"}];
const PREFS_KEY = "pichess-aparencia";
const prefs = Object.assign({set: "merida", board: "verde", text: 18, anim: 380, evalbar: true, soundLevel: 0, soundLast: 0.7, soundSet: "madeira"},
  (() => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}"); } catch (_) { return {}; } })());
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function savePrefs() {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) {}
}

function applyPrefs() {
  const root = document.documentElement;
  root.style.fontSize = prefs.text + "px";
  root.dataset.board = prefs.board;
  root.style.setProperty("--move-ms", (reducedMotion ? 0 : prefs.anim) + "ms");
  $("eval-bar").hidden = !prefs.evalbar;
  $("brand-piece").src = pieceSrc("wn");
  for (const {el, piece} of pieceEls.values()) el.firstChild.src = pieceSrc(piece);
  if (state) { lastBoardKey = ""; render(); }
}

function pieceSrc(piece) {
  return prefs.set === "pichess" ? `/pieces/${piece}.svg` : `/pieces/${prefs.set}/${piece}.svg`;
}

function changeTextSize(step) {
  const sizes = TEXT_SIZES.map(t => t.px);
  let i = sizes.findIndex(px => px >= prefs.text);
  if (i < 0) i = sizes.length - 1;
  i = Math.max(0, Math.min(sizes.length - 1, i + step));
  prefs.text = sizes[i]; savePrefs(); applyPrefs(); fillAppearance();
}

// ---------------------------------------------------------------------------------------------
// Comunicação com o servidor
// ---------------------------------------------------------------------------------------------
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3500);
}

async function get(path) {
  const response = await fetch(path, {cache: "no-store"});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Não foi possível acessar a partida.");
  return data;
}

async function call(path, data = {}) {
  const response = await fetch(path, {
    method: "POST", headers: {"Content-Type": "application/json", "X-PiChess-Token": token},
    body: JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Não foi possível concluir a ação.");
  return result;
}

async function post(path, data = {}) {
  const result = await call(path, data);
  accept(result);
  return result;
}

function accept(next) {
  if (state && next.version < state.version) return;
  // Som: um lance novo na mesma partida (de qualquer jogador) e o fim da partida.
  if (state && state.gameId === next.gameId) {
    if (next.history.length === state.history.length + 1) playMoveSound(next.history[next.history.length - 1].san);
    if (!state.result && next.result) setTimeout(() => playSound("end"), 180);
  }
  if (!state || state.gameId !== next.gameId) {
    selected = null; viewPly = null;
    lastBoardKey = ""; lastHistoryKey = "";
  }
  if (state && state.fen !== next.fen) selected = null;
  state = next;
  if (viewPly !== null) viewPly = Math.min(viewPly, state.history.length);
  render();
}

function piecesFromFen(fen) {
  const result = {};
  fen.split(" ")[0].split("/").forEach((rank, row) => {
    let file = 0;
    for (const char of rank) {
      if (/\d/.test(char)) file += Number(char);
      else {
        result["abcdefgh"[file] + (8 - row)] = (char === char.toUpperCase() ? "w" : "b") + char.toLowerCase();
        file++;
      }
    }
  });
  return result;
}

function turnColor() { return state.turn === 0 ? "w" : "b"; }
function shownPly() { return viewPly === null ? state.history.length : viewPly; }
function shownFen() { return state.fens[shownPly()]; }
function samePosition(a, b) { return !!a && !!b && a.split(" ").slice(0, 2).join(" ") === b.split(" ").slice(0, 2).join(" "); }

// Numeração dos lances a partir da FEN inicial (a partida pode começar com as pretas ou no lance 30).
function startInfo() {
  const fields = (state.fens[0] || "").split(" ");
  return {offset: fields[1] === "b" ? 1 : 0, number: Math.max(1, Number(fields[5]) || 1)};
}
function plyLabel(ply) {   // rótulo do lance que levou à posição `ply` (ply ≥ 1)
  const {offset, number} = startInfo(), g = ply - 1 + offset;
  return `${number + Math.floor(g / 2)}${g % 2 ? "…" : "."}`;
}

function canMove() {
  return state && connectionOK && state.started && !state.paused && !state.result &&
    state.players[state.turn].kind === "human" && viewPly === null && !busy;
}

function shownPieces() {
  return viewPly === null ? state.pieces : piecesFromFen(state.fens[viewPly]);
}

// ---------------------------------------------------------------------------------------------
// Camada das peças: cada peça é um elemento que desliza de casa em casa
// ---------------------------------------------------------------------------------------------
const pieceEls = new Map();   // casa -> {el, piece}
let piecesKey = "", firstPieces = true;

function squareXY(square) {
  const f = square.charCodeAt(0) - 97, r = Number(square[1]) - 1;
  return flipped ? [7 - f, r] : [f, 7 - r];
}

function placeEl(el, square) {
  const [x, y] = squareXY(square);
  el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
}

function makePieceEl(piece) {
  const el = document.createElement("div");
  el.className = "piece";
  const img = document.createElement("img");
  img.src = pieceSrc(piece); img.alt = ""; img.draggable = false;
  el.append(img);
  return el;
}

function squareDistance(a, b) {
  const df = a.charCodeAt(0) - b.charCodeAt(0), dr = Number(a[1]) - Number(b[1]);
  return df * df + dr * dr;
}

function removePieceEl(el, animate) {
  if (!animate) { el.remove(); return; }
  el.classList.add("captured-piece");
  setTimeout(() => el.remove(), prefs.anim + 300);
}

// Leva a camada à nova posição: peças que ficaram no lugar não mudam; as demais são casadas
// com a peça igual mais próxima (assim lance, roque, en passant e a navegação pelo histórico
// deslizam); um peão que some perto de onde surge uma peça nova é uma promoção.
function syncPieces(pieces, animate) {
  const layer = $("pieces");
  animate = animate && !reducedMotion && prefs.anim > 0;
  if (!animate) layer.classList.add("instant");
  const oldMap = new Map(pieceEls);
  const next = new Map();
  const pending = [];
  for (const [square, piece] of Object.entries(pieces)) {
    const old = oldMap.get(square);
    if (old && old.piece === piece) { next.set(square, old); oldMap.delete(square); }
    else pending.push([square, piece]);
  }
  for (const [square, piece] of pending) {
    let best = null, bestD = Infinity;
    for (const [from, old] of oldMap) {
      if (old.piece !== piece) continue;
      const d = squareDistance(from, square);
      if (d < bestD) { bestD = d; best = from; }
    }
    if (best === null) {  // promoção: um peão da mesma cor vira a peça nova
      for (const [from, old] of oldMap) {
        if (old.piece !== piece[0] + "p" || Math.abs(from.charCodeAt(0) - square.charCodeAt(0)) > 1) continue;
        best = from; break;
      }
      if (best !== null) {
        const entry = oldMap.get(best);
        entry.piece = piece;
        const delay = animate && best !== square ? prefs.anim * 0.8 : 0;
        setTimeout(() => { entry.el.firstChild.src = pieceSrc(piece); }, delay);
      }
    }
    if (best !== null) { next.set(square, oldMap.get(best)); oldMap.delete(best); continue; }
    const el = makePieceEl(piece);
    placeEl(el, square);
    if (animate) el.classList.add("appearing");
    layer.append(el);
    if (animate) requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("appearing")));
    next.set(square, {el, piece});
  }
  for (const old of oldMap.values()) removePieceEl(old.el, animate);
  pieceEls.clear();
  for (const [square, entry] of next) {
    pieceEls.set(square, entry);
    entry.el.classList.remove("dragging", "captured-piece");
    placeEl(entry.el, square);
  }
  if (!animate) { void layer.offsetWidth; layer.classList.remove("instant"); }
}

// ---------------------------------------------------------------------------------------------
// Tabuleiro (casas, destaques, coordenadas)
// ---------------------------------------------------------------------------------------------
function renderBoard() {
  const ply = viewPly === null ? state.history.length : viewPly;
  const movable = canMove();
  const key = [state.fens[ply], selected, flipped, movable, ply, prefs.set].join("|");
  const pieces = shownPieces();
  const pKey = [state.gameId, state.fens[ply].split(" ")[0], flipped].join("|");
  if (pKey !== piecesKey) {
    syncPieces(pieces, !firstPieces);
    piecesKey = pKey; firstPieces = false;
  }
  $("board-frame").classList.toggle("flipped", flipped);
  if (key === lastBoardKey) return;
  lastBoardKey = key;
  const last = ply > 0 ? state.history[ply - 1].uci : "";
  const legalTargets = new Set(movable && selected ? state.legal.filter(m => m.startsWith(selected)).map(m => m.slice(2, 4)) : []);
  const fragment = document.createDocumentFragment();
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const file = flipped ? 7 - col : col;
    const rank = flipped ? row + 1 : 8 - row;
    const square = "abcdefgh"[file] + rank;
    const piece = pieces[square];
    const button = document.createElement("button");
    button.className = "square";
    button.dataset.square = square;
    if ((file + rank) % 2 === 1) button.classList.add("dark");
    if (last.slice(0, 2) === square || last.slice(2, 4) === square) button.classList.add("last-move");
    if (selected === square) button.classList.add("selected");
    if (legalTargets.has(square)) button.classList.add("legal");
    if (piece && legalTargets.has(square)) button.classList.add("capture");
    if (movable && piece && piece[0] === turnColor()) button.classList.add("own");
    if (viewPly === null && state.check && piece === (state.turn === 0 ? "wk" : "bk")) button.classList.add("in-check");
    button.setAttribute("aria-label", square + (piece ? `, ${pieceNames[piece[1]]} ${piece[0] === "w" ? "branco" : "preto"}` : ", vazia"));
    if (row === 7) {
      const label = document.createElement("span"); label.className = "coordinate file";
      label.textContent = "abcdefgh"[file]; button.append(label);
    }
    if (col === 0) {
      const label = document.createElement("span"); label.className = "coordinate rank";
      label.textContent = rank; button.append(label);
    }
    // Clique de mouse e toque são tratados no arraste (abaixo); aqui só o teclado (Enter/Espaço).
    button.addEventListener("click", event => { if (event.detail === 0) squareClicked(square); });
    fragment.append(button);
  }
  $("board").replaceChildren(fragment);
  $("board").classList.toggle("can-move", movable);
}

async function squareClicked(square) {
  if (!canMove()) return;
  if (selected === square) { selected = null; renderBoard(); return; }
  if (selected && await tryMove(selected, square)) return;
  const piece = state.pieces[square];
  selected = piece && piece[0] === turnColor() ? square : null;
  renderBoard();
}

async function tryMove(from, to) {
  if (!canMove()) return false;
  const moves = state.legal.filter(m => m.startsWith(from + to));
  if (!moves.length) return false;
  const originalFen = state.fen;
  let move = moves[0];
  if (moves.length > 1) move = await choosePromotion(moves);
  if (!move || originalFen !== state.fen || !canMove()) { resyncPieces(); return true; }
  await playMove(move);
  return true;
}

async function playMove(move) {
  if (!canMove()) return;
  busy = true; selected = null;
  renderBoard();
  try { await post("/api/move", {move}); }
  catch (error) { toast(error.message); resyncPieces(); }
  finally { busy = false; render(); }
}

function resyncPieces() { piecesKey = ""; lastBoardKey = ""; if (state) renderBoard(); }

// ---------------------------------------------------------------------------------------------
// Arrastar e soltar: a peça acompanha o ponteiro (mouse ou toque)
// ---------------------------------------------------------------------------------------------
let drag = null;

function squareAt(x, y) {
  const r = $("board").getBoundingClientRect();
  if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
  const col = Math.floor((x - r.left) / (r.width / 8)), row = Math.floor((y - r.top) / (r.height / 8));
  const file = flipped ? 7 - col : col, rank = flipped ? row + 1 : 8 - row;
  return "abcdefgh"[file] + rank;
}

function setHover(square) {
  for (const el of $("board").querySelectorAll(".drag-over")) el.classList.remove("drag-over");
  if (square) $("board").querySelector(`[data-square="${square}"]`)?.classList.add("drag-over");
}

function followPointer(el, x, y) {
  const r = $("board").getBoundingClientRect(), size = r.width / 8;
  el.style.transform = `translate(${x - r.left - size / 2}px, ${y - r.top - size / 2}px)`;
}

$("board-wrap").addEventListener("pointerdown", event => {
  if (event.button !== 0 || !state) return;
  const square = squareAt(event.clientX, event.clientY);
  if (!square) return;
  const entry = pieceEls.get(square);
  const own = canMove() && state.pieces[square] && state.pieces[square][0] === turnColor() && entry;
  drag = {from: square, x0: event.clientX, y0: event.clientY, active: false, el: own ? entry.el : null};
  $("board-wrap").setPointerCapture(event.pointerId);
  event.preventDefault();
});

$("board-wrap").addEventListener("pointermove", event => {
  if (!drag || !drag.el) return;
  if (!drag.active) {
    if (Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) < 5) return;
    drag.active = true;
    drag.el.classList.add("dragging");
    if (selected !== drag.from) { selected = drag.from; renderBoard(); }
  }
  followPointer(drag.el, event.clientX, event.clientY);
  setHover(squareAt(event.clientX, event.clientY));
});

$("board-wrap").addEventListener("pointerup", async event => {
  if (!drag) return;
  const d = drag; drag = null;
  setHover(null);
  const target = squareAt(event.clientX, event.clientY);
  if (!d.active) { if (target) await squareClicked(target); return; }
  d.el.classList.remove("dragging");
  const legal = target && target !== d.from && canMove() && state.legal.some(m => m.startsWith(d.from + target));
  if (!legal) { placeEl(d.el, d.from); return; }  // volta deslizando para a casa de origem
  // Coloca a peça na casa de destino sem animação; o servidor confirma o lance em seguida.
  d.el.classList.add("instant"); placeEl(d.el, target); void d.el.offsetWidth; d.el.classList.remove("instant");
  const captured = pieceEls.get(target);
  if (captured) captured.el.remove();
  pieceEls.set(target, pieceEls.get(d.from)); pieceEls.delete(d.from);
  await tryMove(d.from, target);
});

$("board-wrap").addEventListener("pointercancel", () => {
  if (drag && drag.el) { drag.el.classList.remove("dragging"); placeEl(drag.el, drag.from); }
  drag = null; setHover(null);
});

function choosePromotion(moves) {
  return new Promise(resolve => {
    const dialog = $("promotion-dialog");
    $("promotion-options").replaceChildren();
    function finish(move) { dialog.close(); dialog.removeEventListener("cancel", cancel); resolve(move); }
    function cancel(event) { event.preventDefault(); finish(null); }
    for (const symbol of ["q", "r", "b", "n"]) {
      const move = moves.find(m => m[4] === symbol);
      if (!move) continue;
      const button = document.createElement("button");
      button.setAttribute("aria-label", `Promover a ${pieceNames[symbol]}`);
      const image = document.createElement("img");
      image.src = pieceSrc(turnColor() + symbol);
      image.alt = pieceNames[symbol]; button.append(image);
      button.onclick = () => finish(move);
      $("promotion-options").append(button);
    }
    $("cancel-promotion").onclick = () => finish(null);
    dialog.addEventListener("cancel", cancel);
    dialog.showModal();
  });
}

// ---------------------------------------------------------------------------------------------
// Histórico, jogadores, peças capturadas e avaliação
// ---------------------------------------------------------------------------------------------
function showPly(ply) {
  if (!state) return;
  const bounded = Math.max(0, Math.min(ply, state.history.length)), before = shownPly();
  // Avançar ou voltar um lance pelo histórico também faz o som daquele lance.
  if (bounded === before + 1) playMoveSound(state.history[bounded - 1].san);
  else if (bounded === before - 1) playMoveSound(state.history[before - 1].san);
  viewPly = bounded === state.history.length ? null : bounded;
  selected = null; render();
}

function renderHistory() {
  const current = viewPly === null ? state.history.length : viewPly;
  const key = `${state.gameId}|${state.history.length}|${current}`;
  if (key === lastHistoryKey) return;
  lastHistoryKey = key;
  const container = $("moves");
  if (!state.history.length) {
    container.innerHTML = '<div class="empty"><span>♞</span><strong>Uma partida começa<br>com uma possibilidade.</strong><p>Os lances aparecerão aqui.</p></div>';
    return;
  }
  const fragment = document.createDocumentFragment();
  const {offset, number: first} = startInfo();
  for (let g = 0; g < state.history.length + offset; g += 2) {
    const row = document.createElement("div"); row.className = "move-row";
    const number = document.createElement("span"); number.className = "move-number";
    number.textContent = first + g / 2 + "."; row.append(number);
    for (const j of [g - offset, g + 1 - offset]) {
      if (j < 0) { const gap = document.createElement("span"); gap.className = "move-gap"; gap.textContent = "…"; row.append(gap); continue; }
      if (!state.history[j]) continue;
      const button = document.createElement("button"); button.textContent = state.history[j].san;
      button.classList.toggle("current", current === j + 1);
      button.addEventListener("click", () => showPly(j + 1)); row.append(button);
    }
    fragment.append(row);
  }
  container.replaceChildren(fragment);
  const highlighted = container.querySelector(".current");
  if (highlighted) container.scrollTop = Math.max(0, highlighted.offsetTop - container.offsetTop - container.clientHeight + 48);
}

function playerBar(where, color) {
  const p = state.players[color];
  $(where + "-name").textContent = p.kind === "human" ? "Ser humano" : p.name;
  $(where + "-detail").textContent = (color === 0 ? "Brancas" : "Pretas") + " · " +
    (p.kind === "human" ? "Jogador local" : "Motor UCI");
  const avatar = $(where + "-player").querySelector(".avatar");
  avatar.className = "avatar " + (color === 0 ? "white-avatar" : "black-avatar");
  avatar.firstChild.src = pieceSrc(color === 0 ? "wk" : "bk");
  $(where + "-turn").textContent = !state.started || state.result || state.turn !== color ? "" :
    state.paused ? "Pausado" : state.thinking === color ? "Calculando…" : "Vez de jogar";
}

const VALUE = {q: 9, r: 5, b: 3, n: 3, p: 1};

function countPieces(pieces) {
  const count = {w: {}, b: {}};
  for (const piece of Object.values(pieces)) count[piece[0]][piece[1]] = (count[piece[0]][piece[1]] || 0) + 1;
  return count;
}

// Peças capturadas nesta partida (as que faltam ao adversário desde a posição inicial dela, que pode
// ter sido montada no editor) e a diferença de material no tabuleiro.
function renderCaptured(pieces) {
  const count = countPieces(pieces), START_COUNT = countPieces(piecesFromFen(state.fens[0]));
  const material = c => Object.entries(count[c]).reduce((s, [t, n]) => s + (VALUE[t] || 0) * n, 0);
  const diff = material("w") - material("b");
  for (const [where, color] of [["top", flipped ? 0 : 1], ["bottom", flipped ? 1 : 0]]) {
    const me = color === 0 ? "w" : "b", them = color === 0 ? "b" : "w";
    const box = $(where + "-captured");
    box.replaceChildren();
    let first = true;
    for (const type of ["q", "r", "b", "n", "p"]) {
      const missing = Math.max(0, (START_COUNT[them][type] || 0) - (count[them][type] || 0));
      for (let i = 0; i < missing; i++) {
        const img = document.createElement("img");
        img.src = pieceSrc(them + type); img.alt = "";
        if (i === 0 && !first) img.classList.add("gap");
        box.append(img); first = false;
      }
    }
    const lead = me === "w" ? diff : -diff;
    if (lead > 0) {
      const span = document.createElement("span"); span.className = "advantage"; span.textContent = "+" + lead;
      box.append(span);
    }
  }
}

// A barra e os números mostram a análise (se ligada e já desta posição) ou o motor que está jogando.
function analysisShown() {
  const a = state.analysis;
  return analysisWanted && a && a.enabled && samePosition(a.fen, shownFen());
}
function evalInfo() {
  if (analysisShown()) {
    const a = state.analysis, top = a.lines[0];
    return top ? {score: top.score, scoreType: top.scoreType, depth: a.depth, nps: a.nps} : {depth: a.depth, nps: a.nps};
  }
  return analysisWanted ? {} : state.info;
}

function renderEval() {
  const info = evalInfo();
  let p = 0.5, label = "";
  if (info.score !== undefined) {
    if (info.scoreType === "mate") { p = info.score > 0 ? 1 : 0; label = "M" + Math.abs(info.score); }
    else { p = 1 / (1 + Math.pow(10, -info.score / 400)); label = Math.abs(info.score / 100).toFixed(1); }
  }
  $("eval-fill").style.height = (p * 100) + "%";
  const lbl = $("eval-label");
  lbl.textContent = label;
  // O rótulo fica na ponta do lado que está melhor, na cor contrária ao fundo.
  const whiteAhead = p >= 0.5, atBottom = whiteAhead !== flipped;
  lbl.style.top = atBottom ? "" : "0.25rem"; lbl.style.bottom = atBottom ? "0.25rem" : "";
  lbl.style.color = whiteAhead ? "#2b2b2b" : "#f4f4f0";
}

function formatScore(info) {
  if (info.score === undefined) return "—";
  if (info.scoreType === "mate") return (info.score < 0 ? "−" : "+") + "M" + Math.abs(info.score);
  return (info.score >= 0 ? "+" : "−") + Math.abs(info.score / 100).toFixed(2);
}

// Variante em SAN com a numeração dos lances, a partir da FEN analisada.
function lineMoves(fen, san) {
  const fields = fen.split(" ");
  let number = Math.max(1, Number(fields[5]) || 1), white = fields[1] === "w";
  const box = document.createElement("span"); box.className = "line-moves";
  san.forEach((move, i) => {
    if (white || i === 0) {
      const n = document.createElement("small"); n.textContent = number + (white ? "." : "…"); box.append(n);
    }
    const m = document.createElement(i === 0 ? "b" : "span"); m.textContent = move; box.append(m, " ");
    if (!white) number++;
    white = !white;
  });
  return box;
}

function renderEnginePanel() {
  const a = state.analysis || {lines: []}, shown = analysisShown();
  $("analysis-toggle").checked = analysisWanted;
  $("analysis-controls").hidden = !analysisWanted;
  $("analysis-lines").hidden = !analysisWanted;
  const info = evalInfo();
  $("score").textContent = formatScore(info);
  $("depth").textContent = info.depth ?? "—";
  $("nps").textContent = info.nps == null ? "—" : info.nps.toLocaleString("pt-BR");
  if (!analysisWanted) {
    $("thinking-dots").hidden = state.thinking === null;
    $("engine-heading").textContent = state.thinking !== null ? "O motor está pensando" :
      Object.keys(state.info).length ? "Último cálculo do motor" : "Análise do motor";
    $("engine-note").textContent = "Avaliação a favor das brancas · tempo por lance: " + state.seconds.toLocaleString("pt-BR") + " s";
    return;
  }
  $("thinking-dots").hidden = !(shown && a.running);
  $("engine-heading").textContent = a.engine ? "Análise · " + a.engine : "Análise do motor";
  const key = JSON.stringify([shown, a.fen, a.lines.map(l => [l.score, l.scoreType, l.san]), canMove(), state.legal.length]);
  if (key !== $("analysis-lines").dataset.key) {
    $("analysis-lines").dataset.key = key;
    const items = [];
    for (const line of shown ? a.lines : []) {
      const li = document.createElement("li"), button = document.createElement("button");
      const score = document.createElement("span");
      score.className = "line-score" + (line.score < 0 ? " black-better" : "");
      score.textContent = formatScore(line);
      const playable = canMove() && state.legal.includes(line.pv[0]);
      button.className = playable ? "playable" : "";
      button.title = playable ? "Jogar o primeiro lance desta variante" : "Variante principal do motor";
      button.append(score, lineMoves(a.fen, line.san));
      button.onclick = () => { if (playable) playMove(line.pv[0]); };
      li.append(button); items.push(li);
    }
    $("analysis-lines").replaceChildren(...items);
  }
  let note = "Avaliação a favor das brancas, da posição mostrada no tabuleiro.";
  if (a.error) note = a.error;
  else if (shown && a.note) note = a.note;
  else if (!shown || (!a.lines.length && a.running)) note = "Calculando…";
  if (shown && a.multipv > 1 && !a.multipvSupported && !a.error) note += " Este motor mostra só a melhor variante.";
  $("engine-note").textContent = note;
}

// Seta do melhor lance (e, mais clara, a da segunda variante).
function renderArrows() {
  const layer = $("arrow-layer");
  const lines = analysisShown() ? state.analysis.lines.slice(0, 2) : [];
  const key = JSON.stringify([lines.map(l => l.pv[0]), flipped]);
  if (layer.dataset.key === key) return;
  layer.dataset.key = key;
  const ns = "http://www.w3.org/2000/svg", items = [];
  lines.forEach((line, i) => {
    const move = line.pv[0];
    if (!move || move.length < 4) return;
    const [x1, y1] = squareXY(move.slice(0, 2)), [x2, y2] = squareXY(move.slice(2, 4));
    const ax = x1 + 0.5, ay = y1 + 0.5, dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    const bx = x2 + 0.5 - dx / len * 0.32, by = y2 + 0.5 - dy / len * 0.32;
    const el = document.createElementNS(ns, "line");
    el.setAttribute("x1", ax); el.setAttribute("y1", ay); el.setAttribute("x2", bx); el.setAttribute("y2", by);
    el.setAttribute("marker-end", "url(#arrow-head)");
    if (i > 0) el.setAttribute("class", "second");
    items.unshift(el);
  });
  layer.replaceChildren(...items);
}

// Mantém o servidor analisando exatamente a posição mostrada (ao vivo ou revendo um lance).
async function syncAnalysis() {
  if (!state || !analysisWanted || !connectionOK) return;
  const a = state.analysis || {};
  const request = {enabled: true, path: analysisPrefs.path, multipv: Number(analysisPrefs.multipv) || 3,
    fen: shownFen(), gameId: state.gameId, ply: shownPly()};
  const key = JSON.stringify(request);
  const idleRetry = a.idle && Date.now() - lastIdleRetry > 3000;
  if (key === lastAnalysisKey && !idleRetry) return;
  lastAnalysisKey = key;
  if (idleRetry) lastIdleRetry = Date.now();
  try { await post("/api/analysis", request); }
  catch (error) { setAnalysis(false); toast(error.message); }
}

async function setAnalysis(on) {
  if (on && !analysisPrefs.path) {
    toast("Nenhum motor UCI foi encontrado para fazer a análise.");
    on = false;
  }
  analysisWanted = on; lastAnalysisKey = "";
  if (!on) { try { await post("/api/analysis", {enabled: false}); } catch (_) {} }
  render();
}

function render() {
  if (!state) return;
  renderBoard(); renderHistory(); renderArrows();
  playerBar("top", flipped ? 0 : 1); playerBar("bottom", flipped ? 1 : 0);
  renderCaptured(shownPieces());
  renderEval();
  const both = state.players.every(p => p.kind === "engine"), humans = state.players.every(p => p.kind === "human");
  const studying = humans && analysisWanted;
  $("mode").textContent = studying ? "ANÁLISE" : both ? "MOTOR × MOTOR" : humans ? "HUMANO × HUMANO" : "HUMANO × MOTOR";
  let title, text;
  if (!state.started) { title = "Seu próximo lance."; text = "Escolha os jogadores e comece uma partida."; }
  else if (state.result) {
    title = state.result[0] === "1-0" ? "Vitória das brancas." : state.result[0] === "0-1" ? "Vitória das pretas." : "Partida empatada.";
    text = `${state.result[1]} · ${state.result[0]}`;
  } else if (state.paused) { title = "Uma pausa no jogo."; text = "Clique em Continuar quando quiser retomar a partida."; }
  else if (state.thinking !== null || state.players[state.turn].kind === "engine") {
    title = "O motor está pensando."; text = `${state.turn === 0 ? "Brancas" : "Pretas"} jogam · ${state.seconds.toLocaleString("pt-BR")} s de cálculo por lance.`;
  } else if (studying) {
    title = "Modo de análise."; text = `${state.turn === 0 ? "Brancas" : "Pretas"} jogam. Mova as peças dos dois lados; o motor avalia a posição mostrada no tabuleiro.`;
  } else { title = state.check ? "Seu rei está em xeque." : "Sua vez de jogar."; text = `${state.turn === 0 ? "Brancas" : "Pretas"} jogam. Clique numa peça ou arraste-a.`; }
  $("status-title").textContent = title; $("status-text").textContent = text;
  $("error").hidden = !state.error; $("error").textContent = state.error;
  $("review-note").hidden = viewPly === null;
  $("pause").disabled = !state.started || Boolean(state.result) || busy;
  $("pause").replaceChildren(document.createTextNode(state.paused ? "▶ " : "Ⅱ "));
  const pauseLabel = document.createElement("span"); pauseLabel.textContent = state.paused ? "Continuar" : "Pausar";
  $("pause").append(pauseLabel);
  $("undo").disabled = !state.history.length || busy;
  $("resign").disabled = !canMove();
  $("draw").hidden = !state.canClaimDraw || Boolean(state.result) || !state.started;
  renderEnginePanel();
  $("move-count").textContent = state.history.length + (state.history.length === 1 ? " lance" : " lances");
  const ply = viewPly === null ? state.history.length : viewPly;
  $("ply").textContent = ply === 0 ? "Posição inicial" : `Lance ${plyLabel(ply)}`;
  $("first").disabled = $("prev").disabled = $("nav-first").disabled = $("nav-prev").disabled = ply === 0;
  $("next").disabled = $("last").disabled = $("nav-next").disabled = $("nav-last").disabled = viewPly === null;
  $("live").textContent = viewPly === null ? "● Ao vivo" : "↗ Voltar ao jogo";
  // Um erro do motor de análise desliga o interruptor (uma vez por erro).
  const a = state.analysis;
  if (analysisWanted && a && a.error && !a.enabled && a.error !== lastAnalysisError) {
    lastAnalysisError = a.error; analysisWanted = false; toast(a.error); render(); return;
  }
  syncAnalysis();
}

// ---------------------------------------------------------------------------------------------
// Som das peças: sintetizado no navegador (Web Audio), sem arquivos de áudio
// ---------------------------------------------------------------------------------------------
let audio = null, noiseBuffer = null;

function audioContext() {
  if (!audio) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audio = new Ctx(); } catch (_) { return null; }
    noiseBuffer = audio.createBuffer(1, Math.round(audio.sampleRate * 0.25), audio.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (audio.state === "suspended") audio.resume().catch(() => {});
  return audio;
}
// O navegador só libera o áudio depois de um clique ou tecla na página.
for (const type of ["pointerdown", "keydown"])
  document.addEventListener(type, () => { if (prefs.soundLevel > 0) audioContext(); }, {passive: true});

// Saída comum: um ganho geral que deixa folga para os sons mais fortes não distorcerem.
function output(ctx) {
  if (!ctx.pichessOut) {
    const master = ctx.createGain();
    master.gain.value = 0.82;
    master.connect(ctx.destination);
    ctx.pichessOut = master;
  }
  return ctx.pichessOut;
}

// Batida: ruído curto filtrado (o estalo) mais um tom grave que some rápido (o corpo).
function knock(ctx, t, level, {freq = 1900, q = 1.3, gain = 1, decay = 0.055, body = 165, bodyGain = 0.55,
                               bodyDecay = 0.09, filter = "bandpass"} = {}) {
  const v = level * gain;
  const noise = ctx.createBufferSource(); noise.buffer = noiseBuffer;
  const f = ctx.createBiquadFilter(); f.type = filter; f.frequency.value = freq; f.Q.value = q;
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(1.6 * v, t + 0.002);
  env.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  noise.connect(f).connect(env).connect(output(ctx));
  noise.start(t); noise.stop(t + decay + 0.02);
  if (!body) return;
  const osc = ctx.createOscillator(); osc.type = "sine";
  osc.frequency.setValueAtTime(body * 1.6, t);
  osc.frequency.exponentialRampToValueAtTime(body, t + 0.03);
  const env2 = ctx.createGain();
  env2.gain.setValueAtTime(0.0001, t);
  env2.gain.exponentialRampToValueAtTime(bodyGain * v, t + 0.003);
  env2.gain.exponentialRampToValueAtTime(0.0001, t + bodyDecay);
  osc.connect(env2).connect(output(ctx));
  osc.start(t); osc.stop(t + bodyDecay + 0.03);
}

// Nota de sino com harmônicos (xeque, promoção, fim de partida, peças de vidro).
function chime(ctx, t, level, freq, {gain = 0.25, dur = 0.35, partials = [[1, 1], [2.01, 0.35], [3.02, 0.12]]} = {}) {
  for (const [mult, part] of partials) {
    const osc = ctx.createOscillator(); osc.type = "sine"; osc.frequency.value = freq * mult;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(level * gain * part, t + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur / mult);
    osc.connect(env).connect(output(ctx));
    osc.start(t); osc.stop(t + dur + 0.05);
  }
}

// Bipe de videogame antigo: onda quadrada com a frequência deslizando de f1 para f2.
function blip(ctx, t, level, f1, f2, dur, {gain = 0.12, type = "square"} = {}) {
  const osc = ctx.createOscillator(); osc.type = type;
  osc.frequency.setValueAtTime(f1, t);
  if (f2 !== f1) osc.frequency.exponentialRampToValueAtTime(f2, t + dur);
  const env = ctx.createGain();
  env.gain.setValueAtTime(level * gain, t);
  env.gain.setValueAtTime(level * gain, t + dur * 0.8);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(env).connect(output(ctx));
  osc.start(t); osc.stop(t + dur + 0.02);
}

// Conjuntos de sons: cada um sabe tocar lance, captura, roque, xeque, promoção e fim.
const SOUND_SETS = [
  {id: "madeira", name: "Madeira", play: {
    move: (c, t, v) => knock(c, t, v),
    capture: (c, t, v) => { knock(c, t, v, {freq: 1300, gain: 1.1, decay: 0.07, body: 140});
                            knock(c, t + 0.045, v, {freq: 2300, gain: 0.7, decay: 0.05, body: 190}); },
    castle: (c, t, v) => { knock(c, t, v); knock(c, t + 0.11, v, {freq: 1700, gain: 0.85}); },
    check: (c, t, v) => chime(c, t + 0.04, v, 988, {gain: 0.16, dur: 0.3}),
    promote: (c, t, v) => { chime(c, t + 0.04, v, 784, {gain: 0.14, dur: 0.25}); chime(c, t + 0.12, v, 1175, {gain: 0.14, dur: 0.3}); },
    end: (c, t, v) => { chime(c, t, v, 523, {gain: 0.22, dur: 0.7}); chime(c, t + 0.16, v, 784, {gain: 0.22, dur: 0.9}); }}},
  {id: "marmore", name: "Mármore", play: {
    move: (c, t, v) => knock(c, t, v, {freq: 3400, q: 2.4, decay: 0.035, body: 280, bodyGain: 0.4, bodyDecay: 0.05, gain: 1.3}),
    capture: (c, t, v) => { knock(c, t, v, {freq: 2600, q: 2, decay: 0.045, body: 230, bodyGain: 0.45, bodyDecay: 0.06});
                            knock(c, t + 0.035, v, {freq: 4200, q: 2.6, decay: 0.03, body: 320, bodyGain: 0.3, bodyDecay: 0.04, gain: 0.7}); },
    castle: (c, t, v) => { knock(c, t, v, {freq: 3400, q: 2.4, decay: 0.035, body: 280, bodyGain: 0.4, bodyDecay: 0.05, gain: 1.3});
                           knock(c, t + 0.1, v, {freq: 3000, q: 2.4, decay: 0.035, body: 260, bodyGain: 0.4, bodyDecay: 0.05, gain: 1.2}); },
    check: (c, t, v) => chime(c, t + 0.035, v, 1319, {gain: 0.13, dur: 0.22}),
    promote: (c, t, v) => { chime(c, t + 0.035, v, 1047, {gain: 0.12, dur: 0.2}); chime(c, t + 0.11, v, 1568, {gain: 0.12, dur: 0.25}); },
    end: (c, t, v) => { chime(c, t, v, 659, {gain: 0.2, dur: 0.6}); chime(c, t + 0.14, v, 988, {gain: 0.2, dur: 0.8}); }}},
  {id: "vidro", name: "Vidro", play: {
    move: (c, t, v) => { knock(c, t, v, {freq: 5200, q: 3, decay: 0.02, body: 0, gain: 0.5});
                         chime(c, t, v, 1568, {gain: 0.24, dur: 0.18, partials: [[1, 1], [2.76, 0.4]]}); },
    capture: (c, t, v) => { knock(c, t, v, {freq: 5200, q: 3, decay: 0.02, body: 0, gain: 0.5});
                            chime(c, t, v, 1319, {gain: 0.24, dur: 0.18, partials: [[1, 1], [2.76, 0.4]]});
                            chime(c, t + 0.05, v, 1760, {gain: 0.2, dur: 0.2, partials: [[1, 1], [2.76, 0.4]]}); },
    castle: (c, t, v) => { chime(c, t, v, 1568, {gain: 0.22, dur: 0.16, partials: [[1, 1], [2.76, 0.4]]});
                           chime(c, t + 0.1, v, 1397, {gain: 0.22, dur: 0.18, partials: [[1, 1], [2.76, 0.4]]}); },
    check: (c, t, v) => chime(c, t + 0.06, v, 2093, {gain: 0.17, dur: 0.3, partials: [[1, 1], [2.76, 0.3]]}),
    promote: (c, t, v) => { for (const [i, f] of [1568, 1976, 2349].entries()) chime(c, t + 0.05 + 0.06 * i, v, f, {gain: 0.15, dur: 0.25, partials: [[1, 1]]}); },
    end: (c, t, v) => { for (const [i, f] of [1047, 1319, 1568, 2093].entries()) chime(c, t + 0.09 * i, v, f, {gain: 0.2, dur: 0.6, partials: [[1, 1], [2.76, 0.25]]}); }}},
  {id: "retro", name: "Retrô (8 bits)", play: {
    move: (c, t, v) => blip(c, t, v, 520, 520, 0.05, {gain: 0.19}),
    capture: (c, t, v) => blip(c, t, v, 880, 220, 0.11, {gain: 0.21}),
    castle: (c, t, v) => { blip(c, t, v, 520, 520, 0.045, {gain: 0.19}); blip(c, t + 0.07, v, 660, 660, 0.05, {gain: 0.19}); },
    check: (c, t, v) => { blip(c, t + 0.06, v, 988, 988, 0.05, {gain: 0.16}); blip(c, t + 0.12, v, 1319, 1319, 0.07, {gain: 0.16}); },
    promote: (c, t, v) => { for (const [i, f] of [523, 659, 784, 1047].entries()) blip(c, t + 0.06 + 0.05 * i, v, f, f, 0.045, {gain: 0.16}); },
    end: (c, t, v) => { for (const [i, f] of [523, 659, 784, 1047].entries()) blip(c, t + 0.11 * i, v, f, f, i === 3 ? 0.3 : 0.1, {gain: 0.18, type: "triangle"}); }}},
  {id: "discreto", name: "Discreto", play: {
    move: (c, t, v) => knock(c, t, v, {filter: "lowpass", freq: 700, q: 0.7, gain: 0.55, decay: 0.05, body: 110, bodyGain: 0.6}),
    capture: (c, t, v) => knock(c, t, v, {filter: "lowpass", freq: 900, q: 0.7, gain: 0.75, decay: 0.07, body: 95, bodyGain: 0.8, bodyDecay: 0.12}),
    castle: (c, t, v) => { knock(c, t, v, {filter: "lowpass", freq: 700, q: 0.7, gain: 0.55, decay: 0.05, body: 110, bodyGain: 0.6});
                           knock(c, t + 0.1, v, {filter: "lowpass", freq: 700, q: 0.7, gain: 0.5, decay: 0.05, body: 120, bodyGain: 0.55}); },
    check: (c, t, v) => chime(c, t + 0.05, v, 660, {gain: 0.08, dur: 0.25, partials: [[1, 1]]}),
    promote: (c, t, v) => chime(c, t + 0.05, v, 784, {gain: 0.08, dur: 0.3, partials: [[1, 1]]}),
    end: (c, t, v) => { chime(c, t, v, 392, {gain: 0.14, dur: 0.6, partials: [[1, 1], [2, 0.2]]}); chime(c, t + 0.18, v, 523, {gain: 0.14, dur: 0.8, partials: [[1, 1], [2, 0.2]]}); }}},
];

// level: volume a usar (para ouvir uma prévia com o som desligado).
function playSound(kind, level = prefs.soundLevel) {
  if (!(level > 0)) return;
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return;
  const set = SOUND_SETS.find(x => x.id === prefs.soundSet) || SOUND_SETS[0];
  set.play[kind]?.(ctx, ctx.currentTime + 0.01, level);
}

function playMoveSound(san, level) {
  if (!san) return;
  playSound(san.startsWith("O-O") ? "castle" : san.includes("x") ? "capture" : "move", level);
  if (san.includes("=")) playSound("promote", level);
  else if (/[+#]$/.test(san)) playSound("check", level);
}

// Prévia de um conjunto: lance, captura e xeque.
function previewSounds(level) {
  audioContext();
  const v = level > 0 ? level : 0.7;
  setTimeout(() => playSound("move", v), 40);
  setTimeout(() => playSound("capture", v), 420);
  setTimeout(() => playMoveSound("Qh5+", v), 800);
}

function setSound(level) {
  prefs.soundLevel = level;
  if (level > 0) prefs.soundLast = level;
  savePrefs(); renderSoundToggle();
  if (level > 0) { audioContext(); setTimeout(() => playSound("move"), 30); }
}

function renderSoundToggle() {
  const on = prefs.soundLevel > 0;
  $("sound-on").toggleAttribute("hidden", !on); $("sound-off").toggleAttribute("hidden", on);  // elementos SVG
  $("sound-toggle").title = on ? "Som das peças ligado (clique para desligar)" : "Som das peças desligado (clique para ligar)";
  $("sound-toggle").setAttribute("aria-pressed", String(on));
}
$("sound-toggle").onclick = () => setSound(prefs.soundLevel > 0 ? 0 : (prefs.soundLast || 0.7));
renderSoundToggle();

// ---------------------------------------------------------------------------------------------
// Janela Aparência
// ---------------------------------------------------------------------------------------------
function fillAppearance() {
  const sets = $("set-choices"); sets.replaceChildren();
  for (const s of PIECE_SETS) {
    const b = document.createElement("button"); b.type = "button";
    b.classList.toggle("active", prefs.set === s.id);
    const preview = document.createElement("span"); preview.className = "set-preview";
    for (const piece of ["wk", "bn"]) {
      const img = document.createElement("img");
      img.src = s.id === "pichess" ? `/pieces/${piece}.svg` : `/pieces/${s.id}/${piece}.svg`; img.alt = "";
      preview.append(img);
    }
    b.append(preview, document.createTextNode(s.name));
    b.onclick = () => { prefs.set = s.id; savePrefs(); applyPrefs(); fillAppearance(); };
    sets.append(b);
  }
  const boards = $("board-choices"); boards.replaceChildren();
  for (const t of BOARDS) {
    const b = document.createElement("button"); b.type = "button";
    b.classList.toggle("active", prefs.board === t.id);
    const preview = document.createElement("span"); preview.className = "board-preview";
    for (let i = 0; i < 8; i++) {
      const cell = document.createElement("span");
      cell.style.background = (i + Math.floor(i / 4)) % 2 ? t.dark : t.light; preview.append(cell);
    }
    b.append(preview, document.createTextNode(t.name));
    b.onclick = () => { prefs.board = t.id; savePrefs(); applyPrefs(); fillAppearance(); };
    boards.append(b);
  }
  const texts = $("text-choices"); texts.replaceChildren();
  for (const t of TEXT_SIZES) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = t.name;
    b.classList.toggle("active", prefs.text === t.px);
    b.onclick = () => { prefs.text = t.px; savePrefs(); applyPrefs(); fillAppearance(); };
    texts.append(b);
  }
  const anims = $("anim-choices"); anims.replaceChildren();
  for (const a of ANIMATIONS) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = a.name;
    b.classList.toggle("active", prefs.anim === a.ms);
    b.onclick = () => { prefs.anim = a.ms; savePrefs(); applyPrefs(); fillAppearance(); };
    anims.append(b);
  }
  const sounds = $("sound-choices"); sounds.replaceChildren();
  for (const level of SOUND_LEVELS) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = level.name;
    b.classList.toggle("active", prefs.soundLevel === level.v);
    b.onclick = () => { setSound(level.v); fillAppearance(); };
    sounds.append(b);
  }
  const soundSets = $("sound-set-choices"); soundSets.replaceChildren();
  for (const set of SOUND_SETS) {
    const b = document.createElement("button"); b.type = "button"; b.textContent = set.name;
    b.classList.toggle("active", (prefs.soundSet || "madeira") === set.id);
    b.title = "Escolher e ouvir uma prévia";
    b.onclick = () => { prefs.soundSet = set.id; savePrefs(); fillAppearance(); previewSounds(prefs.soundLevel); };
    soundSets.append(b);
  }
  $("evalbar-toggle").checked = prefs.evalbar;
}

$("evalbar-toggle").onchange = () => { prefs.evalbar = $("evalbar-toggle").checked; savePrefs(); applyPrefs(); };
$("open-appearance").onclick = () => { fillAppearance(); $("appearance-dialog").showModal(); };
$("close-appearance").onclick = $("done-appearance").onclick = () => $("appearance-dialog").close();
$("text-smaller").onclick = () => changeTextSize(-1);
$("text-larger").onclick = () => changeTextSize(+1);

// ---------------------------------------------------------------------------------------------
// Controles da partida e janela de nova partida
// ---------------------------------------------------------------------------------------------
async function action(path) {
  if (busy) return;
  busy = true;
  try { await post(path); }
  catch (error) { toast(error.message); }
  finally { busy = false; render(); }
}

function engineFields(color) {
  const engine = $(color + "-kind").value === "engine";
  $(color + "-engine").hidden = !engine;
  $(color + "-path").required = engine;
  $(color + "-level").textContent = $(color + "-skill").value;
}

// Lista de motores detectados pelo servidor, mais a opção de informar outro caminho.
const OTHER_ENGINE = "__other__";
function fillEngineChoices(color, engines) {
  const select = $(color + "-choice");
  select.replaceChildren();
  for (const engine of engines) select.append(new Option(engine.name, engine.path));
  select.append(new Option("Outro executável…", OTHER_ENGINE));
}

// Seleciona na lista o motor cujo caminho está no campo; se não houver, mostra o campo de texto.
function syncEngineChoice(color) {
  const select = $(color + "-choice"), path = $(color + "-path").value;
  const known = path !== "" && [...select.options].some(o => o.value === path && o.value !== OTHER_ENGINE);
  select.value = known ? path : OTHER_ENGINE;
  $(color + "-path").hidden = known;
}

function openSetup(options = {}) {
  $("setup-error").hidden = true;
  if (options.fen) { $("start-fen").value = options.fen; setStartMode("custom"); }
  else setStartMode("standard");
  $("replace-warning").textContent = state && state.started ? "A nova partida substitui a atual. Salve o PGN se quiser guardá-la." : "Tudo pronto para o primeiro lance.";
  $("setup-dialog").showModal();
}

$("new-game").onclick = () => openSetup();
$("close-setup").onclick = () => $("setup-dialog").close();
$("flip").onclick = () => { flipped = !flipped; render(); };
$("pause").onclick = () => action("/api/pause");
$("undo").onclick = async () => { viewPly = null; await action("/api/undo"); };
$("resign").onclick = () => { if (confirm("Deseja desistir desta partida?")) action("/api/resign"); };
$("draw").onclick = () => action("/api/draw");
$("download").onclick = () => { window.location.href = "/api/pgn"; };
$("first").onclick = () => showPly(0);
$("prev").onclick = () => showPly((viewPly ?? state.history.length) - 1);
$("next").onclick = () => showPly((viewPly ?? state.history.length) + 1);
$("last").onclick = $("live").onclick = $("return-live").onclick = () => { viewPly = null; render(); };
// Botões embaixo da lista de lances, como no Lichess.
$("nav-first").onclick = () => $("first").click();
$("nav-prev").onclick = () => $("prev").click();
$("nav-next").onclick = () => $("next").click();
$("nav-last").onclick = () => $("last").click();
for (const color of ["white", "black"]) {
  $(color + "-kind").onchange = () => engineFields(color);
  $(color + "-choice").onchange = () => {
    const other = $(color + "-choice").value === OTHER_ENGINE;
    $(color + "-path").hidden = !other;
    if (other) { $(color + "-path").value = ""; $(color + "-path").focus(); }
    else $(color + "-path").value = $(color + "-choice").value;
  };
  $(color + "-skill").oninput = () => engineFields(color);
}
$("setup-form").onsubmit = async event => {
  event.preventDefault();
  const players = ["white", "black"].map(c => ({kind: $(c + "-kind").value,
    path: $(c + "-path").value.trim(), skill: Number($(c + "-skill").value)}));
  const config = {players, seconds: Number($("seconds").value)};
  const fen = startMode === "standard" ? "" : $("start-fen").value.trim();
  if (startMode !== "standard" && !fen) {
    $("setup-error").textContent = "Informe a posição inicial em FEN ou monte-a no tabuleiro.";
    $("setup-error").hidden = false; return;
  }
  $("start-game").disabled = true;
  $("setup-error").hidden = true;
  try {
    const result = await post("/api/new", fen ? {...config, fen} : config);
    flipped = players[0].kind === "engine" && players[1].kind === "human";
    if (fen && players.every(p => p.kind === "human")) flipped = result.turn === 1;
    viewPly = null; selected = null;
    try { localStorage.setItem("pichess-config", JSON.stringify(config)); } catch (_) {}
    $("setup-dialog").close(); accept(result);
  } catch (error) { $("setup-error").textContent = error.message; $("setup-error").hidden = false; }
  finally { $("start-game").disabled = false; }
};
// ---------------------------------------------------------------------------------------------
// Análise: escolha do motor e do número de variantes
// ---------------------------------------------------------------------------------------------
function saveAnalysisPrefs() { try { localStorage.setItem(ANALYSIS_KEY, JSON.stringify(analysisPrefs)); } catch (_) {} }

function fillAnalysisEngines() {
  const select = $("analysis-engine");
  const list = engineList.slice();
  if (analysisPrefs.path && !list.some(e => e.path === analysisPrefs.path))
    list.push({path: analysisPrefs.path, name: analysisPrefs.path.split("/").pop()});
  if (!analysisPrefs.path && list.length)   // Stockfish, se houver: é o que mostra várias variantes
    analysisPrefs.path = (list.find(e => /stockfish/i.test(e.name)) || list[0]).path;
  select.replaceChildren(...list.map(e => new Option(e.name, e.path)));
  select.value = analysisPrefs.path;
  $("analysis-multipv").value = String(analysisPrefs.multipv);
  if (!$("analysis-multipv").value) $("analysis-multipv").value = "3";
}

$("analysis-toggle").onchange = () => setAnalysis($("analysis-toggle").checked);
$("analysis-engine").onchange = () => { analysisPrefs.path = $("analysis-engine").value; saveAnalysisPrefs(); render(); };
$("analysis-multipv").onchange = () => { analysisPrefs.multipv = Number($("analysis-multipv").value); saveAnalysisPrefs(); render(); };

// ---------------------------------------------------------------------------------------------
// FEN: leitura no navegador (para desenhar) e verificação completa no servidor
// ---------------------------------------------------------------------------------------------
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function parseFen(text) {
  const parts = String(text).trim().split(/\s+/);
  const ranks = (parts[0] || "").split("/");
  if (ranks.length !== 8) throw new Error("A FEN precisa descrever as 8 fileiras do tabuleiro, separadas por /.");
  const board = {};
  ranks.forEach((rank, row) => {
    let file = 0;
    for (const ch of rank) {
      if (/[1-8]/.test(ch)) file += Number(ch);
      else if (/[pnbrqk]/i.test(ch)) {
        if (file < 8) board["abcdefgh"[file] + (8 - row)] = (ch === ch.toUpperCase() ? "w" : "b") + ch.toLowerCase();
        file++;
      } else throw new Error(`Caractere inválido na FEN: “${ch}”.`);
    }
    if (file !== 8) throw new Error(`A fileira ${8 - row} da FEN não tem exatamente 8 casas.`);
  });
  return {board, turn: parts[1] === "b" ? "b" : "w", castling: parts[2] && parts[2] !== "-" ? parts[2] : "",
    ep: parts[3] || "-", half: Number(parts[4]) || 0, full: Math.max(1, Number(parts[5]) || 1)};
}

function placementOf(board) {
  const rows = [];
  for (let rank = 8; rank >= 1; rank--) {
    let row = "", empty = 0;
    for (const f of "abcdefgh") {
      const piece = board[f + rank];
      if (!piece) { empty++; continue; }
      if (empty) row += empty;
      empty = 0;
      row += piece[0] === "w" ? piece[1].toUpperCase() : piece[1];
    }
    rows.push(row + (empty || ""));
  }
  return rows.join("/");
}

function fenStatus(el, result, error) {
  el.className = "fen-status " + (error ? "bad" : "ok");
  if (error) { el.textContent = error; return; }
  if (result.outcome) { el.className = "fen-status"; el.textContent = `${result.outcome[1]} (${result.outcome[0]}): não há lances a jogar.`; return; }
  el.textContent = `✓ Posição válida · ${result.turn === 0 ? "brancas" : "pretas"} jogam${result.check ? ", em xeque" : ""} · ` +
    `${result.legalCount} ${result.legalCount === 1 ? "lance legal" : "lances legais"}`;
}

function fillMiniBoard(el, board, flip = false) {
  const cells = [];
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const file = flip ? 7 - col : col, rank = flip ? row + 1 : 8 - row;
    const cell = document.createElement("span");
    if ((file + rank) % 2 === 1) cell.className = "dark";
    const piece = board["abcdefgh"[file] + rank];
    if (piece) { const img = document.createElement("img"); img.src = pieceSrc(piece); img.alt = ""; cell.append(img); }
    cells.push(cell);
  }
  el.replaceChildren(...cells);
}

// ---------------------------------------------------------------------------------------------
// Posição inicial na janela de nova partida
// ---------------------------------------------------------------------------------------------
let startMode = "standard", startTimer = null, startCheck = 0;

function setStartMode(mode) {
  startMode = mode;
  for (const b of $("start-choices").children) b.classList.toggle("active", b.dataset.start === mode);
  $("start-custom").hidden = mode === "standard";
  if (mode === "board" && state) $("start-fen").value = shownFen();
  if (mode !== "standard") refreshStartPreview();
}

async function refreshStartPreview() {
  const text = $("start-fen").value.trim(), ticket = ++startCheck;
  if (!text) { fillMiniBoard($("fen-preview"), {}); $("start-fen-status").textContent = ""; return; }
  try { fillMiniBoard($("fen-preview"), parseFen(text).board); }
  catch (error) { fenStatus($("start-fen-status"), null, error.message); return; }
  try { const result = await call("/api/fen", {fen: text}); if (ticket === startCheck) fenStatus($("start-fen-status"), result); }
  catch (error) { if (ticket === startCheck) fenStatus($("start-fen-status"), null, error.message); }
}

for (const b of $("start-choices").children) b.onclick = () => setStartMode(b.dataset.start);
$("start-fen").oninput = () => {
  if (startMode === "board") { startMode = "custom"; setStartMode("custom"); }
  clearTimeout(startTimer); startTimer = setTimeout(refreshStartPreview, 250);
};
$("edit-start").onclick = () => openEditor($("start-fen").value.trim() || (state ? shownFen() : START_FEN), "setup");

// ---------------------------------------------------------------------------------------------
// Editor de posição
// ---------------------------------------------------------------------------------------------
const editor = {board: {}, turn: "w", castling: new Set(), ep: "-", half: 0, full: 1,
  tool: "move", flipped: false, context: "standalone", valid: null, timer: null, ticket: 0};
const ICONS = {
  erase: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m16.2 3.6 4.2 4.2a2 2 0 0 1 0 2.8L11 20h9v2H8.4l-4.8-4.8a2 2 0 0 1 0-2.8L13.4 3.6a2 2 0 0 1 2.8 0ZM5 15.8l4 4h.2l3.6-3.6-4.2-4.2L5 15.8Z"/></svg>',
  move: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2 8.5 5.5 10 7l1-1v5H6l1-1-1.5-1.5L2 12l3.5 3.5L7 14l-1-1h5v5l-1-1-1.5 1.5L12 22l3.5-3.5L14 17l-1 1v-5h5l-1 1 1.5 1.5L22 12l-3.5-3.5L17 10l1 1h-5V6l1 1 1.5-1.5L12 2Z"/></svg>'};
const TOOL_NAMES = {erase: "Borracha: apaga a peça clicada", move: "Mover: arraste as peças pelo tabuleiro"};

function castlePossible(c) {
  const b = editor.board;
  return {K: b.e1 === "wk" && b.h1 === "wr", Q: b.e1 === "wk" && b.a1 === "wr",
          k: b.e8 === "bk" && b.h8 === "br", q: b.e8 === "bk" && b.a8 === "br"}[c];
}

function editorFen() {
  const castling = ["K", "Q", "k", "q"].filter(c => editor.castling.has(c) && castlePossible(c)).join("") || "-";
  return `${placementOf(editor.board)} ${editor.turn} ${castling} ${editor.ep} ${editor.half} ${editor.full}`;
}

function loadEditor(fen) {
  const parsed = parseFen(fen);
  Object.assign(editor, {board: parsed.board, turn: parsed.turn, castling: new Set(parsed.castling.split("")),
    ep: parsed.ep, half: parsed.half, full: parsed.full});
}

function openEditor(fen, context = "standalone") {
  editor.context = context;
  editor.flipped = flipped;
  try { loadEditor(fen); } catch (_) { loadEditor(START_FEN); }
  $("editor-use").hidden = context !== "setup";
  $("editor-play").hidden = $("editor-analyze").hidden = context === "setup";
  $("editor-fen").value = editorFen();
  renderEditor();
  $("editor-dialog").showModal();
}

function toolButton(tool) {
  const b = document.createElement("button"); b.type = "button";
  b.classList.toggle("active", editor.tool === tool);
  if (ICONS[tool]) { b.innerHTML = ICONS[tool]; b.title = TOOL_NAMES[tool]; }
  else {
    const img = document.createElement("img"); img.src = pieceSrc(tool); img.alt = ""; b.append(img);
    b.title = `${pieceNames[tool[1]]} ${tool[0] === "w" ? "branco" : "preto"}`.replace(/^./, c => c.toUpperCase());
  }
  b.setAttribute("aria-label", b.title);
  b.onclick = () => { editor.tool = tool; renderEditor(); };
  return b;
}

function renderEditor() {
  const top = editor.flipped ? "w" : "b", bottom = editor.flipped ? "b" : "w";
  $("palette-top").replaceChildren(...["k", "q", "r", "b", "n", "p"].map(t => toolButton(top + t)), toolButton("erase"));
  $("palette-bottom").replaceChildren(...["k", "q", "r", "b", "n", "p"].map(t => toolButton(bottom + t)), toolButton("move"));
  const cells = [];
  for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const file = editor.flipped ? 7 - col : col, rank = editor.flipped ? row + 1 : 8 - row;
    const square = "abcdefgh"[file] + rank, piece = editor.board[square];
    const cell = document.createElement("div");
    cell.className = "ed-square" + ((file + rank) % 2 === 1 ? " dark" : "");
    cell.dataset.square = square;
    if (piece) { const img = document.createElement("img"); img.src = pieceSrc(piece); img.alt = ""; img.draggable = false; cell.append(img); }
    if (row === 7) { const l = document.createElement("span"); l.className = "coordinate file"; l.textContent = "abcdefgh"[file]; cell.append(l); }
    if (col === 0) { const l = document.createElement("span"); l.className = "coordinate rank"; l.textContent = rank; cell.append(l); }
    cells.push(cell);
  }
  $("editor-board").replaceChildren(...cells);
  for (const b of $("editor-turn").children) b.classList.toggle("active", b.dataset.turn === editor.turn);
  for (const box of document.querySelectorAll("[data-castle]")) {
    const possible = castlePossible(box.dataset.castle);
    box.disabled = !possible;
    box.checked = possible && editor.castling.has(box.dataset.castle);
  }
  if (document.activeElement !== $("editor-fen")) $("editor-fen").value = editorFen();
  clearTimeout(editor.timer);
  editor.timer = setTimeout(validateEditor, 200);
}

async function validateEditor() {
  const fen = editorFen(), ticket = ++editor.ticket;
  let result = null, error = "";
  try { result = await call("/api/fen", {fen}); } catch (e) { error = e.message; }
  if (ticket !== editor.ticket) return;
  editor.valid = result ? result.fen : null;
  fenStatus($("editor-status"), result, error);
  for (const id of ["editor-play", "editor-analyze", "editor-use"]) $(id).disabled = !editor.valid;
  if (result && result.outcome) $("editor-analyze").disabled = true;
}

function editorChanged() { editor.ep = "-"; renderEditor(); }

function applyTool(square) {
  const tool = editor.tool, board = editor.board;
  if (tool === "move") return;
  if (tool === "erase" || board[square] === tool) { delete board[square]; editorChanged(); return; }
  if (tool[1] === "k")   // só um rei de cada cor: colocar o rei move o que já existe
    for (const [sq, piece] of Object.entries(board)) if (piece === tool) delete board[sq];
  board[square] = tool;
  editorChanged();
}

function editorSquareAt(x, y) {
  const r = $("editor-board").getBoundingClientRect();
  if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null;
  const col = Math.floor((x - r.left) / (r.width / 8)), row = Math.floor((y - r.top) / (r.height / 8));
  return "abcdefgh"[editor.flipped ? 7 - col : col] + (editor.flipped ? row + 1 : 8 - row);
}

let edDrag = null;
$("editor-board").addEventListener("contextmenu", event => event.preventDefault());
$("editor-board").addEventListener("pointerdown", event => {
  const square = editorSquareAt(event.clientX, event.clientY);
  if (!square) return;
  if (event.button === 2) { if (editor.board[square]) { delete editor.board[square]; editorChanged(); } return; }
  if (event.button !== 0) return;
  edDrag = {from: square, piece: editor.board[square], x0: event.clientX, y0: event.clientY, ghost: null};
  $("editor-board").setPointerCapture(event.pointerId);
  event.preventDefault();
});
$("editor-board").addEventListener("pointermove", event => {
  if (!edDrag || !edDrag.piece) return;
  if (!edDrag.ghost) {
    if (Math.hypot(event.clientX - edDrag.x0, event.clientY - edDrag.y0) < 5) return;
    const size = $("editor-board").getBoundingClientRect().width / 8;
    const ghost = document.createElement("img");
    ghost.src = pieceSrc(edDrag.piece); ghost.className = "drag-ghost"; ghost.alt = "";
    ghost.style.width = ghost.style.height = size + "px";
    $("editor-dialog").append(ghost); edDrag.ghost = ghost;
    $("editor-board").querySelector(`[data-square="${edDrag.from}"] img`)?.classList.add("lifted");
  }
  edDrag.ghost.style.left = event.clientX + "px"; edDrag.ghost.style.top = event.clientY + "px";
});
function endEditorDrag(event, cancelled) {
  if (!edDrag) return;
  const d = edDrag; edDrag = null;
  if (!d.ghost) { if (!cancelled) applyTool(d.from); return; }
  d.ghost.remove();
  if (cancelled) { renderEditor(); return; }
  const target = editorSquareAt(event.clientX, event.clientY);
  if (target === d.from) { renderEditor(); return; }
  delete editor.board[d.from];
  if (target) editor.board[target] = d.piece;   // solto fora do tabuleiro: a peça sai
  editorChanged();
}
$("editor-board").addEventListener("pointerup", event => endEditorDrag(event, false));
$("editor-board").addEventListener("pointercancel", event => endEditorDrag(event, true));

for (const b of $("editor-turn").children) b.onclick = () => { editor.turn = b.dataset.turn; editor.ep = "-"; renderEditor(); };
for (const box of document.querySelectorAll("[data-castle]"))
  box.onchange = () => { box.checked ? editor.castling.add(box.dataset.castle) : editor.castling.delete(box.dataset.castle); renderEditor(); };
$("editor-start").onclick = () => { loadEditor(START_FEN); renderEditor(); };
$("editor-clear").onclick = () => {
  Object.assign(editor, {board: {e1: "wk", e8: "bk"}, castling: new Set(), ep: "-", half: 0, full: 1}); renderEditor();
};
$("editor-current").onclick = () => { if (state) { loadEditor(shownFen()); renderEditor(); } };
$("editor-flip").onclick = () => { editor.flipped = !editor.flipped; renderEditor(); };
$("editor-fen").oninput = () => {
  try { loadEditor($("editor-fen").value); renderEditor(); }
  catch (error) { editor.valid = null; fenStatus($("editor-status"), null, error.message);
    for (const id of ["editor-play", "editor-analyze", "editor-use"]) $(id).disabled = true; }
};
$("editor-fen").onblur = () => { $("editor-fen").value = editorFen(); };
$("close-editor").onclick = $("editor-cancel").onclick = () => $("editor-dialog").close();
$("open-editor").onclick = () => openEditor(state ? shownFen() : START_FEN);
$("editor-use").onclick = () => {
  if (!editor.valid) return;
  $("start-fen").value = editor.valid; setStartMode("custom");
  $("editor-dialog").close();
};
$("editor-play").onclick = () => {
  if (!editor.valid) return;
  const fen = editor.valid;
  $("editor-dialog").close();
  openSetup({fen});
};
$("editor-analyze").onclick = async () => {
  if (!editor.valid) return;
  const fen = editor.valid;
  $("editor-dialog").close();
  try {
    const result = await post("/api/new", {players: [{kind: "human"}, {kind: "human"}], seconds: state ? state.seconds : 1, fen});
    viewPly = null; selected = null; flipped = result.turn === 1;
    await setAnalysis(true);
  } catch (error) { toast(error.message); }
};
document.addEventListener("keydown", event => {
  if (document.querySelector("dialog[open]") || ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement.tagName)) return;
  if (event.key === "ArrowLeft") { event.preventDefault(); $("prev").click(); }
  if (event.key === "ArrowRight") { event.preventDefault(); $("next").click(); }
  if (event.key === "Home" || event.key === "ArrowUp") { event.preventDefault(); $("first").click(); }
  if (event.key === "End" || event.key === "ArrowDown") { event.preventDefault(); $("last").click(); }
  if (event.key.toLowerCase() === "f") $("flip").click();
  if (event.key.toLowerCase() === "a" && !event.ctrlKey && !event.metaKey) setAnalysis(!analysisWanted);
  if (event.key === "+" || event.key === "=") changeTextSize(+1);
  if (event.key === "-") changeTextSize(-1);
  if (event.key === "Escape") { selected = null; renderBoard(); }
});

function connection(ok) {
  connectionOK = ok;
  $("connection").textContent = ok ? "Conectado localmente" : "Sem conexão com o jogo";
  $("connection").parentElement.classList.toggle("offline", !ok);
}

async function poll() {
  try { const next = await get("/api/state"); connection(true); accept(next); }
  catch (_) { connection(false); if (state) render(); }
  setTimeout(poll, 300);
}

async function initialize() {
  try {
    const [setup, initial] = await Promise.all([get("/api/setup"), get("/api/state")]);
    token = setup.token;
    engineList = setup.engines;
    fillAnalysisEngines();
    if (initial.analysis && initial.analysis.enabled) {
      analysisPrefs.path = initial.analysis.path; analysisPrefs.multipv = initial.analysis.multipv;
      fillAnalysisEngines(); analysisWanted = true;
    }
    $("engine-count").textContent = setup.engines.length;
    for (const color of ["white", "black"]) fillEngineChoices(color, setup.engines);
    let config;
    try { config = JSON.parse(localStorage.getItem("pichess-config")); } catch (_) {}
    if (initial.started) {
      config = {players: initial.players, seconds: initial.seconds};
      flipped = initial.players[0].kind === "engine" && initial.players[1].kind === "human";
    }
    for (const [i, color] of ["white", "black"].entries()) {
      const p = config?.players?.[i];
      if (p) { $(color + "-kind").value = p.kind; $(color + "-skill").value = p.skill; }
      $(color + "-path").value = p?.path || setup.engines[0]?.path || "";
      syncEngineChoice(color);
      engineFields(color);
    }
    if (config?.seconds) $("seconds").value = String(config.seconds);
    connection(true); accept(initial);
    if (!initial.started) openSetup();
    poll();
  } catch (error) {
    connection(false); $("status-title").textContent = "Vamos reconectar.";
    $("status-text").textContent = "Mantenha o PiChess aberto no terminal e recarregue esta página.";
    toast(error.message); setTimeout(initialize, 2000);
  }
}
applyPrefs();
initialize();
