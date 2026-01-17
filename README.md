# Pychess Analysis

A web-based chess analysis application that integrates with Stockfish engine and Lichess API for move analysis and game exploration. 
Features:
- Customizable Engine Analysis
- Human Win % For Each Position (requires using the Lichess Player DB as opening book)
- Auto-import games from Chess.com and Lichess
- Chess.com-style Game Review
- Depth-40 analysis of opening positions via Lichess API

Project is a WIP. Known issues with switching between game review and opening book exploration. Refreshing the page fixes most issues.

## Setup

1. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

2. Download Stockfish engine and update the path in `app.py`:
   ```python
   ENGINE_PATH = r"path/to/stockfish.exe"
   ```

3. (Optional) Create a `.env` file with your Lichess API token:
   ```
   LICHESS_API_TOKEN=your_token_here
   ```

4. Run the application:
   ```bash
   python start.py
   ```

The app will open in your browser at http://localhost:5000
