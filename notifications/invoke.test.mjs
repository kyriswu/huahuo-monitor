import {test} from 'node:test';
import assert from 'node:assert/strict';
import {invokeArgs,verifyReceipt} from './invoke.mjs';
test('pins the non-root user, explicit Bash launcher and one encoded parameter',()=>{
 const args=invokeArgs('fixture','c-bjfixture','7','2');
 const value=key=>args[args.indexOf(key)+1];
 assert.equal(value('--Launcher'),'/bin/bash');assert.equal(value('--Username'),'huahuo-notify');
 assert.equal(value('--InstanceId.1'),'i-2zeaydxol26pp3dxg1ak');
 assert.deepEqual(JSON.parse(value('--Parameters')),{payload:'fixture'});
 assert.throws(()=>invokeArgs('bad\n$(touch /tmp/bad)','c-bjfixture','7','2'));
});
test('only accepts an exact completed invocation and matching Auth receipt',()=>{
 const payload={repositoryId:1415659399,runId:17,attempt:2};
 const row={InstanceId:'i-2zeaydxol26pp3dxg1ak',CommandId:'c-bjfixture',InvokeId:'t-fixture',InvocationStatus:'Success',ExitCode:0,Dropped:0,Output:JSON.stringify({status:'accepted',key:'actions:1415659399:17:2',deliveryId:'wh_fixture'})};
 assert.equal(verifyReceipt(row,'c-bjfixture','t-fixture',payload),'wh_fixture');
 for(const patch of [{InvokeId:'t-other'},{ExitCode:1},{Dropped:1},{Output:'private endpoint'},{Output:JSON.stringify({status:'accepted',key:'other',deliveryId:'wh_x'})}]){
  assert.throws(()=>verifyReceipt({...row,...patch},'c-bjfixture','t-fixture',payload));
 }
});
test('progress updates have distinct cloud tokens and require a Feishu message ID',()=>{
 const payload={repositoryId:1415659399,runId:17,attempt:2,progress:{sequence:29,percent:33,final:false}};
 const args=invokeArgs('fixture','c-bjfixture','7','2',29);
 assert.equal(args[args.indexOf('--ClientToken')+1],'notify-7-2-29');
 const row={InstanceId:'i-2zeaydxol26pp3dxg1ak',CommandId:'c-bjfixture',InvokeId:'t-fixture',
  InvocationStatus:'Success',ExitCode:0,Output:JSON.stringify({status:'accepted',key:'actions:1415659399:17:2',deliveryId:'om_card'})};
 assert.equal(verifyReceipt(row,'c-bjfixture','t-fixture',payload),'om_card');
 assert.throws(()=>verifyReceipt(row,'c-bjfixture','t-fixture',{...payload,progress:undefined}),/RECEIPT/);
});
