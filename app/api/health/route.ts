import {env} from 'cloudflare:workers'
export const dynamic='force-dynamic'
const reply=(data:unknown,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Poll-Interval-Ms':'2000'}})
export async function GET(req:Request){
 const db=env.DB
 if(!db)return reply({error:'DB missing'},503)
 const url=new URL(req.url)
 if(url.searchParams.has('stream')){
   const enc=new TextEncoder()
   let count=0
   return new Response(new ReadableStream({async pull(c){
     if(count)await new Promise(r=>setTimeout(r,5000))
     c.enqueue(enc.encode('data: '+count+++'\n\n'))
     if(count===14)c.close()
   }}),{headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}})
 }
 let lock='unverified'
 try{await db.prepare('SELECT seq FROM probe_events ORDER BY seq ASC FOR UPDATE').all();lock='accepted'}
 catch(e){lock=String(e).includes('syntax')?'syntax rejected':'error'}
 const data=await db.prepare('SELECT run,count(*) AS spent FROM probe_events GROUP BY run ORDER BY max(seq) DESC LIMIT 3').all()
 return reply({lock,runs:data.results})
}
export async function POST(req:Request){
 if(req.headers.get('Origin')!==new URL(req.url).origin||req.headers.get('X-NE3XS-Client')!=='1')return reply({},403)
 const run=req.headers.get('X-Run')||'',i=req.headers.get('X-Index')||''
 if(!/^[a-f0-9-]{36}$/.test(run)||!/^([0-9]|1[0-9])$/.test(i)||!env.DB)return reply({},400)
 // Fixed synthetic capacity, no accounts, money or balances.
 const result=await env.DB.prepare('INSERT INTO probe_events(run,request) SELECT ?,? WHERE (SELECT count(*) FROM probe_events WHERE run=?)<10 AND (SELECT count(*) FROM probe_events)<500 ON CONFLICT DO NOTHING').bind(run,Number(i),run).run()
 return reply({accepted:result.meta.changes===1})
}
