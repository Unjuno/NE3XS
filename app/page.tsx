'use client'
import {useState} from 'react'
export default function Page(){
 const [state,show]=useState('未測定')
 const [busy,set]=useState(false)
 async function run(write:boolean){
 set(true)
 try{
 const id=crypto.randomUUID()
 if(write)await Promise.all(Array.from({length:20},async(_,i)=>{
 const res=await fetch('/api/health',{method:'POST',headers:{'X-NE3XS-Client':'1','X-Run':id,'X-Index':String(i)}})
 if(!res.ok)throw Error(String(res.status))
 }))
 const r=await fetch('/api/health')
 show(JSON.stringify(await r.json(),null,2))
 }catch(e){show(String(e))}finally{set(false)}
 }
 return <main style={{maxWidth:640,margin:'12vh auto',padding:24}}>
 <small style={{letterSpacing:3,color:'#7ee8bb'}}>NE3XS　/　PHASE 00</small>
 <h1>共有データベースの検証</h1>
 <p>上限10件のテスト枠に20件を同時送信します。実際のEMPは使いません。</p>
 {['現在の記録を読む','20件を同時送信'].map((s,i)=><button key={s} disabled={busy} onClick={()=>run(!!i)} style={{borderRadius:10,padding:14,margin:6,border:0,background:i?'#7ee8bb':'#e0e7e5'}}>{s}</button>)}
 <pre aria-live="polite" style={{background:'#1e292d',padding:20,borderRadius:16,whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{busy?'測定中…':state}</pre>
 </main>
}
