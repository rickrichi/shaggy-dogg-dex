import test from 'node:test';
import assert from 'node:assert/strict';
import {createEngineTelemetry} from './arb-engine-telemetry.mjs';

const config = {minProfitUsd:.01,maxLossUsd:2,pollMs:400,maxTradeUsd:100000,maxBidUsd:1,bidShare:.6};
const options = {mode:'live',router:'0x67def53adffdbbce8d6f5c9761f91fb2258a5292',config};
const env = {ARB_DASHBOARD_URL:'https://example.test/api/arb-scanner/ingest',ARB_DASHBOARD_TOKEN:'observer_test_123456789012345678901234567890'};
const hash='0x'+'b'.repeat(64);
function candidate(three=false) {
  const start={name:'WETH',decimals:18,usd:1600/1e18};
  const usdc={name:'USDC'},other={name:'cbBTC'};
  const leg=(to,label)=>({to,pool:{label,venue:{name:label},t0:start,t1:to}});
  const legs=three?[leg(usdc,'UniswapV3-500'),leg(other,'PancakeV3-100'),leg(start,'Slipstream-100')]:[leg(usdc,'UniswapV3-500'),leg(start,'PancakeV3-100')];
  return {loop:{start,legs},x:1e16,gross:.20,kept:.15,base:.02,bid:.05,net:.08};
}
const stats={updates:42};
test('engine observer is optional and performs no network work by default',async()=>{
  let calls=0;const t=createEngineTelemetry(options,{env:{},fetchImpl:()=>calls++});
  assert.equal(t.enabled,false);t.scan(candidate(),123,stats,.6);t.sent(hash,candidate());
  assert.equal(await t.flush(),false);assert.equal(calls,0);
});
test('retains a three-leg WETH loan and bid without converting the actual loan into USDC',async()=>{
  let snapshot;const t=createEngineTelemetry(options,{env,autoStart:false,fetchImpl:async(u,init)=>{snapshot=JSON.parse(init.body);return {ok:true};}});
  const c=candidate(true);const pools=c.loop.legs.map(l=>l.pool);
  const before=JSON.stringify(c);
  t.world([c.loop.start],pools,[c.loop],stats,.65);t.scan(c,123,stats,.65);t.opportunity();t.sent(hash,c);
  await t.flush();assert.equal(snapshot.source,'arb-engine.mjs');
  assert.deepEqual(snapshot.bestRoute.path,['WETH','USDC','cbBTC','WETH']);
  assert.deepEqual(snapshot.bestRoute.venues,['UniswapV3-500','PancakeV3-100','Slipstream-100']);
  assert.equal(snapshot.trades[0].loanAmount,'10000000000000000');assert.equal(snapshot.trades[0].loanAsset,'WETH');
  assert.equal(snapshot.trades[0].borrowUsdc,'16000000');assert.equal(snapshot.trades[0].estimatedBidUsdc,'50000');
  assert.equal(snapshot.bestRoute.estimatedNetUsdc,'80000');assert.equal(snapshot.bestRoute.estimatedGasUsdc,'70000');
  assert.equal(snapshot.bestRoute.estimatedSlackUsdc,'50000');
  assert.deepEqual(snapshot.engine,{pools:3,loops:1,priceUpdates:42,currentBidShareBps:6500});
  assert.equal(snapshot.limits.kind,'netLoss');assert.equal(snapshot.limits.maxGasSpendUsdc,'2000000');
  assert.equal(JSON.stringify(c),before);t.stop();
});
test('scan without an opportunity still reports an evaluated block and leaves counters honest',async()=>{
  let snapshot;const t=createEngineTelemetry(options,{env,autoStart:false,fetchImpl:async(u,init)=>{snapshot=JSON.parse(init.body);return {ok:true};}});
  t.scan(null,456,stats,.6);await t.flush();assert.equal(snapshot.lastBlock,'456');
  assert.equal(snapshot.counters.scans,1);assert.equal(snapshot.counters.opportunities,0);assert.equal(snapshot.bestRoute,null);t.stop();
});
test('records adjusted proceeds and actual execution fees separately from estimated USD gas',async()=>{
  let snapshot;const t=createEngineTelemetry(options,{env,autoStart:false,fetchImpl:async(u,init)=>{snapshot=JSON.parse(init.body);return {ok:true};}});
  t.sent(hash,candidate());t.receipt({hash,receipt:{status:1,blockNumber:124,gasUsed:10n,gasPrice:20n},cost:.03,earned:-.01,spent:.03,profit:-.01});
  await t.flush();assert.equal(snapshot.counters.reportedProfitUsdc,'-10000');assert.equal(snapshot.trades[0].executionFeeWei,'200');
  assert.equal(snapshot.trades[0].profitUsdc,'-10000');assert.equal(snapshot.trades[0].l1FeeWei,null);t.stop();
});
test('bad telemetry inputs and failed endpoints never throw into engine execution',async()=>{
  const t=createEngineTelemetry(options,{env,autoStart:false,fetchImpl:async()=>{throw Error('unavailable');}});
  assert.doesNotThrow(()=>t.sent(hash,{}));assert.doesNotThrow(()=>t.scan({gross:Infinity},123,stats,.6));
  assert.doesNotThrow(()=>t.world(null,null,null,null));assert.equal(await t.flush(),false);t.stop();
});
