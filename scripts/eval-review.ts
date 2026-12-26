import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { loadLocalEnvFiles } from "./load-env";
import { resolveDatasetDir } from "../src/lib/dataset";
import { suite } from "./eval-check";
import { z } from "zod";

loadLocalEnvFiles();
const fixture=process.argv[2]==="--fixture";
const prefix=fixture?"mock":"live";
function build(){
  const raw=fs.readFileSync(path.join(resolveDatasetDir(),"intents.json"),"utf8");
  const intents=suite.parse(JSON.parse(raw));
  const results=z.object({
    fixture:z.literal(fixture), pending:z.null(), fingerprint:z.literal(createHash("sha256").update(raw).digest("hex")),
    rows:z.array(z.object({
      id:z.number(), model:z.literal(fixture?"mock":"gemini-3.5-flash-lite"), ms:z.number().nonnegative(),
      tools:z.array(z.string()),flags:z.array(z.string()),cart:z.array(z.string()),total:z.number(),
      complete:z.boolean(),reply:z.string()
    })).min(1).max(40)
  }).parse(JSON.parse(fs.readFileSync("tmp/"+prefix+"-results.json","utf8")));
  if(new Set(results.rows.map(r=>r.id)).size!==results.rows.length)throw Error();
  const cases=results.rows.map(r=>{
    const intent=intents.find(i=>i.id===r.id);
    if(!intent)throw Error();
    return {...r,...intent};
  });
  const template=fs.readFileSync("scripts/review-template.html","utf8");
  const payload=JSON.stringify({fixture,cases}).replaceAll("<","\\u003c");
  fs.writeFileSync("tmp/"+prefix+"-review.html",template.replace("/*DATA*/",()=>payload));
  console.log("Open tmp/"+prefix+"-review.html locally. Keep the review private.");
}
try{build();}catch{console.error("No matching completed checkpoint. Check the run and cleanup status.");process.exitCode=1;}
