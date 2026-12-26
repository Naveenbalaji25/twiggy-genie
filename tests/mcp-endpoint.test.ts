import { it, expect } from "vitest";
import { mcpEndpoint } from "../src/lib/agent/mcp-endpoint";

it("preserves local test ports", () => {
  expect(mcpEndpoint("http://127.0.0.1:3101/api/chat",{})).toBe("http://127.0.0.1:3101/mcp");
});
it("uses only the configured public destination on hosted requests", () => {
  for(const incoming of ["https://alternate.invalid/api/chat","http://localhost:3000/api/chat"]){
    expect(mcpEndpoint(incoming,{VERCEL:"1",NEXT_PUBLIC_APP_URL:"https://app.example.org/"})).toBe("https://app.example.org/mcp");
  }
});
it("rejects missing, malformed or insecure deployment origins",()=>{
  for(const value of ["","http://app.example.org","https://app.example.org/path","https://x@y.invalid","https://a.invalid/?q=1"]){
    expect(()=>mcpEndpoint("https://app.example.org",{NEXT_PUBLIC_APP_URL:value})).toThrow("NEXT_PUBLIC_APP_URL");
  }
});
