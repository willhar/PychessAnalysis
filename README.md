# Pychess Analysis

A web-based chess analysis application that integrates with Stockfish engine and Lichess API for move analysis and game exploration. 

Features:
- Customizable Engine Analysis
- Human Win % For Each Position (requires using the Lichess Player DB as opening book)
- Auto-import games from Chess.com and Lichess
- Chess.com-style Game Review
- Depth-40 analysis of opening positions via Lichess API

## Setup

1. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

2. Get a Stockfish engine. The app finds it automatically, in this order:
   - `STOCKFISH_PATH` environment variable
   - `stockfish` on your `PATH`
   - any executable named `stockfish*` inside the project's `engine/` directory

   For example, on Linux:
   ```bash
   mkdir -p engine && cd engine
   curl -sL -o sf.tar.gz https://github.com/official-stockfish/Stockfish/releases/latest/download/stockfish-linux-x86-64-universal.tar.gz
   tar xzf sf.tar.gz
   mv stockfish/stockfish-linux-x86-64-universal stockfish-bin && rm -rf stockfish sf.tar.gz
   mv stockfish-bin stockfish && chmod +x stockfish
   ```
   (Or just drop the engine binary anywhere under `engine/` and name it `stockfish`.)

3. (Optional) Create a `.env` file with your Lichess API token:
   ```
   LICHESS_API_TOKEN=your_token_here
   ```

4. Run the application:
   ```bash
   python start.py
   ```

The app will open in your browser at http://localhost:5000