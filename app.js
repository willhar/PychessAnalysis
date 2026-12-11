const PIECES = { K: 'wK', Q: 'wQ', R: 'wR', B: 'wB', N: 'wN', P: 'wP', k: 'bK', q: 'bQ', r: 'bR', b: 'bB', n: 'bN', p: 'bP' };
const FILES = ['a','b','c','d','e','f','g','h'];
const RANKS = ['8','7','6','5','4','3','2','1'];
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

// State management system with caching
const appState = {
    currentFen: START_FEN,
    flipped: false,
    engineOn: false,
    selectedSquare: null,
    legalMoves: [],
    allLegalMoves: [],
    engineEventSource: null,
    
    openingTree: {},
    fenToNode: {},
    openingBookSource: 'player',
    
    analyzedGame: null,
    currentMoveIndex: -1,
    reviewActive: false,
    moveHistory: [],
    historyIndex: -1,
    
    engineThreads: parseInt(localStorage.getItem('engineThreads')) || 4,
    engineHash: parseInt(localStorage.getItem('engineHash')) || 512,
    engineDepth: parseInt(localStorage.getItem('engineDepth')) || 18,
    
    // Caching
    parsedBoardCache: {},
    lastRenderedFen: null,
    lastRenderedFlipped: null,
    lastMoveListData: null,
    lastMoveHistoryData: null,
    lastWinStatsData: null,
    legalMovesCache: new Map(),
    lichessExplorerCache: new Map(),
    uciToSanCache: new Map(),
    draggedFrom: null,
    
    // Batch update system
    updateQueue: [],
    updateTimer: null
};

function fenKey(fen) {
    return fen.split(' ').slice(0, 4).join(' ');
}

function parseFEN(fen) {
    const key = fen.split(' ')[0];
    if (appState.parsedBoardCache[key]) {
        return appState.parsedBoardCache[key];
    }
    
    const rows = fen.split(' ')[0].split('/');
    const board = [];
    for (const row of rows) {
        const boardRow = [];
        for (const c of row) {
            if (/\d/.test(c)) {
                for (let i = 0; i < parseInt(c); i++) boardRow.push(null);
            } else {
                boardRow.push(c);
            }
        }
        while (boardRow.length < 8) boardRow.push(null);
        board.push(boardRow);
    }
    
    appState.parsedBoardCache[key] = board;
    return board;
}

// Batch state update system
function updateState(updates) {
    Object.assign(appState, updates);
    scheduleRender();
}

function scheduleRender() {
    if (appState.updateTimer) return;
    appState.updateTimer = setTimeout(() => {
        appState.updateTimer = null;
        renderAll();
    }, 0);
}

function renderAll() {
    const fenChanged = appState.currentFen !== appState.lastRenderedFen;
    const flipChanged = appState.flipped !== appState.lastRenderedFlipped;
    
    if (fenChanged || flipChanged) {
        renderBoard();
        appState.lastRenderedFen = appState.currentFen;
        appState.lastRenderedFlipped = appState.flipped;
    }
    
    if (fenChanged) {
        // Skip opening book and win stats during game review
        if (!appState.reviewActive) {
            renderMoveList();
            fetchAndRenderWinStats();
        }
        
        // Always analyze if engine is on (works in all modes)
        if (appState.engineOn) {
            analyzePosition();
        }
    }
    
    // Ensure legal moves are available whenever the board is interactive.
    // This must run even when the FEN hasn't changed: exiting a game review
    // at the same position leaves allLegalMoves empty, and without this the
    // board would be unclickable until a page refresh.
    if (!appState.reviewActive && appState.allLegalMoves.length === 0) {
        fetchLegalMoves(appState.currentFen);
    }
    
    const historyDataKey = `${appState.moveHistory.length}-${appState.historyIndex}-${appState.reviewActive}`;
    if (historyDataKey !== appState.lastMoveHistoryData) {
        renderMoveHistory();
        appState.lastMoveHistoryData = historyDataKey;
    }
}

function renderLabels() {
    const fileLabels = document.getElementById('file-labels');
    const rankLabels = document.getElementById('rank-labels');
    const files = appState.flipped ? [...FILES].reverse() : FILES;
    const ranks = appState.flipped ? [...RANKS].reverse() : RANKS;
    fileLabels.innerHTML = files.map(f => `<span>${f}</span>`).join('');
    rankLabels.innerHTML = ranks.map(r => `<span>${r}</span>`).join('');
}

function renderBoard() {
    const boardEl = document.getElementById('board');
    const board = parseFEN(appState.currentFen);
    
    boardEl.innerHTML = '';
    
    for (let visualRow = 0; visualRow < 8; visualRow++) {
        for (let visualCol = 0; visualCol < 8; visualCol++) {
            const boardRow = appState.flipped ? 7 - visualRow : visualRow;
            const boardCol = appState.flipped ? 7 - visualCol : visualCol;
            
            const sqName = FILES[boardCol] + RANKS[boardRow];
            const piece = board[boardRow][boardCol];
            const isLight = (boardRow + boardCol) % 2 === 0;
            
            const square = document.createElement('div');
            square.className = `square ${isLight ? 'light' : 'dark'}`;
            square.dataset.square = sqName;
            
            if (appState.selectedSquare === sqName) square.classList.add('selected');
            if (appState.legalMoves.some(m => m.uci.slice(2,4) === sqName)) square.classList.add('legal-target');
            
            if (piece && PIECES[piece]) {
                const img = document.createElement('img');
                img.src = `static/pieces/${PIECES[piece]}.png`;
                img.draggable = true;
                img.dataset.square = sqName;
                square.appendChild(img);
            }
            
            boardEl.appendChild(square);
        }
    }
    
    renderLabels();
}

// Event delegation for board interactions
document.addEventListener('DOMContentLoaded', () => {
    const boardEl = document.getElementById('board');
    
    boardEl.addEventListener('click', (e) => {
        const square = e.target.closest('.square');
        if (!square) return;
        onSquareClick(square.dataset.square);
    });
    
    boardEl.addEventListener('dragstart', (e) => {
        const square = e.target.closest('.square');
        if (!square) return;
        onDragStart(e, square.dataset.square);
    });
    
    boardEl.addEventListener('dragover', (e) => {
        e.preventDefault();
    });
    
    boardEl.addEventListener('drop', (e) => {
        const square = e.target.closest('.square');
        if (!square) return;
        onDrop(e, square.dataset.square);
    });
    
    // renderAll (not just renderBoard) so legal moves get fetched on load —
    // otherwise the board is unclickable until some other action re-renders.
    renderAll();
});

async function fetchLegalMoves(fen) {
    const key = fenKey(fen);
    if (appState.legalMovesCache.has(key)) {
        appState.allLegalMoves = appState.legalMovesCache.get(key);
        return;
    }
    
    const resp = await fetch(`/api/legal-moves?fen=${encodeURIComponent(fen)}`);
    const data = await resp.json();
    appState.legalMovesCache.set(key, data.moves);
    appState.allLegalMoves = data.moves;
}

function onDragStart(e, sqName) {
    if (appState.reviewActive) return;
    appState.draggedFrom = sqName;
    updateState({
        selectedSquare: sqName,
        legalMoves: appState.allLegalMoves.filter(m => m.uci.slice(0,2) === sqName)
    });
    updateSquareHighlights();
}

function onDrop(e, sqName) {
    e.preventDefault();
    if (appState.reviewActive || !appState.draggedFrom) return;
    
    const move = appState.legalMoves.find(m => 
        m.uci === appState.draggedFrom + sqName || 
        m.uci === appState.draggedFrom + sqName + 'q'
    );
    
    if (move) {
        appState.draggedFrom = null;
        makeUserMove(move.uci);
    } else {
        appState.draggedFrom = null;
        updateState({ selectedSquare: null, legalMoves: [] });
    }
}

function onSquareClick(sqName) {
    if (appState.reviewActive) return;
    if (appState.selectedSquare) {
        const move = appState.legalMoves.find(m => 
            m.uci === appState.selectedSquare + sqName || 
            m.uci === appState.selectedSquare + sqName + 'q'
        );
        if (move) {
            makeUserMove(move.uci);
            updateState({ selectedSquare: null, legalMoves: [] });
        } else {
            updateState({ selectedSquare: null, legalMoves: [] });
        }
        return;
    }
    
    const movesFromSquare = appState.allLegalMoves.filter(m => m.uci.slice(0,2) === sqName);
    if (movesFromSquare.length > 0) {
        updateState({ selectedSquare: sqName, legalMoves: movesFromSquare });
        updateSquareHighlights();
    }
}

function updateSquareHighlights() {
    document.querySelectorAll('.square').forEach(sq => {
        sq.classList.remove('selected', 'legal-target');
        if (appState.selectedSquare === sq.dataset.square) sq.classList.add('selected');
        if (appState.legalMoves.some(m => m.uci.slice(2,4) === sq.dataset.square)) sq.classList.add('legal-target');
    });
}

function makeUserMove(uci) {
    fetch(`/api/make-move?fen=${encodeURIComponent(appState.currentFen)}&uci=${uci}`)
        .then(resp => resp.json())
        .then(data => {
            if (data.error) return;
            
            if (appState.historyIndex < appState.moveHistory.length - 1) {
                appState.moveHistory = appState.moveHistory.slice(0, appState.historyIndex + 1);
            }
            appState.moveHistory.push({ fen: data.fen, san: data.san });
            appState.historyIndex = appState.moveHistory.length - 1;
            
            updateState({
                currentFen: data.fen,
                selectedSquare: null,
                legalMoves: [],
                allLegalMoves: []
            });
        });
}

function getNodeForCurrentFen() {
    const key = fenKey(appState.currentFen);
    return appState.fenToNode[key] || null;
}

function renderMoveList() {
    if (appState.openingBookSource.startsWith('lichess')) {
        renderLichessOpeningMoves();
        return;
    }
    
    const moveListEl = document.getElementById('move-list');
    const statsEl = document.getElementById('position-stats');
    const node = getNodeForCurrentFen();
    
    const dataKey = JSON.stringify(node);
    if (dataKey === appState.lastMoveListData) return;
    appState.lastMoveListData = dataKey;
    
    moveListEl.innerHTML = '';
    
    if (!node || Object.keys(node).length === 0) {
        moveListEl.innerHTML = '<div style="color:#888">No games from this position</div>';
        statsEl.innerHTML = '';
        return;
    }
    
    const moves = Object.entries(node).sort((a, b) => b[1].count - a[1].count);
    let totalGames = 0, totalWhite = 0, totalBlack = 0, totalDraws = 0;
    
    for (const [uci, data] of moves) {
        totalGames += data.count;
        totalWhite += data.white_wins;
        totalBlack += data.black_wins;
        totalDraws += data.draws;
        
        const div = document.createElement('div');
        div.className = 'move-option';
        const wPct = Math.round(data.white_wins / data.count * 100);
        const dPct = Math.round(data.draws / data.count * 100);
        const bPct = 100 - wPct - dPct;
        
        div.innerHTML = `
            <span class="move-san">${data.san}</span>
            <div class="move-stats">${data.count} games (${data.as_white} as W, ${data.as_black} as B) - W:${wPct}% D:${dPct}% B:${bPct}%</div>
            <div class="move-bar">
                <div class="white-wins" style="width:${wPct}%"></div>
                <div class="draws" style="width:${dPct}%"></div>
                <div class="black-wins" style="width:${bPct}%"></div>
            </div>
        `;
        div.onclick = () => makeBookMove(data);
        moveListEl.appendChild(div);
    }
    
    if (totalGames > 0) {
        statsEl.innerHTML = `
            <strong>Position totals:</strong> ${totalGames} games<br>
            White wins: ${Math.round(totalWhite/totalGames*100)}% | 
            Draws: ${Math.round(totalDraws/totalGames*100)}% | 
            Black wins: ${Math.round(totalBlack/totalGames*100)}%
        `;
    }
}

async function uciToSan(uci, fen) {
    const cacheKey = `${fenKey(fen)}-${uci}`;
    if (appState.uciToSanCache.has(cacheKey)) {
        return appState.uciToSanCache.get(cacheKey);
    }
    
    try {
        const resp = await fetch(`/api/make-move?fen=${encodeURIComponent(fen)}&uci=${uci}`);
        const data = await resp.json();
        const san = data.san || uci;
        appState.uciToSanCache.set(cacheKey, san);
        return san;
    } catch {
        return uci;
    }
}

async function renderLichessOpeningMoves() {
    const moveListEl = document.getElementById('move-list');
    const statsEl = document.getElementById('position-stats');
    const fen = appState.currentFen;
    const cacheKey = `${appState.openingBookSource}-${fenKey(fen)}`;
    
    let data;
    if (appState.lichessExplorerCache.has(cacheKey)) {
        data = appState.lichessExplorerCache.get(cacheKey);
    } else {
        moveListEl.innerHTML = '<div style="color:#888">Loading...</div>';
        
        try {
            const variant = appState.openingBookSource === 'lichess-master' ? 'master' : 'player';
            const resp = await fetch(`/api/lichess/opening-explorer?fen=${encodeURIComponent(fen)}&variant=${variant}`);
            data = await resp.json();
            
            if (data.error) {
                moveListEl.innerHTML = '<div style="color:#888">No data available</div>';
                statsEl.innerHTML = '';
                return;
            }
            
            appState.lichessExplorerCache.set(cacheKey, data);
        } catch (err) {
            moveListEl.innerHTML = '<div style="color:#888">Error loading data</div>';
            return;
        }
    }
    
    moveListEl.innerHTML = '';
    
    if (!data.moves || data.moves.length === 0) {
        moveListEl.innerHTML = '<div style="color:#888">No games from this position</div>';
        statsEl.innerHTML = '';
        return;
    }
    
    const totalGames = data.white + data.draws + data.black;
    
    // Convert UCI moves to SAN (only top 15 moves for performance)
    const topMoves = data.moves.slice(0, 15);
    const movesWithSan = await Promise.all(
        topMoves.map(async (move) => ({
            ...move,
            displaySan: move.san || await uciToSan(move.uci, fen)
        }))
    );
    
    for (const move of movesWithSan) {
        const div = document.createElement('div');
        div.className = 'move-option';
        const wPct = Math.round(move.white / (move.white + move.draws + move.black) * 100);
        const dPct = Math.round(move.draws / (move.white + move.draws + move.black) * 100);
        const bPct = 100 - wPct - dPct;
        const totalMoveGames = move.white + move.draws + move.black;
        
        div.innerHTML = `
            <span class="move-san">${move.displaySan}</span>
            <div class="move-stats">${totalMoveGames} games - W:${wPct}% D:${dPct}% B:${bPct}%</div>
            <div class="move-bar">
                <div class="white-wins" style="width:${wPct}%"></div>
                <div class="draws" style="width:${dPct}%"></div>
                <div class="black-wins" style="width:${bPct}%"></div>
            </div>
        `;
        div.onclick = () => makeLichessMove(move.uci);
        moveListEl.appendChild(div);
    }
    
    if (totalGames > 0) {
        const wPct = Math.round(data.white / totalGames * 100);
        const dPct = Math.round(data.draws / totalGames * 100);
        const bPct = Math.round(data.black / totalGames * 100);
        statsEl.innerHTML = `
            <strong>Position totals:</strong> ${totalGames} games<br>
            White wins: ${wPct}% | Draws: ${dPct}% | Black wins: ${bPct}%
        `;
    }
}

async function makeLichessMove(uci) {
    const resp = await fetch(`/api/make-move?fen=${encodeURIComponent(appState.currentFen)}&uci=${uci}`);
    const data = await resp.json();
    
    if (data.error) return;
    
    if (appState.historyIndex < appState.moveHistory.length - 1) {
        appState.moveHistory = appState.moveHistory.slice(0, appState.historyIndex + 1);
    }
    appState.moveHistory.push({ fen: data.fen, san: data.san });
    appState.historyIndex = appState.moveHistory.length - 1;
    
    updateState({
        currentFen: data.fen,
        selectedSquare: null,
        legalMoves: [],
        allLegalMoves: []
    });
}

function makeBookMove(data) {
    if (appState.historyIndex < appState.moveHistory.length - 1) {
        appState.moveHistory = appState.moveHistory.slice(0, appState.historyIndex + 1);
    }
    appState.moveHistory.push({ fen: data.fen, san: data.san });
    appState.historyIndex = appState.moveHistory.length - 1;
    
    updateState({
        currentFen: data.fen,
        selectedSquare: null,
        legalMoves: [],
        allLegalMoves: []
    });
}

async function fetchAndRenderWinStats() {
    const fen = appState.currentFen;
    const winStatsEl = document.getElementById('win-stats');
    const cacheKey = `player-${fenKey(fen)}`;
    
    if (appState.lichessExplorerCache.has(cacheKey)) {
        renderWinStats(appState.lichessExplorerCache.get(cacheKey));
        return;
    }
    
    try {
        const resp = await fetch(`/api/lichess/opening-explorer?fen=${encodeURIComponent(fen)}&variant=player`);
        const data = await resp.json();
        
        if (data.error) {
            winStatsEl.innerHTML = '<div style="color:#888; font-size: 13px;">No data for position</div>';
            return;
        }
        
        appState.lichessExplorerCache.set(cacheKey, data);
        renderWinStats(data);
    } catch (err) {
        winStatsEl.innerHTML = '<div style="color:#888; font-size: 13px;">Error loading data</div>';
    }
}

function renderWinStats(data) {
    const winStatsEl = document.getElementById('win-stats');
    const totalGames = data.white + data.draws + data.black;
    
    if (totalGames < 10) {
        winStatsEl.innerHTML = '<div style="color:#888; font-size: 13px;">Insufficient data (<10 games)</div>';
        return;
    }
    
    const wPct = Math.round(data.white / totalGames * 100);
    const dPct = Math.round(data.draws / totalGames * 100);
    const bPct = Math.round(data.black / totalGames * 100);
    
    winStatsEl.innerHTML = `
        <div style="font-size: 13px; margin-bottom: 8px; color: #333;">${totalGames.toLocaleString()} human games</div>
        <div style="display: flex; flex-direction: column; gap: 6px;">
            <div style="display: flex; justify-content: space-between;">
                <span style="color: #333;">White wins:</span>
                <strong style="color: #333;">${wPct}%</strong>
            </div>
            <div style="display: flex; justify-content: space-between;">
                <span style="color: #666;">Draws:</span>
                <strong style="color: #666;">${dPct}%</strong>
            </div>
            <div style="display: flex; justify-content: space-between;">
                <span style="color: #333;">Black wins:</span>
                <strong style="color: #333;">${bPct}%</strong>
            </div>
        </div>
        <div style="margin-top: 10px; height: 20px; display: flex; border-radius: 2px; overflow: hidden; position: relative;">
            <div style="width: ${wPct}%; background: #f5f5f5; border: 1px solid #ccc;"></div>
            <div style="width: ${dPct}%; background: #999;"></div>
            <div style="width: ${bPct}%; background: #333;"></div>
            <div style="position: absolute; left: 50%; top: 0; bottom: 0; width: 2px; background: red;"></div>
        </div>
    `;
}

function renderMoveHistory() {
    const historyEl = document.getElementById('move-history');
    if (!historyEl) return;
    
    if (appState.reviewActive) {
        historyEl.innerHTML = '<span style="color:#888">Review mode active</span>';
        return;
    }
    
    if (appState.moveHistory.length === 0) {
        historyEl.innerHTML = '<span style="color:#888">No moves yet</span>';
        return;
    }
    
    let html = '';
    for (let i = 0; i < appState.moveHistory.length; i++) {
        if (i % 2 === 0) {
            html += `<span class="move-number">${Math.floor(i/2) + 1}.</span>`;
        }
        const isActive = i === appState.historyIndex;
        html += `<span class="history-move ${isActive ? 'active' : ''}" data-index="${i}">${appState.moveHistory[i].san}</span> `;
    }
    historyEl.innerHTML = html;
    
    document.querySelectorAll('.history-move').forEach(el => {
        el.onclick = () => {
            const idx = parseInt(el.dataset.index);
            appState.historyIndex = idx;
            updateState({
                currentFen: appState.moveHistory[idx].fen,
                selectedSquare: null,
                legalMoves: [],
                allLegalMoves: []
            });
        };
    });
}

function goBack() {
    if (appState.reviewActive) {
        prevMove();
        return;
    }
    if (appState.historyIndex > -1) {
        appState.historyIndex--;
        updateState({
            currentFen: appState.historyIndex === -1 ? START_FEN : appState.moveHistory[appState.historyIndex].fen,
            selectedSquare: null,
            legalMoves: [],
            allLegalMoves: []
        });
    }
}

function goForward() {
    if (appState.reviewActive) {
        nextMove();
        return;
    }
    if (appState.historyIndex < appState.moveHistory.length - 1) {
        appState.historyIndex++;
        updateState({
            currentFen: appState.moveHistory[appState.historyIndex].fen,
            selectedSquare: null,
            legalMoves: [],
            allLegalMoves: []
        });
    }
}

function reset() {
    if (appState.reviewActive) {
        goToMove(-1);
        return;
    }
    appState.moveHistory = [];
    appState.historyIndex = -1;
    updateState({
        currentFen: START_FEN,
        selectedSquare: null,
        legalMoves: [],
        allLegalMoves: []
    });
}

function buildFenIndex(tree, parentFen = null) {
    if (parentFen) {
        const key = fenKey(parentFen);
        if (!appState.fenToNode[key]) appState.fenToNode[key] = {};
        Object.assign(appState.fenToNode[key], tree);
    }
    for (const uci in tree) {
        const node = tree[uci];
        if (node.children && Object.keys(node.children).length > 0) {
            buildFenIndex(node.children, node.fen);
        }
    }
}

async function loadGames() {
    const source = document.getElementById('opening-book-source').value;
    appState.openingBookSource = source;
    
    if (source.startsWith('lichess')) {
        appState.openingTree = {};
        appState.fenToNode = {};
        document.getElementById('status').textContent = 'Using Lichess database';
        reset();
        // Switching source doesn't change the FEN, and renderAll only refreshes
        // the move list on FEN change — force it so the stale list is replaced.
        appState.lastMoveListData = null;
        renderMoveList();
        return;
    }
    
    const username = document.getElementById('username').value.trim();
    const platform = document.getElementById('platform').value;
    const timeControl = document.getElementById('time-control').value;
    const colorChoice = document.getElementById('color-choice').value;
    const months = document.getElementById('months-select').value;
    const status = document.getElementById('status');
    const progressBar = document.getElementById('progress-bar');
    const progressFill = progressBar.querySelector('.fill');
    
    if (!username) return;
    
    status.textContent = 'Connecting...';
    progressBar.style.display = 'block';
    progressFill.style.width = '0%';
    
    const eventSource = new EventSource(`/api/opening-book?username=${encodeURIComponent(username)}&platform=${platform}&time_control=${timeControl}&color=${colorChoice}&months=${months}`);
    
    eventSource.onmessage = (event) => {
        const data = JSON.parse(event.data);
        
        if (data.error) {
            status.textContent = data.error;
            progressBar.style.display = 'none';
            eventSource.close();
            return;
        }
        
        if (data.progress) {
            const pct = Math.round(data.progress / data.total * 100);
            progressFill.style.width = pct + '%';
            status.textContent = `Loading month ${data.progress}/${data.total}...`;
        }
        
        if (data.done) {
            appState.openingTree = data.tree;
            appState.fenToNode = {};
            appState.fenToNode[fenKey(START_FEN)] = appState.openingTree;
            buildFenIndex(appState.openingTree, null);
            
            status.textContent = `Loaded ${data.game_count} games for ${data.username}`;
            progressBar.style.display = 'none';
            eventSource.close();
            reset();
            // The book finishes loading while the board usually stays on the
            // start position, and renderAll only refreshes the move list when
            // the FEN changes — so force a re-render. Without this the book's
            // first moves stay hidden until the user plays a move.
            appState.lastMoveListData = null;
            renderMoveList();
        }
    };
    
    eventSource.onerror = () => {
        status.textContent = 'Connection error';
        progressBar.style.display = 'none';
        eventSource.close();
    };
}

let engineAnalysisTimeout = null;

function analyzePosition() {
    if (engineAnalysisTimeout) clearTimeout(engineAnalysisTimeout);
    
    engineAnalysisTimeout = setTimeout(() => {
        if (appState.engineEventSource) appState.engineEventSource.close();
        
        const evalBar = document.getElementById('eval-bar');
        const whiteSide = evalBar.querySelector('.white-side');
        const evalText = evalBar.querySelector('.eval-text');
        const linesEl = document.getElementById('engine-lines');
        
        evalText.textContent = '...';
        linesEl.innerHTML = '<div class="line"><span class="eval">...</span> <span class="pv">Analyzing...</span></div>';
        
        // Try Lichess cloud eval first for opening positions
        tryLichessCloudEval().then(success => {
            if (success) return;
            
            // Fallback to local Stockfish
            appState.engineEventSource = new EventSource(
                `/api/analyze?fen=${encodeURIComponent(appState.currentFen)}&threads=${appState.engineThreads}&hash=${appState.engineHash}&depth=${appState.engineDepth}`
            );
            
            appState.engineEventSource.onmessage = (event) => {
                const data = JSON.parse(event.data);
                
                if (data.error) {
                    evalText.textContent = 'engine error';
                    linesEl.innerHTML = `<div class="line"><span class="pv">${data.error}</span></div>`;
                    appState.engineEventSource.close();
                    appState.engineEventSource = null;
                    return;
                }
                
                if (data.lines && data.lines.length > 0) {
                    const top = data.lines[0];
                    evalText.textContent = `${top.eval} (d${top.depth})`;
                    const pct = Math.min(100, Math.max(0, 50 + top.eval_num * 5));
                    whiteSide.style.width = pct + '%';
                    
                    linesEl.innerHTML = data.lines.map(line => 
                        `<div class="line"><span class="eval">${line.eval}</span> <span class="pv">${line.pv}</span></div>`
                    ).join('');
                }
            };
            
            appState.engineEventSource.onerror = () => {
                appState.engineEventSource.close();
                appState.engineEventSource = null;
            };
        });
    }, 150);
}

async function tryLichessCloudEval() {
    // Don't try cloud eval if engine is off
    if (!appState.engineOn) return false;
    
    try {
        const resp = await fetch(`/api/lichess/cloud-eval?fen=${encodeURIComponent(appState.currentFen)}&multiPv=3`);
        if (resp.status !== 200) return false;
        
        const data = await resp.json();
        if (!data.pvs || data.pvs.length === 0) return false;
        
        const evalBar = document.getElementById('eval-bar');
        const whiteSide = evalBar.querySelector('.white-side');
        const evalText = evalBar.querySelector('.eval-text');
        const linesEl = document.getElementById('engine-lines');
        
        const topPv = data.pvs[0];
        const cp = topPv.cp !== undefined ? topPv.cp / 100 : null;
        const mate = topPv.mate !== undefined ? topPv.mate : null;
        
        if (mate !== null) {
            evalText.textContent = `M${mate} (cloud)`;
            const pct = mate > 0 ? 100 : 0;
            whiteSide.style.width = pct + '%';
        } else if (cp !== null) {
            evalText.textContent = `${cp > 0 ? '+' : ''}${cp.toFixed(2)} (cloud)`;
            const pct = Math.min(100, Math.max(0, 50 + cp * 5));
            whiteSide.style.width = pct + '%';
        }
        
        // Convert all lines to SAN notation with caching
        const linesHtml = await Promise.all(data.pvs.map(async (pv) => {
            const evalStr = pv.mate !== undefined ? `M${pv.mate}` : 
                            pv.cp !== undefined ? `${pv.cp > 0 ? '+' : ''}${(pv.cp / 100).toFixed(2)}` : '?';
            
            if (!pv.moves) {
                return `<div class="line"><span class="eval">${evalStr}</span> <span class="pv"></span></div>`;
            }
            
            // Convert all lines to SAN (caching prevents excessive API calls)
            const uciMoves = pv.moves.split(' ').slice(0, 8);
            const sanMoves = [];
            let currentFen = appState.currentFen;
            
            for (const uci of uciMoves) {
                const san = await uciToSan(uci, currentFen);
                sanMoves.push(san);
                // Get next FEN - check cache first
                const moveKey = `${fenKey(currentFen)}-${uci}`;
                if (appState.uciToSanCache.has(moveKey + '-fen')) {
                    currentFen = appState.uciToSanCache.get(moveKey + '-fen');
                } else {
                    try {
                        const resp = await fetch(`/api/make-move?fen=${encodeURIComponent(currentFen)}&uci=${uci}`);
                        const data = await resp.json();
                        if (data.fen) {
                            currentFen = data.fen;
                            appState.uciToSanCache.set(moveKey + '-fen', data.fen);
                        } else break;
                    } catch {
                        break;
                    }
                }
            }
            
            return `<div class="line"><span class="eval">${evalStr}</span> <span class="pv">${sanMoves.join(' ')}</span></div>`;
        }));
        
        linesEl.innerHTML = linesHtml.join('');
        
        return true;
    } catch (err) {
        return false;
    }
}

function toggleEngine() {
    appState.engineOn = !appState.engineOn;
    const btn = document.getElementById('engine-btn');
    const evalBar = document.getElementById('eval-bar');
    const linesEl = document.getElementById('engine-lines');
    
    btn.textContent = appState.engineOn ? 'Engine: On' : 'Engine: Off';
    btn.classList.toggle('active', appState.engineOn);
    evalBar.style.display = appState.engineOn ? 'block' : 'none';
    linesEl.style.display = appState.engineOn ? 'block' : 'none';
    
    if (appState.engineOn) {
        analyzePosition();
    } else if (appState.engineEventSource) {
        appState.engineEventSource.close();
        appState.engineEventSource = null;
    }
}

async function analyzeGame() {
    const input = document.getElementById('game-input').value.trim();
    const depth = parseInt(document.getElementById('analysis-depth').value);
    const status = document.getElementById('analysis-status');
    const results = document.getElementById('analysis-results');
    const summary = document.getElementById('analysis-summary');
    const controls = document.getElementById('analysis-controls');
    
    if (!input) return;
    
    status.textContent = 'Analyzing game...';
    results.innerHTML = '';
    summary.innerHTML = '';
    controls.style.display = 'none';
    
    try {
        const resp = await fetch('/api/analyze-game', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ input, depth, threads: appState.engineThreads, hash: appState.engineHash })
        });
        
        const data = await resp.json();
        
        if (data.error) {
            status.textContent = data.error;
            return;
        }
        
        appState.analyzedGame = data;
        appState.currentMoveIndex = -1;
        appState.reviewActive = true;
        appState.allLegalMoves = [];
        document.getElementById('exit-review-btn').style.display = 'inline-block';
        
        status.textContent = '';
        summary.innerHTML = `
            <strong>${data.white_player} vs ${data.black_player} - Result: ${data.result}</strong><br>
            White: Avg Loss ${data.white_avg_loss} | Median Loss ${data.white_median_loss}<br>
            Black: Avg Loss ${data.black_avg_loss} | Median Loss ${data.black_median_loss}
        `;
        
        let pgn = '';
        data.moves.forEach((m, i) => {
            const moveNum = Math.floor(i / 2) + 1;
            if (i % 2 === 0) pgn += `<span class="move-number">${moveNum}.</span>`;
            pgn += `<span class="pgn-move ${m.classification}" data-index="${i}">${m.move}</span> `;
        });
        
        results.innerHTML = pgn;
        controls.style.display = 'flex';
        
        document.querySelectorAll('.pgn-move').forEach(el => {
            el.onclick = () => goToMove(parseInt(el.dataset.index));
        });
        
        goToMove(-1);
    } catch (err) {
        status.textContent = 'Error analyzing game';
    }
}

function goToMove(index) {
    if (!appState.analyzedGame) return;
    if (index < -1 || index >= appState.analyzedGame.moves.length) return;
    
    appState.currentMoveIndex = index;
    
    // Update state directly and only render board for speed
    appState.currentFen = appState.analyzedGame.fens[index + 1];
    appState.selectedSquare = null;
    appState.legalMoves = [];
    appState.allLegalMoves = [];
    
    // Only render board in review mode
    renderBoard();
    appState.lastRenderedFen = appState.currentFen;
    
    // Update engine if it's on
    if (appState.engineOn) {
        analyzePosition();
    }
    
    document.querySelectorAll('.pgn-move').forEach((el, i) => {
        el.classList.toggle('active', i === index);
    });
}

function nextMove() {
    if (!appState.analyzedGame) return;
    if (appState.currentMoveIndex < appState.analyzedGame.moves.length - 1) {
        goToMove(appState.currentMoveIndex + 1);
    }
}

function prevMove() {
    if (!appState.analyzedGame) return;
    if (appState.currentMoveIndex >= 0) {
        goToMove(appState.currentMoveIndex - 1);
    }
}

function exitReview() {
    appState.analyzedGame = null;
    appState.reviewActive = false;
    appState.currentMoveIndex = -1;
    document.getElementById('exit-review-btn').style.display = 'none';
    document.getElementById('analysis-controls').style.display = 'none';
    document.querySelectorAll('.pgn-move').forEach(el => el.classList.remove('active'));
    
    if (appState.historyIndex >= 0 && appState.historyIndex < appState.moveHistory.length) {
        updateState({
            currentFen: appState.moveHistory[appState.historyIndex].fen,
            selectedSquare: null,
            legalMoves: [],
            allLegalMoves: []
        });
    } else {
        updateState({
            currentFen: START_FEN,
            selectedSquare: null,
            legalMoves: [],
            allLegalMoves: []
        });
    }
}

// Event listeners
document.getElementById('load-btn').onclick = loadGames;
document.getElementById('flip-btn').onclick = () => { 
    appState.flipped = !appState.flipped; 
    scheduleRender();
};
document.getElementById('reset-btn').onclick = reset;
document.getElementById('back-btn').onclick = goBack;
document.getElementById('forward-btn').onclick = goForward;
document.getElementById('engine-btn').onclick = toggleEngine;
document.getElementById('analyze-game-btn').onclick = analyzeGame;
document.getElementById('prev-move-btn').onclick = prevMove;
document.getElementById('next-move-btn').onclick = nextMove;
document.getElementById('start-pos-btn').onclick = () => goToMove(-1);
document.getElementById('exit-review-btn').onclick = exitReview;
document.getElementById('username').onkeypress = (e) => { if (e.key === 'Enter') loadGames(); };

document.getElementById('engine-settings-btn').onclick = () => {
    document.getElementById('engine-threads').value = appState.engineThreads;
    document.getElementById('engine-hash').value = appState.engineHash;
    document.getElementById('engine-depth').value = appState.engineDepth;
    document.getElementById('engine-settings-modal').style.display = 'flex';
};

document.getElementById('engine-settings-cancel').onclick = () => {
    document.getElementById('engine-settings-modal').style.display = 'none';
};

document.getElementById('engine-settings-save').onclick = () => {
    appState.engineThreads = parseInt(document.getElementById('engine-threads').value);
    appState.engineHash = parseInt(document.getElementById('engine-hash').value);
    appState.engineDepth = parseInt(document.getElementById('engine-depth').value);
    localStorage.setItem('engineThreads', appState.engineThreads);
    localStorage.setItem('engineHash', appState.engineHash);
    localStorage.setItem('engineDepth', appState.engineDepth);
    document.getElementById('engine-settings-modal').style.display = 'none';
    if (appState.engineOn) analyzePosition();
};

document.getElementById('load-recent-game-btn').onclick = async () => {
    const username = document.getElementById('recent-game-username').value.trim();
    const platform = document.getElementById('recent-game-platform').value;
    const status = document.getElementById('analysis-status');
    
    if (!username) {
        status.textContent = 'Please enter a username';
        return;
    }
    
    status.textContent = 'Loading most recent game...';
    
    try {
        const resp = await fetch('/api/recent-game', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, platform })
        });
        
        const data = await resp.json();
        
        if (data.error) {
            status.textContent = data.error;
            return;
        }
        
        document.getElementById('game-input').value = data.pgn;
        analyzeGame();
    } catch (err) {
        status.textContent = 'Error loading recent game';
    }
};

document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goBack();
    } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goForward();
    }
});
