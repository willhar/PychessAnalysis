import subprocess
import webbrowser
import time

proc = subprocess.Popen(["python", "app.py"])
time.sleep(.5)
webbrowser.open("http://localhost:5000")
proc.wait()