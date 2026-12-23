"""Exploratory resampling only. Different runs of v92 and v93 are unpaired."""
import csv,random,statistics,json
rng=random.Random(93)
data=list(csv.DictReader(open("tests/results/v93/trials.csv")))
for name in ("first","second","bytes","reads","writes","sql"):
 a,b=([float(row[name]) for row in data if row["version"]==ver and row["cut"]=="0"] for ver in ("v92","v93"))
 assert len(a)==len(b)==10
 def estimate(values):return statistics.median(rng.choices(values,k=len(values)))
 diffs=sorted(estimate(b)-estimate(a) for _ in range(10000))
 print(json.dumps(dict(metric=name,medianDifference=round(statistics.median(b)-statistics.median(a),6),low=round(diffs[249],6),high=round(diffs[9749],6))))
