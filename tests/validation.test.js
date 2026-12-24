import test from "node:test";
import assert from "node:assert/strict";
import {validate} from "../extension/api.js";
const groups=[{id:"q1",question:"?",fields:[
  {type:"radio",id:"a",set:1},{type:"radio",id:"b",set:1},
  {type:"select",id:"c",options:[{index:1}]},{type:"number",id:"d"}
]}];
test("reject invalid targets, types, duplicate choices and foreign controls",()=>{
  for (const actions of [
    [{field:"#submit",value:true}], [{field:"a",value:"true"}],
    [{field:"a",value:true},{field:"b",value:true}], [{field:"c",value:0}],
    [{field:"d",value:"NaN"}], [{field:"d",value:"1e999"}], [null]
  ]) {
    assert.deepEqual(validate(groups,[{id:"q1",answer:"A",actions}])[0].actions,[]);
  }
  assert.throws(()=>validate(groups,[{id:"q5",answer:"A"}]));
  assert.deepEqual(validate(groups,[{id:"screen",answer:"A",actions:[{field:"a",value:true}]}])[0].actions,[]);
});
