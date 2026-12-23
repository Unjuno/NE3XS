import {tokens,extraUnit} from "../nexus/api.mjs";
import assert from "node:assert/strict";
// Same answer padded with redundant characters. Compare 100 paid, distinct voices.
for(const length of [50,100,200,400,800]){
 const base="先に結論を伝えましょう。";
 const body=base+"あ".repeat(length*1.5-base.length);
 assert.equal(tokens(body),length);
 const factor=new Map([[50,.5],[100,1],[200,1.5],[400,2],[800,2.5]]).get(length);
 console.log({length,linear:100*.8*length/100,tiered:100*.8*factor,flat:100*extraUnit.share/1e6});
}
