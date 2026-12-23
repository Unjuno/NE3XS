"""Count nominal deadlines when all 1000 users have an empty screen.
Clock-only model, never count these as D1 measurements.
"""
import json,subprocess,csv,sys,collections
out=csv.writer(sys.stdout,lineterminator="\n")
out.writerow(["version","transport","duration_s","ask_due","answer_due","total","max_per_second"])
for v in ("base","new"):
 for transport in ("notice","fallback"):
  marks=json.loads(subprocess.check_output(["node","tests/cadence93.mjs",v,"1000","180",transport]))
  for duration in (60,180):
   n=[sum(t<=duration*1000 for t in row) for row in marks]
   counts=collections.Counter(t//1000 for row in marks for t in row if t<=duration*1000)
   out.writerow([v,transport,duration,sum(n[::2]),sum(n[1::2]),sum(n),max(counts.values())])
