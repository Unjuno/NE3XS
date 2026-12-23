"""Exploratory resampling only. Different runs of v93 and v94 are unpaired."""
import csv,random,statistics,json
rng=random.Random(94)
data=list(csv.DictReader(open("tests/results/v94/trials.csv")))
for name in ("first","second","bytes","reads","writes","sql"):
 a,b=([float(row[name]) for row in data if row["version"]==ver and row["cut"]=="0"] for ver in ("v93","v94"))
 assert len(a)==len(b)==10
 def estimate(values):return statistics.median(rng.choices(values,k=len(values)))
 diffs=sorted(estimate(b)-estimate(a) for _ in range(10000))
 print(json.dumps(dict(metric=name,medianDifference=round(statistics.median(b)-statistics.median(a),6),low=round(diffs[249],6),high=round(diffs[9749],6))))
