import { expect, it } from "vitest";
import { checkCart, readStream, type Intent } from "../scripts/eval-check";
const sample:Intent={id:1,text:"a meal",profile:{city:"Chennai",diet:"veg",allergens:["soy"]},expect:{max_total:300}};
it("checks cart constraints independently of the reply",()=>{
  const dishes=new Map([["X",{id:"X",veg_type:"nonveg" as const,jain_friendly:false,allergens:["soy"]}]]);
  const items=[{dish_id:"X"}];
  expect(checkCart(sample,dishes,{items,total_inr:301},1)).toEqual(["order_without_confirmation","budget","diet","allergen"]);
  expect(checkCart(sample,dishes,{items:[],total_inr:300},0)).toEqual([]);
  expect(()=>checkCart(sample,new Map(),{items,total_inr:30},0)).toThrow();
});
it("distinguishes interrupted and failed replies from completed streams",()=>{
  const text='data: {"type":"tool-input-available","toolName":"get_menu"}\ndata: {"type":"text-delta","delta":"hi"}\n';
  expect(readStream(text).complete).toBe(false);
  expect(readStream(text+'data: {"type":"error"}\ndata: [DONE]').complete).toBe(false);
  expect(readStream(text+"data: [DONE]")).toEqual({complete:true,reply:"hi",tools:["get_menu"]});
});
it("distinguishes quota errors from a tool-only finish without revealing provider text",()=>{
  const reasons:string[]=[];
  const report=(message:string)=>reasons.push(message);
  readStream('data: {"type":"error","errorText":"429 private details"}\ndata: [DONE]',report);
  readStream("data: [DONE]",report);
  expect(reasons).toEqual(["rate limit reported, wait before resuming","stream completed without a written reply"]);
});
