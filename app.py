from flask import Flask, jsonify, request, send_from_directory, Response
import requests
import chess.pgn
import chess.engine
import io
import json
import shutil
import glob
from dotenv import load_dotenv
import os

load_dotenv()

app = Flask(__name__, static_folder='static')

# Engine resolution order:
#   1. STOCKFISH_PATH environment variable
#   2. `stockfish` on PATH
#   3. any executable named stockfish* inside the project's engine/ directory
PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))

def find_engine():
    env_path = os.getenv('STOCKFISH_PATH', '')
    if env_path and os.path.isfile(env_path) and os.access(env_path, os.X_OK):
        return env_path
    on_path = shutil.which('stockfish')
    if on_path:
        return on_path
    for pattern in ('engine/stockfish*', 'engine/*/stockfish*'):
        for candidate in sorted(glob.glob(os.path.join(PROJECT_DIR, pattern))):
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
    return None

ENGINE_PATH = find_engine()
ENGINE_ERROR = (
    "Stockfish engine not found. Set the STOCKFISH_PATH environment variable, "
    "put 'stockfish' on your PATH, or drop the engine binary into the project's "
    "engine/ directory."
) if ENGINE_PATH is None else None

CACHE_DIR = os.path.join(PROJECT_DIR, "cache")
LICHESS_TOKEN = os.getenv('LICHESS_API_TOKEN', '')

import hashlib

if not os.path.exists(CACHE_DIR):
    os.makedirs(CACHE_DIR)

STANDARD_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

def cp_from_score(score):
    """Score -> centipawns. python-chess returns None for mate scores,
    so flatten mates to +/-10000 (sign = who is getting mated)."""
    if score.is_mate():
        return 10000 if score.mate() > 0 else -10000
    return score.score()

def build_opening_tree(games):
    tree = {}
    
    for game_data in games:
        pgn_io = io.StringIO(game_data["pgn"])
        game = chess.pgn.read_game(pgn_io)
        if not game:
            continue
        
        board = game.board()
        if board.fen() != STANDARD_START:
            continue
        
        color = game_data["color"]
        result = game_data["result"]
        
        current = tree
        for node in game.mainline():
            move = node.move
            uci = move.uci()
            san = board.san(move)
            board.push(move)
            fen = board.fen()
            
            if uci not in current:
                current[uci] = {"san": san, "fen": fen, "count": 0, "white_wins": 0, "black_wins": 0, "draws": 0, "as_white": 0, "as_black": 0, "children": {}}
            
            current[uci]["count"] += 1
            if color == "white":
                current[uci]["as_white"] += 1
            else:
                current[uci]["as_black"] += 1
            
            if result == "1-0":
                current[uci]["white_wins"] += 1
            elif result == "0-1":
                current[uci]["black_wins"] += 1
            else:
                current[uci]["draws"] += 1
            
            current = current[uci]["children"]
    
    return tree

@app.route('/')
def index():
    return send_from_directory('.', 'index.html')

@app.route('/app.js')
def serve_js():
    return send_from_directory('.', 'app.js')

@app.route('/styles.css')
def serve_css():
    return send_from_directory('.', 'styles.css')

@app.route('/api/opening-book', methods=['GET'])
def get_opening_book():
    username = request.args.get('username')
    platform = request.args.get('platform', 'chesscom')
    time_control = request.args.get('time_control')
    color_choice = request.args.get('color', 'white')
    months = int(request.args.get('months', 12))
    
    if not username:
        return jsonify({"error": "Username required"}), 400
    
    if time_control == "all":
        time_control = None
    
    def generate():
        username_lower = username.lower()
        headers = {'User-Agent': 'OpeningBookApp/1.0'}
        
        cache_key = hashlib.md5(f"{username_lower}_{platform}_{time_control}_{color_choice}_{months}".encode()).hexdigest()
        cache_file = os.path.join(CACHE_DIR, f"{cache_key}.json")
        
        if os.path.exists(cache_file):
            import time
            file_age = time.time() - os.path.getmtime(cache_file)
            if file_age < 86400:
                with open(cache_file, 'r') as f:
                    cached_data = json.load(f)
                    yield f"data: {json.dumps({'done': True, 'username': username, 'game_count': cached_data['game_count'], 'tree': cached_data['tree']})}\n\n"
                    return
        
        games = []
        
        if platform == 'lichess':
            import datetime
            since_ts = int((datetime.datetime.now() - datetime.timedelta(days=months*30)).timestamp() * 1000)
            
            perf_map = {'bullet': 'bullet', 'blitz': 'blitz', 'rapid': 'rapid', 'all': None}
            perf_type = perf_map.get(time_control)
            
            url = f"https://lichess.org/api/games/user/{username_lower}"
            params = {'since': since_ts, 'pgnInJson': 'true'}
            if perf_type:
                params['perfType'] = perf_type
            
            headers['Accept'] = 'application/x-ndjson'
            resp = requests.get(url, headers=headers, params=params, stream=True)
            
            if resp.status_code != 200:
                yield f"data: {json.dumps({'error': 'User not found'})}\n\n"
                return
            
            game_count = 0
            for line in resp.iter_lines():
                if line:
                    game_data = json.loads(line)
                    pgn = game_data.get('pgn', '')
                    players = game_data.get('players', {})
                    
                    white_name = players.get('white', {}).get('user', {}).get('name', '').lower()
                    black_name = players.get('black', {}).get('user', {}).get('name', '').lower()
                    
                    if username_lower == white_name:
                        color = 'white'
                    elif username_lower == black_name:
                        color = 'black'
                    else:
                        continue
                    
                    if color != color_choice:
                        continue
                    
                    winner = game_data.get('winner')
                    if winner == 'white':
                        result = '1-0'
                    elif winner == 'black':
                        result = '0-1'
                    else:
                        result = '1/2-1/2'
                    
                    games.append({'pgn': pgn, 'color': color, 'result': result})
                    game_count += 1
                    
                    if game_count % 50 == 0:
                        yield f"data: {json.dumps({'progress': game_count, 'total': game_count})}\n\n"
            
            yield f"data: {json.dumps({'progress': game_count, 'total': game_count})}\n\n"
        else:
            base_url = f"https://api.chess.com/pub/player/{username_lower}/games/archives"
            resp = requests.get(base_url, headers=headers)
            if resp.status_code != 200:
                yield f"data: {json.dumps({'error': 'User not found'})}\n\n"
                return
            
            archives = resp.json().get("archives", [])[-months:]
            total = len(archives)
            
            for i, archive_url in enumerate(archives):
                yield f"data: {json.dumps({'progress': i + 1, 'total': total})}\n\n"
                archive_resp = requests.get(archive_url, headers=headers)
                if archive_resp.status_code != 200:
                    continue
                for game in archive_resp.json().get("games", []):
                    if time_control and game.get("time_class") != time_control:
                        continue
                    pgn = game.get("pgn", "")
                    white = game["white"]["username"].lower()
                    black = game["black"]["username"].lower()
                    if username_lower == white:
                        color = "white"
                    elif username_lower == black:
                        color = "black"
                    else:
                        continue
                    
                    if color != color_choice:
                        continue
                    white_result = game["white"].get("result", "")
                    if white_result == "win":
                        result = "1-0"
                    elif white_result in ["checkmated", "resigned", "timeout", "abandoned", "lose"]:
                        result = "0-1"
                    else:
                        result = "1/2-1/2"
                    games.append({"pgn": pgn, "color": color, "result": result})
        
        tree = build_opening_tree(games)
        
        with open(cache_file, 'w') as f:
            json.dump({'tree': tree, 'game_count': len(games)}, f)
        
        yield f"data: {json.dumps({'done': True, 'username': username, 'game_count': len(games), 'tree': tree})}\n\n"
    
    return Response(generate(), mimetype='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@app.route('/api/analyze', methods=['GET'])
def analyze():
    fen = request.args.get('fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
    threads = int(request.args.get('threads', 4))
    hash_size = int(request.args.get('hash', 512))
    depth = int(request.args.get('depth', 18))
    
    def generate():
        if ENGINE_PATH is None:
            yield f"data: {json.dumps({'error': ENGINE_ERROR})}\n\n"
            return
        engine = chess.engine.SimpleEngine.popen_uci(ENGINE_PATH)
        try:
            engine.configure({
                "Threads": threads,
                "Hash": hash_size
            })
            board = chess.Board(fen)
            
            all_lines = {}
            with engine.analysis(board, chess.engine.Limit(depth=depth), multipv=3) as analysis:
                for info in analysis:
                    if "score" not in info or "pv" not in info:
                        continue
                    
                    multipv_index = info.get("multipv", 1)
                    
                    score = info["score"].white()
                    if score.is_mate():
                        eval_str = f"M{score.mate()}"
                        eval_num = 10000 if score.mate() > 0 else -10000
                    else:
                        eval_num = score.score() / 100
                        eval_str = f"{eval_num:+.2f}"
                    
                    pv_moves = info["pv"]
                    pv_san = []
                    temp_board = board.copy()
                    move_num = temp_board.fullmove_number
                    for j, m in enumerate(pv_moves[:10]):
                        if temp_board.turn:
                            pv_san.append(f"{move_num}.")
                            move_num += 1
                        elif j == 0:
                            pv_san.append(f"{move_num-1}...")
                        pv_san.append(temp_board.san(m))
                        temp_board.push(m)
                    
                    all_lines[multipv_index] = {
                        "eval": eval_str,
                        "eval_num": eval_num,
                        "pv": " ".join(pv_san),
                        "depth": info.get("depth", 0)
                    }
                    
                    if len(all_lines) > 0:
                        lines = [all_lines[i] for i in sorted(all_lines.keys())]
                        yield f"data: {json.dumps({'lines': lines})}\n\n"
        finally:
            engine.quit()
    
    return Response(generate(), mimetype='text/event-stream', headers={'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no'})

@app.route('/api/legal-moves', methods=['GET'])
def legal_moves():
    fen = request.args.get('fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')
    board = chess.Board(fen)
    moves = []
    for move in board.legal_moves:
        moves.append({"uci": move.uci(), "san": board.san(move)})
    return jsonify({"moves": moves, "fen": fen})

@app.route('/api/make-move', methods=['GET'])
def make_move():
    fen = request.args.get('fen')
    uci = request.args.get('uci')
    board = chess.Board(fen)
    move = chess.Move.from_uci(uci)
    if move not in board.legal_moves:
        return jsonify({"error": "Illegal move"}), 400
    san = board.san(move)
    board.push(move)
    return jsonify({"fen": board.fen(), "san": san})

@app.route('/api/analyze-game', methods=['POST'])
def analyze_game():
    data = request.json
    game_input = data.get('input', '').strip()
    depth = int(data.get('depth', 10))
    threads = int(data.get('threads', 4))
    hash_size = int(data.get('hash', 512))
    
    if game_input.startswith('[Event') and (' 1.' in game_input or ' 1...' in game_input):
        pass
    elif 'chess.com/game/' in game_input:
        try:
            import re
            
            match = re.search(r'/game/(live|daily)/(\d+)', game_input)
            if not match:
                return jsonify({"error": "Invalid chess.com URL format"}), 400
            
            game_type = match.group(1)
            game_id = match.group(2)
            headers = {'User-Agent': 'Mozilla/5.0'}
            
            game_resp = requests.get(f'https://www.chess.com/callback/{game_type}/game/{game_id}', headers=headers, timeout=10)
            if game_resp.status_code != 200:
                return jsonify({"error": "Could not fetch game data from chess.com"}), 404
            
            game_data = game_resp.json()['game']
            pgn_headers = game_data.get('pgnHeaders', {})
            
            username = pgn_headers.get('White', '').lower()
            date_str = pgn_headers.get('Date', '')
            
            if not username or not date_str:
                return jsonify({"error": "Could not extract game information"}), 400
            
            year, month, _ = date_str.split('.')
            
            archive_resp = requests.get(f'https://api.chess.com/pub/player/{username}/games/{year}/{month}', headers=headers, timeout=10)
            if archive_resp.status_code != 200:
                return jsonify({"error": "Could not fetch game from chess.com archive"}), 404
            
            games = archive_resp.json().get('games', [])
            game_input = None
            
            for game in games:
                if str(game.get('url', '')).endswith(game_id):
                    game_input = game.get('pgn', '')
                    break
            
            if not game_input or '[Event' not in game_input:
                return jsonify({"error": "Could not find game PGN in archive"}), 404
                
        except Exception as e:
            return jsonify({"error": f"Chess.com error: {str(e)}"}), 400
    
    elif 'lichess.org/' in game_input:
        try:
            import re
            match = re.search(r'lichess\.org/(\w{8})', game_input)
            if not match:
                return jsonify({"error": "Invalid Lichess URL"}), 400
            
            game_id = match.group(1)
            headers = {'Accept': 'application/x-chess-pgn'}
            pgn_url = f"https://lichess.org/game/export/{game_id}"
            pgn_resp = requests.get(pgn_url, headers=headers)
            
            if pgn_resp.status_code != 200:
                return jsonify({"error": "Could not fetch game"}), 404
            
            game_input = pgn_resp.text
        except Exception as e:
            return jsonify({"error": f"Could not parse Lichess link: {str(e)}"}), 400
    
    pgn_io = io.StringIO(game_input)
    game = chess.pgn.read_game(pgn_io)
    if not game:
        return jsonify({"error": "Invalid PGN"}), 400
    
    if ENGINE_PATH is None:
        return jsonify({"error": ENGINE_ERROR}), 500
    
    game_result = game.headers.get("Result", "*")
    white_player = game.headers.get("White", "White")
    black_player = game.headers.get("Black", "Black")
    
    engine = chess.engine.SimpleEngine.popen_uci(ENGINE_PATH)
    engine.configure({
        "Threads": threads,
        "Hash": hash_size
    })
    board = game.board()
    analysis_results = []
    fens = [board.fen()]
    
    white_losses = []
    black_losses = []
    
    try:
        for node in game.mainline():
            move = node.move
            san = board.san(move)
            turn = board.turn
            
            info = engine.analyse(board, chess.engine.Limit(depth=depth))
            best_move = info.get("pv", [None])[0]
            
            score_before = info["score"].white()
            before_cp = cp_from_score(score_before)
            
            board.push(move)
            fens.append(board.fen())
            
            info_after = engine.analyse(board, chess.engine.Limit(depth=depth))
            score_after = info_after["score"].white()
            after_cp = cp_from_score(score_after)
            
            if turn:
                cp_loss = before_cp - after_cp
                if cp_loss > 0:
                    white_losses.append(cp_loss)
            else:
                cp_loss = after_cp - before_cp
                if cp_loss > 0:
                    black_losses.append(cp_loss)
            
            # Only losses count against the side to move: a move that improves
            # the evaluation (cp_loss <= 0) is never a mistake, no matter how
            # large the improvement is.
            loss = max(cp_loss, 0)
            classification = "excellent"
            if not (best_move and move.uci() == best_move.uci()) and loss >= 30:
                if loss < 100:
                    classification = "inaccuracy"
                elif loss < 200:
                    classification = "mistake"
                else:
                    classification = "blunder"
            
            analysis_results.append({
                "move": san,
                "classification": classification,
                "cp_loss": int(loss),
                "fen": board.fen()
            })
    finally:
        engine.quit()
    
    white_avg_loss = sum(white_losses) / len(white_losses) / 100 if white_losses else 0
    black_avg_loss = sum(black_losses) / len(black_losses) / 100 if black_losses else 0
    
    white_median_loss = sorted(white_losses)[len(white_losses)//2] / 100 if white_losses else 0
    black_median_loss = sorted(black_losses)[len(black_losses)//2] / 100 if black_losses else 0
    
    return jsonify({
        "moves": analysis_results,
        "fens": fens,
        "white_avg_loss": round(white_avg_loss, 2),
        "black_avg_loss": round(black_avg_loss, 2),
        "white_median_loss": round(white_median_loss, 2),
        "black_median_loss": round(black_median_loss, 2),
        "result": game_result,
        "white_player": white_player,
        "black_player": black_player
    })

@app.route('/api/recent-game', methods=['POST'])
def get_recent_game():
    data = request.json
    username = data.get('username', '').strip().lower()
    platform = data.get('platform', 'chesscom')
    
    if not username:
        return jsonify({"error": "Username required"}), 400
    
    try:
        headers = {'User-Agent': 'Mozilla/5.0'}
        
        if platform == 'lichess':
            url = f"https://lichess.org/api/games/user/{username}"
            params = {'max': 1, 'pgnInJson': 'false'}
            headers['Accept'] = 'application/x-ndjson'
            
            resp = requests.get(url, headers=headers, params=params, timeout=10)
            if resp.status_code != 200:
                return jsonify({"error": "Could not fetch games from Lichess"}), 404
            
            for line in resp.iter_lines():
                if line:
                    game_data = json.loads(line)
                    game_id = game_data.get('id', '')
                    
                    export_headers = dict(headers)
                    export_headers['Accept'] = 'application/x-chess-pgn'
                    pgn_resp = requests.get(f"https://lichess.org/game/export/{game_id}.pgn", headers=export_headers, timeout=10)
                    if pgn_resp.status_code != 200:
                        return jsonify({"error": "Could not fetch PGN"}), 404
                    
                    return jsonify({"pgn": pgn_resp.text})
            
            return jsonify({"error": "No games found"}), 404
        else:
            base_url = f"https://api.chess.com/pub/player/{username}/games/archives"
            resp = requests.get(base_url, headers=headers, timeout=10)
            
            if resp.status_code != 200:
                return jsonify({"error": "Could not fetch games from Chess.com"}), 404
            
            archives = resp.json().get("archives", [])
            if not archives:
                return jsonify({"error": "No games found"}), 404
            
            import datetime
            latest_game = None
            latest_end_time = 0
            
            for archive_url in reversed(archives[-3:]):
                archive_resp = requests.get(archive_url, headers=headers, timeout=10)
                if archive_resp.status_code != 200:
                    continue
                
                games = archive_resp.json().get("games", [])
                for game in reversed(games):
                    end_time = game.get('end_time', 0)
                    if end_time > latest_end_time:
                        latest_end_time = end_time
                        latest_game = game
                
                if latest_game:
                    break
            
            if not latest_game:
                return jsonify({"error": "No completed games found"}), 404
            
            pgn = latest_game.get('pgn', '')
            if not pgn:
                return jsonify({"error": "No PGN found for game"}), 404
            
            return jsonify({"pgn": pgn})
    except Exception as e:
        return jsonify({"error": f"Error: {str(e)}"}), 400

@app.route('/api/lichess/cloud-eval', methods=['GET'])
def lichess_cloud_eval():
    fen = request.args.get('fen', '')
    multi_pv = int(request.args.get('multiPv', 3))
    
    try:
        headers = {'User-Agent': 'WillsChessTool/1.0'}
        if LICHESS_TOKEN:
            headers['Authorization'] = f'Bearer {LICHESS_TOKEN}'
        
        params = {'fen': fen, 'multiPv': multi_pv}
        resp = requests.get('https://lichess.org/api/cloud-eval', headers=headers, params=params, timeout=5)
        
        if resp.status_code == 200:
            return jsonify(resp.json())
        else:
            return jsonify({"error": "Cloud eval not available"}), resp.status_code
    except Exception as e:
        return jsonify({"error": str(e)}), 500

@app.route('/api/lichess/opening-explorer', methods=['GET'])
def lichess_opening_explorer():
    fen = request.args.get('fen', '')
    variant = request.args.get('variant', 'master')
    speeds = request.args.get('speeds', 'blitz,rapid,classical')
    ratings = request.args.get('ratings', '2000,2200,2500')
    
    try:
        headers = {'User-Agent': 'WillsChessTool/1.0'}
        if LICHESS_TOKEN:
            headers['Authorization'] = f'Bearer {LICHESS_TOKEN}'
        
        if variant == 'master':
            url = 'https://explorer.lichess.ovh/masters'
            params = {'fen': fen}
        else:
            url = 'https://explorer.lichess.ovh/lichess'
            params = {'fen': fen, 'speeds': speeds, 'ratings': ratings}
        
        resp = requests.get(url, headers=headers, params=params, timeout=5)
        
        if resp.status_code == 200:
            return jsonify(resp.json())
        else:
            return jsonify({"error": "Opening explorer not available"}), resp.status_code
    except Exception as e:
        return jsonify({"error": str(e)}), 500

if __name__ == '__main__':
    # Defaults keep local dev behavior (localhost + auto-reload).
    # Set HOST=0.0.0.0 (and FLASK_DEBUG=0) to expose on the network.
    host = os.getenv('HOST', '127.0.0.1')
    debug = os.getenv('FLASK_DEBUG', '1') == '1'
    app.run(host=host, port=5000, debug=debug)
