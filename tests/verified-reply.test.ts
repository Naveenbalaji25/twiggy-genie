import { describe,it,expect } from "vitest";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { tool,jsonSchema } from "ai";
import { selectionGuard, verifiedReply, deliveryLimit } from "@/lib/agent/verified-reply";
import { runGenieStream } from "@/lib/agent/runner";
import type { ProfileRow } from "@/types/database";

const dish={id:"D1111",restaurant_id:"R001",name:"Rice",veg_type:"veg",jain_friendly:true,
  spice_level:1,allergens:[],price_paise:40300,price_inr:403,prep_minutes:5,rating:4};
const rest={id:"R001",name:"Cafe 1",city:"Delhi",cuisine:"Healthy",rating:4,open_hours:"all",
  is_open:true,price_band:1,summary:"",description_redacted:true,has_untrusted_content_warning:false,
  untrusted_signal_categories:[],distance_km:1,estimated_eta_minutes:15,accepts_orders:true,
  within_operating_hours_ist:true,is_overnight:false,availability_reason:"open",matching_safe_dish_count:2,
  min_safe_dish_price_inr:403,matching_dishes:[dish,{...dish,id:"D1112",prep_minutes:49}]};
const search={safe_alternatives_note:null,isError:false,city:"Delhi",effective_diet:"jain",diet_relaxation_blocked:false,
  tracked_allergens:["gluten"],untracked_allergens:[],effective_budget_inr:null,
  requires_default_budget_confirmation:false,empty_reason:null,availability_policy:"",warnings:[],
  safety_disclaimer:"",page:1,page_size:10,total:1,restaurants:[rest]};
const preview={isError:false,confirmation_id:"private",expires_at:"later",cart_id:"cart",cart_version:1,
  restaurant:rest,items:[{...dish,dish_id:dish.id,quantity:1,unit_price_paise:40300,unit_price_inr:403,
    line_total_paise:40300,line_total_inr:403}],subtotal_paise:40300,subtotal_inr:403,delivery_fee_paise:0,
  delivery_fee_inr:0,packaging_fee_inr:0,packaging_fee_paise:0,gst_inr:0,gst_paise:0,grand_total_inr:403,
  grand_total_paise:40300,delivery_address:"Test city",eta_minutes:39,distance_km:2,
  requires_second_confirmation:false,second_confirmation_reason:null,effective_budget_inr:null,
  confirmation_instructions:"private",warnings:[],safety_disclaimer:""};
const event=(output:unknown,toolName="search_restaurants")=>[{toolResults:[{toolName,output}]}];

describe("Verified replies",()=>{
  it("uses the dish ETA rather than the restaurant minimum",()=>{
    const guard=selectionGuard("food that arrives in 30 minutes");
    expect(guard.allows({dish_id:dish.id})).toBe(false);
    guard.remember("search_restaurants",search);
    expect(guard.allows({dish_id:dish.id})).toBe(true);
    expect(guard.allows({dish_id:"D1112"})).toBe(false);
    expect(guard.allows({action:"replace",dish_id:dish.id,new_dish_id:"D1112"})).toBe(false);
    expect(deliveryLimit("under 30 mins")).toBe(29);
    expect(deliveryLimit("under ₹300")).toBeUndefined();
  });
  it("blocks an unrequested restaurant substitution",()=>{
    const guard=selectionGuard("order from Spice House 7, anything");
    guard.remember("search_restaurants",search);
    expect(guard.allows({dish_id:dish.id})).toBe(false);
    expect(guard.allows({action:"remove",dish_id:dish.id})).toBe(true);
  });
  it("keeps exact variants, omits ratings and enforces the budget",()=>{
    const reply=verifiedReply("Jain food, gluten free",event(search));
    expect(reply).toContain("Rice (D1111) · ₹403");
    expect(reply).not.toContain("rating");
    expect(verifiedReply("vegetarian dinner without dairy under 350",event(search))).toBeUndefined();
    expect(verifiedReply("vegetarian dinner without dairy under 450",event(search))).toContain("₹403");
  });
  it("avoids guessing alternatives and minimum prices on empty results",()=>{
    for (const cuisine of ["Chinese","Desserts"]){
      const reply=verifiedReply(cuisine+" under 150",[{toolResults:[{toolName:"search_restaurants",input:{cuisine},output:{...search,total:0,restaurants:[]}}]}]);
      expect(reply).toContain("couldn't find");
      expect(reply).not.toMatch(/₹|North Indian/);
    }
  });
  it("does not ask for confirmation on a late preview or expose confirmation IDs",()=>{
    const reply=verifiedReply("deliver within 30 mins",event(preview,"preview_order"));
    expect(reply).toContain("faster");
    expect(reply).not.toMatch(/private|confirm/);
    expect(verifiedReply("preview",event({...preview,requires_second_confirmation:true},"preview_order"))).toContain("Two separate");
    expect(verifiedReply("preview",event({...preview,isError:true},"preview_order"))).toBeUndefined();
  });
  it("streams a complete preview without a second Gemini call",async()=>{
    let calls=0;
    const google=createGoogleGenerativeAI({apiKey:"fixture",fetch:async()=>{
      calls++;
      const part={functionCall:{name:"preview_order",args:{}},thoughtSignature:"c2ln"};
      const result={candidates:[{index:0,content:{role:"model",parts:[part]},finishReason:"STOP"}],
        usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,totalTokenCount:14}};
      return new Response("data: "+JSON.stringify(result)+"\n\n",{headers:{"Content-Type":"text/event-stream"}});
    }});
    const profile={city:"Delhi",diet:"jain",allergens:[],default_budget_paise:null} as unknown as ProfileRow;
    const result=runGenieStream({model:google("fixture"),profile,latestUserText:"preview",
      messages:[{role:"user",content:"preview"}],
      tools:{preview_order:tool({inputSchema:jsonSchema<Record<string,never>>({type:"object",properties:{}}),execute:async()=>preview})}});
    let text="";
    for await(const part of result.textStream) text+=part;
    expect(calls).toBe(1);
    expect(text).toContain("Total ₹403");
    expect(text).toContain("Delivery address: Test city");
  });
});
