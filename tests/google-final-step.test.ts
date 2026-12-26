import { it, expect } from "vitest";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { jsonSchema, tool } from "ai";
import { runGenieStream, sanitizeAgentError } from "@/lib/agent/runner";
import type { ProfileRow } from "@/types/database";

it("sends Gemini NONE with declarations and tool history when the final reply is due", async () => {
  const sent: Array<{mode:string; history:boolean; declared:boolean}>=[];
  const google=createGoogleGenerativeAI({apiKey:"fixture",fetch: async (_url,init) => {
    const raw=String(init?.body);
    const body=JSON.parse(raw);
    sent.push({mode:body.toolConfig?.functionCallingConfig?.mode ?? "absent",
      history:raw.includes('"functionResponse"'),declared:Boolean(body.tools?.[0]?.functionDeclarations?.length)});
    const part=sent.length<6 ? {functionCall:{name:"lookup",args:{}},thoughtSignature:"c2ln"} : {text:"Check your cart."};
    const result={candidates:[{index:0,content:{role:"model",parts:[part]},finishReason:"STOP"}],
      usageMetadata:{promptTokenCount:10,candidatesTokenCount:4,totalTokenCount:14}};
    return new Response("data: "+JSON.stringify(result)+"\n\n",{headers:{"Content-Type":"text/event-stream"}});
  }});
  const profile={city:"Pune",diet:"veg",allergens:[],default_budget_paise:null} as unknown as ProfileRow;
  const stream=runGenieStream({model:google("gemini-3.5-flash-lite"),profile,
    messages:[{role:"user",content:"Find dinner"}],
    tools:{lookup:tool({inputSchema:jsonSchema<Record<string,never>>({type:"object",properties:{}}),execute:async()=>({count:2})})}});
  let text="";
  for await(const chunk of stream.textStream) text+=chunk;
  expect(sent).toHaveLength(6);
  expect(sent[5]).toEqual({mode:"NONE",history:true,declared:true});
  expect(text).toBe("Check your cart.");
});

it("preserves wrapped HTTP status without logging provider content",()=>{
  const result=sanitizeAgentError({cause:{statusCode:400,message:"private response"}});
  expect(result.code).toBe("PROVIDER_HTTP_400");
  expect(result.message).not.toContain("private");
  expect(sanitizeAgentError({lastError:{statusCode:429}}).code).toBe("GEMINI_RATE_LIMITED");
});
