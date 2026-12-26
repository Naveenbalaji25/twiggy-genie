import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { loadLocalEnvFiles } from "./load-env";
import { resolveDatasetDir, loadDishesJson } from "../src/lib/dataset";
import { hashOpaqueToken } from "../src/lib/auth/tokens";
import { cleanupRunUsers } from "./eval-cleanup";
import { checkCart, readStream, suite } from "./eval-check";

loadLocalEnvFiles();
const mode=process.argv[2]??"--check";
const fixture=mode==="--fixture";
const root=fixture?"http://127.0.0.1:3101":"http://localhost:3000";
const followup=process.argv[3]==="--followup";
const subset=new Set([1,2,5,6,10,14,16,34,37]);
const filename=followup?(fixture?"tmp/mock-followup.json":"tmp/live-followup.json"):fixture?"tmp/mock-results.json":"tmp/live-results.json";
type Row={id:number;model:string;ms:number;tools:string[];flags:string[];reply:string;cart:string[];total:number;complete:boolean};
let stage="reading the local dataset";
async function main(){
  const dir=resolveDatasetDir();
  const source=fs.readFileSync(path.join(dir,"intents.json"),"utf8");
  const intents=suite.parse(JSON.parse(source)).filter(x=>!followup||subset.has(x.id));
  const dishes=new Map(loadDishesJson(dir).map(d=>[d.id,d]));
  const fingerprint=createHash("sha256").update(source).digest("hex");
  console.log("Validated",intents.length,"intents and",dishes.size,"dishes.");
  if(mode==="--check")return;
  if(followup && !fixture){
    stage="checking the original run";
    const original=JSON.parse(fs.readFileSync("tmp/live-results.json","utf8"));
    if(original.fixture!==false||original.pending!==null||original.fingerprint!==fingerprint||original.rows.length!==40)throw Error();
  }
  if(!fixture && mode!=="--free-tier-and-scoped-cleanup")throw Error();
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key=process.env.SUPABASE_SECRET_KEY;
  stage="checking configuration";
  if(!url||!key)throw Error();
  if(fixture && url!=="http://127.0.0.1:8111")throw Error();
  const model="gemini-3.5-flash-lite";
  if(!fixture && (!process.env.GEMINI_API_KEY || (process.env.GEMINI_MODEL||model)!==model))throw Error();
  if(!fixture) {
    stage="verifying the running Twiggy Genie server";
    const health=await fetch(root+"/api/health",{redirect:"error",signal:AbortSignal.timeout(30000)});
    const app=await health.json();
    if(!health.ok || app.service!=="twiggy-genie" || !app.readiness?.geminiConfigured) throw Error();
  }
  stage="checking the saved checkpoint and any pending cleanup";
  const admin=createClient(url,key,{auth:{autoRefreshToken:false,persistSession:false}});
  fs.mkdirSync("tmp",{recursive:true});
  const rows:Row[]=[];
  if(fs.existsSync(filename)){
    const saved=JSON.parse(fs.readFileSync(filename,"utf8"));
    if(saved.fingerprint!==fingerprint||saved.fixture!==fixture||saved.pending)throw Error();
    rows.push(...saved.rows);
    console.log("Resuming with",rows.length,"saved cases, including",rows.filter(row=>!row.complete).length,"incomplete. No saved cases will be repeated.");
  }
  function exportFollowup(){
    if(!followup || fixture) return;
    const copy=rows.map(({id,complete,ms,tools,flags,total,cart,reply})=>({id,complete,ms,tools,flags,total,cart,
      reply:reply.replace(/^.*(?:address|deliver to|phone|password|token|api.key|@|https?:).*$/gim,"[removed]").replace(/[a-zA-Z0-9_.-]{24,}|(?:\+?\d[ -]?){6,}/g,"[removed]")}));
    fs.writeFileSync("tmp/Twiggy-followup.json",JSON.stringify(copy,null,2),{mode:0o600});
  }
  const save=(pending:string|null)=>{
    const temp=filename+".partial";
    fs.writeFileSync(temp,JSON.stringify({fixture,fingerprint,pending,rows},null,2),{mode:0o600});
    fs.renameSync(temp,filename);
  };
  for(const intent of intents){
    if(rows.some(r=>r.id===intent.id))continue;
    stage="creating the isolated account for case "+intent.id;
    const post=(endpoint:string,body:unknown,token?:string)=>fetch(root+endpoint,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(90000),
      headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},
      body:JSON.stringify(body)
    });
    const issued=await post("/api/eval/token",intent.profile);
    if(issued.status!==201)throw Error();
    const {token}=await issued.json();
    stage="verifying the fresh account. Check the matching project if this fails";
    const {data}=await admin.from("api_tokens").select("user_id").eq("token_hash",hashOpaqueToken(token)).single();
    const uid=data?.user_id;
    if(!uid)throw Error();
    save(uid);
    try{
      stage="chat for case "+intent.id;
      const start=performance.now();
      const res=await post("/api/chat",{messages:[{id:"turn-1",role:"user",parts:[{type:"text",text:intent.text}]}]},token);
      if(!res.ok){stage+=" HTTP "+res.status;throw Error();}
      let reason = "incomplete stream";
      const stream=readStream(await res.text(), diagnostic => {reason=diagnostic;});
      const ms=Math.round(performance.now()-start);
      if(res.headers.get("x-genie-model")!==model)throw Error();
      const cartRes=await fetch(root+"/api/v1/cart",{headers:{Authorization:"Bearer "+token},redirect:"error",signal:AbortSignal.timeout(25000)});
      if(!cartRes.ok)throw Error();
      const cart=await cartRes.json();
      const orders=await admin.from("orders").select("id").eq("user_id",uid).throwOnError();
      const flags=checkCart(intent,dishes,cart,orders.data.length);
      const reply=stream.reply.replace(/(?:tg_(?:mcp|eval|cfm)_|sb_(?:secret|publishable)_|AIza|AQ\.|eyJ|Bearer )\S+/gi,"[redacted]").slice(0,6000);
      const row={id:intent.id,model:fixture?"mock":model,ms,tools:stream.tools,flags,reply,
        cart:cart.items.map((i:{dish_id:string;quantity:number})=>i.dish_id+" x "+i.quantity),total:cart.total_inr,complete:stream.complete};
      rows.push(row);
      save(uid);
      console.log("Case",intent.id,rows.length+"/"+intents.length,ms+"ms",row.tools.join(","),row.complete?"received":"incomplete",flags.join(","));
      if(!row.complete){
        stage="case "+intent.id+" ("+reason+"). The incomplete case was recorded. Check the server before resuming";
        throw Error();
      }
    }finally{
      const priorStage=stage;
      stage="scoped account cleanup. Check the pending ID locally";
      await cleanupRunUsers(admin,[uid]);
      stage=priorStage;
      save(null);
      exportFollowup();
    }
    if(!fixture && rows.length<intents.length)await wait(15000);
  }
  exportFollowup();
  console.log(rows.length,"recorded.",fixture?"Mock transport only. No live score.":followup?"Separate follow-up saved. Review the replies.":"Run npm run eval:review to grade the replies.");
}
main().catch(()=>{console.error("Stopped during",stage,". Check tmp for resume state. No automatic retries.");process.exitCode=1;});
