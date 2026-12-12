import subprocess
import sys
import time

child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
print(f"READY:{child.pid}", flush=True)
time.sleep(60)
