import {database} from "./db.mjs";
import {signupGrant,shortageAward} from "../nexus/issuance.mjs";
import assert from "node:assert/strict";
const day=86400,M=1e6;
function run(workers,newcomers,days=30,attack=false){
 const db=database().raw,q=s=>db.prepare(s);
 let t=1800000000-1800000000%day+3600;
 db.function("unixepoch",()=>t);
 const user=q("insert into users(id,created,age,mode,seen,net) values(?,?,1,?,?,?)");
 const grant=q(signupGrant),mint=q(shortageAward);
 const money=q("insert into movements values(?,?,?,?,?,?,?, ?,null)");
 const people=attack?8:40;
 for(let i=0;i<people;i++){
  user.run("u"+i,t-day*10,i<workers?"answer":"ask",0,null);
  money.run("start"+i,"mint","u"+i,100*M,"grant",null,null,t-day*10);
 }
 const prompt=q("insert into prompts values(?,?,?,'[]','ja','','adaptive',10,0,?,?,0)");
 const assign=q("insert into assignments values(?,?,'A001',?,0)");
 const reply=q("insert into responses values(?,?,?,'Synthetic valid answer',?,null,0)");
 for(let d=0;d<days;d++,t+=day){
  db.exec("begin immediate");
  for(let j=0;j<newcomers;j++){
   const id="new"+d+"-"+j,net=attack?"same":id;
   user.run(id,t, "ask",0,net);
   grant.run("g"+id,id,t,net,t-day);
  }
  // Fixed external spending, never credited to the simulated responders.
  for(let j=0;j<(attack?2:10);j++)money.run("fee"+d+"-"+j,"u"+j,"sink",2*M,"utility",null,null,t-100);
  db.exec("update users set seen=unixepoch() where mode='answer'");
  for(let i=0;i<people;i++)prompt.run(d+"-"+i,"u"+i,"Question",t-90,t+600);
  for(let i=0;i<people;i++){
   const p=d+"-"+i,who="u"+((i+1)%workers===i?(i+2)%workers:(i+1)%workers);
   assert.notEqual(who,"u"+i);
   assign.run(p,who,t-15);
   reply.run("r"+p,p,who,t);
   mint.run("r"+p,"award"+p);
  }
  // Additional deliveries after first answers. 1 EMP paid = 0.8 transferred + 0.2 burned.
  for(let j=0;j<(attack?0:workers===5?0:workers===20?10:30);j++){
   const p=d+"-"+j;
   money.run("burn"+p,"u"+j,"sink",200000,"utility",p,"extra"+p,t);
   money.run("share"+p,"u"+j,"u"+((j+2)%people),800000,"extra_share",p,"extra"+p,t);
  }
  db.exec("commit");
 }
 const sum=q("select coalesce(sum(amount),0)/1000000.0 n from movements where kind=? and id not like 'start%'");
 const [grants,shortage,burn,shared]=["grant","shortage","utility","extra_share"].map(k=>sum.get(k).n);
 const total=q("select sum(available_micro_emp)/1000000.0 n from wallets").get().n;
 assert.equal(total,people*100+grants+shortage-burn);
 assert.equal(q("select count(*) n from wallets where available_micro_emp<0").get().n,0);
 db.close();
 return {workers,newcomers,grants,shortage,burn,shared,total};
}
for(const w of [5,20,40])for(const n of [0,1,3])console.log(JSON.stringify(run(w,n)));
for(const n of [0,4]) console.log(JSON.stringify(run(2,n,1,true)));
