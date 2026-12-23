"""Exploratory resampling only. Different runs of successive versions are unpaired."""
import csv,random,statistics,json,sys
version=95 if "--v95" in sys.argv else 94
rng=random.Random(version)
data=list(csv.DictReader(open(f"tests/results/v{version}/trials.csv")))
for name in ("first","second","bytes","reads","writes","sql"):
 a,b=([float(row[name]) for row in data if row["version"]==ver and row["cut"]=="0"] for ver in (f"v{version-1}",f"v{version}"))
 assert len(a)==len(b)==10
 def estimate(values):return statistics.median(rng.choices(values,k=len(values)))
 diffs=sorted(estimate(b)-estimate(a) for _ in range(10000))
 print(json.dumps(dict(metric=name,medianDifference=round(statistics.median(b)-statistics.median(a),6),low=round(diffs[249],6),high=round(diffs[9749],6))))
