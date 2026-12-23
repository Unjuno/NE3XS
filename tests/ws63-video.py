from PIL import Image,ImageDraw,ImageFont
from functools import lru_cache
import glob,bisect,json,subprocess,sys,os
@lru_cache(None)
def font(n,bold=False):
 return ImageFont.truetype('/usr/share/fonts/opentype/noto/NotoSansCJK-'+('Bold' if bold else 'Regular')+'.ttc',n)
def render(w,scenes):
 a=390 if w==390 else 832
 b=840*a//w
 W,H=2*a+60,b+322
 dest=f'/mnt/data/NE3XS-v63-Recovery-{w}.mp4'
 p=subprocess.Popen(f'ffmpeg -y -loglevel error -f rawvideo -pix_fmt rgb24 -s {W}x{H} -r 8 -i - -c:v libx264 -threads 3 -preset veryfast -crf 19 -pix_fmt yuv420p -movflags faststart {dest}'.split(),stdin=subprocess.PIPE)
 @lru_cache(4)
 def frame(name):return Image.open(name).convert('RGB').resize((a,b))
 for idx,(case,desc) in enumerate(scenes):
  runs=[]
  for ver in (63,65):
   name=f'v{66 if ver==65 and case=="path" else ver}{case}{w}'
   d=json.load(open(name+'/data.json'))
   trace=d['traces'][0];online=next(t for t,n in trace if n=='online')
   def at(key):return next(t-online for t,n in trace if t>=online and n==key)
   clips=sorted(glob.glob(name+'/clip0-*.jpg'))
   ts=[int(f[-17:-4])-online for f in clips]
   ev=[(t-online,k,n,rest) for t,i,k,n,*rest in d['events'] if i==0 and 0<=t-online<24000]
   runs.append((clips,ts,ev,at('open'),at('message'),[at('reply'+str(j)) for j in [1,2,3]]))
  for t in list(range(-1500,9000,125))+list(range(9000,24000,500))+[24000]*24:
   im=Image.new('RGB',(W,H),'#101125');d=ImageDraw.Draw(im)
   def txt(x,y,s,n=17,c='#e9ebff',strong=False):
    d.text((x,y),s,font=font(n,strong),fill=c)
   txt(20,10,'NE3XS   /   WebSocket     '+str(w)+' px',22,'#fffaff',True)
   txt(20,47,f'0{idx+1}   {desc}',18,'#bdbde7')
   txt(W-220,13,'切断中' if t<0 else f'復帰後  {t/1000:05.2f} 秒',20,'#83ebd4')
   txt(W-220,47,'24秒間の集計' if t==24000 else '等速' if t<9000 else '4倍速',16,'#bdbde7')
   for j,(clips,ts,ev,op,msg,shown) in enumerate(runs):
    x=20+j*(a+20);c=['#c5b0ff','#73e4c8'][j]
    txt(x,88,['v63','改善版'][j],21,c,True)
    txt(x+90,92,'切断中' if t<0 else '接続待ち' if t<op else '接続済み' if t<msg else '初回応答済み',17,c)
    txt(x+a-106,92,'表示  '+str(sum(v<=t for v in shown))+' / 3 件',16)
    im.paste(frame(clips[max(0,bisect.bisect_right(ts,t)-1)]),(x,130))
    def val(v):return f'{v/1000:.3f}秒' if t>=v else '—'
    txt(x,140+b,'接続  '+val(op)+'      WS 初回応答  '+val(msg),17,c)
    cur=[v for v in ev if v[0]<=t]
    db=[row for _,k,n,rest in cur if k=='db' for row in rest[0]]
    traffic=sum(n for _,k,n,_ in cur if k in ['upgrade','http','wsIn','wsOut'])
    txt(x,178+b,f'通信量   {traffic:,} B      SQL   {len(db)} 文')
    txt(x,214+b,f'読取   {sum(r[0] for r in db):,} 行      書込   {sum(r[1] for r in db):,} 行')
   d.rectangle((20,b+258,W-20,b+261),fill='#35364e')
   d.rectangle((20,b+258,20+(W-40)*max(0,t)/24000,b+261),fill='#9284fa')
   txt(20,b+277,'隔離環境   /   4アカウント・質問者側の累計   /   Miniflare D1   /   TLS・TCPを除く   /   別試行を復帰時点で同期',14,'#bcbede')
   p.stdin.write(im.tobytes())
 p.stdin.close();assert p.wait()==0
for w in [390,1280]:render(w,[('local','追加遅延なし'),('path','接続要求の到達に 9.6 秒の遅延を追加')])
