import test from 'node:test';
import assert from 'node:assert/strict';
import {createScannerTelemetry} from './arb-scanner-telemetry.mjs';
const options = {mode:'live',router:'0x67def53adffdbbce8d6f5c9761f91fb2258a5292',limits:{minProfitUsdc:'50000',maxGasSpendUsdc:'500000',intervalMs:1500,sizesUsdc:['50000000']}};
const env = {ARB_DASHBOARD_URL:'https://example.test/api/arb-scanner/ingest',ARB_DASHBOARD_TOKEN:'test_telemetry_123456789012345678901234567890'};
const trade = {symbol:'WETH',size:50_000_000n,gross:100_000n,block:123,buy:{name:'buy'},sell:{name:'sell'}};
const gas = {usdc:10_000n};
const hash = '0x'+'a'.repeat(64);
test('unconfigured observation makes no network calls and does not require secrets',async()=>{
  let calls=0;const t=createScannerTelemetry(options,{env:{},fetchImpl:()=>{calls++;throw Error();}});
  assert.equal(t.enabled,false);t.scan(trade,gas,1);t.sent(hash,trade,gas);assert.equal(await t.flush(),false);assert.equal(calls,0);
});
test('insecure destinations and misplaced credentials disable only observation',()=>{
  for(const url of ['http://example.test/api/arb-scanner/ingest','https://user:secret@example.test/api/arb-scanner/ingest','https://example.test/elsewhere','https://example.test/api/arb-scanner/ingest?token=secret'])
    assert.equal(createScannerTelemetry(options,{env:{...env,ARB_DASHBOARD_URL:url}}).enabled,false);
});
test('reports exact raw amounts and real transaction states without RPC credentials',async()=>{
  const requests=[];const t=createScannerTelemetry(options,{env,autoStart:false,fetchImpl:async(url,init)=>{requests.push(JSON.parse(init.body));return {ok:true};}});
  t.markets({WETH:[1,2]});t.scan(trade,gas,1);t.opportunity();t.sent(hash,trade,gas);
  await t.flush();assert.equal(requests[0].trades[0].status,'submitted');assert.equal(requests[0].bestRoute.estimatedNetUsdc,'90000');
  t.receipt({hash,receipt:{status:1,blockNumber:124,gasUsed:100n,gasPrice:10n},cost:10_000n,earned:90_000n,burned:10_000n,profit:90_000n});
  await t.flush();assert.equal(requests[1].trades[0].status,'success');assert.equal(requests[1].trades[0].executionFeeWei,'1000');assert.equal(requests[1].trades[0].l1FeeWei,null);
  assert.equal(requests[1].counters.confirmed,1);assert.ok(!JSON.stringify(requests).includes(env.ARB_DASHBOARD_TOKEN));t.stop();
});
test('transport failures and malformed observer arguments never throw into the trader',async()=>{
  const t=createScannerTelemetry(options,{env,autoStart:false,fetchImpl:async()=>{throw Error('network down');}});
  assert.doesNotThrow(()=>t.scan(null,null,5));assert.doesNotThrow(()=>t.sent(hash,{},null));assert.equal(await t.flush(),false);t.stop();
});
test('only one heartbeat request can be in flight',async()=>{
  let finish;let calls=0;const t=createScannerTelemetry(options,{env,autoStart:false,fetchImpl:()=>{calls++;return new Promise(r=>{finish=r;});}});
  const first=t.flush();assert.equal(await t.flush(),false);finish({ok:true});await first;assert.equal(calls,1);t.stop();
});
test('L1 enrichment is asynchronous and unresolved submissions remain distinct',async()=>{
  const snapshots=[];const t=createScannerTelemetry(options,{env,autoStart:false,fetchImpl:async(u,init)=>{snapshots.push(JSON.parse(init.body));return {ok:true};}});
  t.sent(hash,trade,gas);t.unresolved(hash);await t.flush();assert.equal(snapshots[0].trades[0].status,'unresolved');
  t.receipt({hash,receipt:{status:0,blockNumber:124,gasUsed:100n,gasPrice:10n},cost:10_000n,earned:0n,burned:10_000n,profit:null,readRawReceipt:async()=>({transactionHash:hash,l1Fee:'0x7b'})});
  await new Promise(r=>setImmediate(r));await t.flush();assert.equal(snapshots[1].trades[0].l1FeeWei,'123');assert.equal(snapshots[1].counters.reverted,1);t.stop();
});
