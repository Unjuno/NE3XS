"""Scenario model, not an estimate of user behaviour or Cloudflare billing."""
import csv, random, statistics, math
from pathlib import Path

def simulate(n,role,attempts,target,seed):
 rng=random.Random(seed)
 # Role shares are rounded to whole people, with a minimum of one per side.
 ask_only,answer_only=role
 a=max(1,min(n-1,round(n*ask_only/100)))
 b=max(1,min(n-a,round(n*answer_only/100)))
 askers=list(range(n-b))
 responders=list(range(a,n))
 cash=[0]*n
 next_free=[0]*n
 balances=[]
 issued=spent=free=questions=blocked=answered=stalled=longest=run=possible=0
 for day in range(1,91):
  # Equal number of scheduled attempts per potential asker. Every round
  # lasts a fixed fraction of a day. One person can reply at most 3 times/day.
  quota=[3]*n
  for turn in range(attempts):
   tick=(day-1)*attempts+turn
   possible+=sum(cash[u]>=3 or tick>=next_free[u] for u in askers)
   rng.shuffle(askers)
   available=list(responders)
   posted=0
   for u in askers:
    if cash[u]>=3:cash[u]-=3;spent+=3
    elif next_free[u]<=tick:free+=1;next_free[u]=tick+attempts
    else:blocked+=1;continue
    questions+=1;posted+=1
    # Offer up to target distinct replies per question. All sent replies are read.
    withheld=[];replies=0
    while available and replies<target:
     pos=rng.randrange(len(available));v=available[pos]
     available[pos]=available[-1];available.pop()
     if quota[v]==0:continue
     if u!=v:
      replies+=1;issued+=1;cash[v]+=1;quota[v]-=1
     if quota[v]:withheld.append(v)
    available.extend(withheld)
    answered+=int(replies>0)
   if posted:run=0
   else:stalled+=1;run+=1;longest=max(longest,run)
  assert min(cash)>=0 and sum(cash)==issued-spent
  assert questions+blocked==day*attempts*len(askers)
  if day in (30,90):
   balances=sorted(cash)
   yield dict(n=n,askOnly=a,answerOnly=b,mixed=n-a-b,attempts=attempts,target=target,days=day,
     questions=questions,answered=answered,free=free,issued=issued,spent=spent,net=sum(cash),
     blockedPct=100*blocked/(questions+blocked),freePct=100*free/questions,
     eligiblePct=100*possible/(day*attempts*len(askers)),unansweredPct=100*(1-answered/questions),
     noPostHours=24*stalled/attempts,longestNoPostHours=24*longest/attempts,
     zeroPct=100*balances.count(0)/n,medianBalance=statistics.median(balances),
     top10Pct=100*sum(balances[-math.ceil(n/10):])/max(sum(cash),1))
if __name__=='__main__':
 path=Path('tests/results/v92/economy.csv')
 path.parent.mkdir(parents=True,exist_ok=True)
 with path.open('w') as f:
  writer=None
  for n in [4,10,100,1000]:
   for role in [(10,90),(10,10),(50,50),(90,10)]:
    for attempts in [1,2]:
     for target in range(6):
      trials=[list(simulate(n,role,attempts,target,seed)) for seed in range(5)]
      for group in zip(*trials):
       out={k:round(statistics.median(x[k] for x in group),3) for k in group[0]}
       if writer is None:
        writer=csv.DictWriter(f,fieldnames=out,lineterminator='\n');writer.writeheader()
       writer.writerow(out)
