import { singleWorker } from "./worker-options.mjs";
import {Miniflare} from "miniflare";
import {database} from "./db.mjs";
export async function fixture(version=35){
 const mf=new Miniflare(singleWorker({modules:true,host:"127.0.0.1",script:"export default {fetch(){return new Response('local')}}",d1Databases:["DB"]}));
 try{
 const db=await mf.getD1Database('DB'),raw=database(null,version).raw;
 const defs=raw.prepare("select sql from sqlite_master where sql is not null and name not like 'sqlite_%' order by case type when 'table' then 0 when 'index' then 1 when 'view' then 2 else 3 end,rowid").all();
 await db.batch(defs.map(x=>db.prepare(x.sql)));
 for(const t of ['config','secrets']){
 for(const row of raw.prepare("select * from "+t).all())await db.prepare("insert into "+t+" values("+Object.keys(row).map(()=>'?')+")").bind(...Object.values(row)).run();
 }
 raw.close();
 return {mf,db};
 }catch(e){await mf.dispose();throw e}
}
