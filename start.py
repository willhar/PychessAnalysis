import subprocess
import sys
import webbrowser
import time

proc = subprocess.Popen([sys.executable, "app.py"])
time.sleep(1)
webbrowser.open("http://localhost:5000")
proc.wait()