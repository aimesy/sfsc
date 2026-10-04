// visibility: public
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {serveJudgmentRecord, privateJudgmentSource} from '../worker/judgment-record.js';
import {serveOcrRecord, privateOcrSource} from '../worker/ocr-record.js';
import {route, documentKey, handleGateway} from '../worker/release.js';
import {handleSite} from '../site-worker/index.js';
const ref='1'.repeat(40), sha='a'.repeat(64), number='CGC24617294';
const digest=v=>createHash('sha256').update(v).digest('hex');
const shard=digest(number).slice(0,2);
const request=new Request(`https://sfsc-data.amyc.us/master/data/judgments/cases/${number}.json`, {headers:{Range:'bytes=0-1'}});
const original=Buffer.from(JSON.stringify({case_number:number, evidence:'Complete source 😀', rows:[1,2]}));
const index={schema_version:1,source_ref:ref,source_path:`data/judgments/shards/${shard}.json`,source_bytes:1000,cases:{[number]:[100,original.length]}};
const rangeResponse=(bytes,offset=100,total=1000)=>new Response(bytes,{status:206,headers:{'Content-Range':`bytes ${offset}-${offset+bytes.length-1}/${total}`}});
const load=(payload,source,seen=[])=>async req=>{seen.push(new URL(req.url).pathname);return req.url.includes('/_private/')?Response.json(payload):source();};
{
  const seen=[];
  const res=await serveJudgmentRecord(request,{ref:'master',caseNumber:number},load(index,()=>rangeResponse(original),seen));
  assert.deepEqual(await res.json(),{schema_version:1,cases:{[number]:JSON.parse(original)}});
  assert.deepEqual(seen,[`/_private/master/data/judgments/record-ranges/${shard}.json`,`/_range/${ref}/${shard}/100/${original.length}`]);
  assert.equal((await serveJudgmentRecord(request,{ref:'master',caseNumber:number},load(index,()=>new Response('entire bulk source')))).status,502);
  assert.equal((await serveJudgmentRecord(request,{ref:'master',caseNumber:number},load({...index,source_path:'data/judgments/shards/ff.json'},()=>rangeResponse(original)))).status,502);
  const truncated=await serveJudgmentRecord(request,{ref:'master',caseNumber:number},load(index,()=>new Response(original.subarray(0,2),{status:206,headers:{'Content-Range':`bytes 100-${99+original.length}/1000`}})));
  await assert.rejects(truncated.text(),/length mismatch/);
  assert.deepEqual(await (await serveJudgmentRecord(request,{ref:'master',caseNumber:number},load({...index,cases:{}},()=>{throw Error('must not fetch')}))).json(),{schema_version:1,cases:{}});
  assert.equal(await (await serveJudgmentRecord(new Request(request.url,{method:'HEAD'}),{ref:'master',caseNumber:number},load(index,()=>rangeResponse(original)))).text(),'');
}
{
  const record={sha256:sha,text:'Full OCR 😀',stored_char_count:10,truncated:false};
  const bytes=Buffer.from(JSON.stringify(record)+'\r\n');
  const position={source_ref:ref,path:'archive/ocr-text-shards/aa.ndjson',offset:50,length:bytes.length,source_bytes:2000,record_sha256:digest(bytes)};
  const payload={schema_version:1,documents:{[sha]:{raw:position}}};
  const ocrRequest=new Request(`https://sfsc-data.amyc.us/master/data/ocr-records/${sha}.json`);
  const target={ref:'master',sha};
  const response=()=>rangeResponse(bytes,50,2000);
  assert.deepEqual(await(await serveOcrRecord(ocrRequest,target,load(payload,response))).json(),record);
  assert.equal((await serveOcrRecord(ocrRequest,target,load(payload,()=>new Response(bytes)))).status,502);
  const corrupt={schema_version:1,documents:{[sha]:{raw:{...position,record_sha256:'b'.repeat(64)}}}};
  assert.equal((await serveOcrRecord(ocrRequest,target,load(corrupt,response))).status,502);
  const other=Buffer.from(JSON.stringify({...record,sha256:'b'.repeat(64)}));
  const wrong={schema_version:1,documents:{[sha]:{raw:{...position,length:other.length,record_sha256:digest(other)}}}};
  assert.equal((await serveOcrRecord(ocrRequest,target,load(wrong,()=>rangeResponse(other,50,2000)))).status,502);
  const released={schema_version:1,documents:{[sha]:{release:{...position,tag:'ocr-test',name:'ocr-text-aa.ndjson'}}}};
  assert.deepEqual(await(await serveOcrRecord(ocrRequest,target,load(released,response))).json(),record);
  assert.equal(await(await serveOcrRecord(new Request(ocrRequest.url,{method:'HEAD'}),target,load(payload,response))).text(),'');
}
{
  for(const base of ['master',ref]) for(const path of ['data/judgments/shards/aa.json','data/judgments/record-ranges/aa.json','archive/ocr-text-shards/aa.ndjson','archive/ocr-record-metadata/aa.json','data/parties.parquet','data/parties.parquet.gz']) assert.equal(route(`/${base}/${path}`),null,path);
  for(const path of [`/_range/${ref}/aa/0/1`,`/_private/master/data/judgments/record-ranges/aa.json`,`/_ocr-range/${ref}/aa/0/1`,`/_ocr-asset/ocr-test/ocr-text-aa.ndjson/0/1`]) {
    assert.equal(route(path),null);
    assert.equal((await handleGateway(new Request('https://sfsc-data.amyc.us'+path,{headers:{Origin:'https://sfsc.amyc.us'}}),{ALLOWED_ORIGINS:'https://sfsc.amyc.us'},{release:()=>{throw Error('private route leaked')},log:()=>{}})).status,404);
  }
  assert.equal(documentKey(route(`/master/data/judgments/cases/${number}.json`)),`case:${number}`);
  assert.equal(documentKey(route(`/master/data/ocr-records/${sha}.json`)),`doc:${sha}`);
  for(const unsafe of [`/_range/${ref}/aa/0/9007199254740992`,`/_ocr-range/${ref}/aa/-1/2`,`/_ocr-asset/ocr-test/evil.ndjson/0/1`]) assert.equal(privateJudgmentSource(unsafe)||privateOcrSource(unsafe),null);
  for(const path of ['/data/financials.parquet','/data/financials.parquet.gz','/data/estate_roles.parquet','/data/estate_events.parquet.gz','/%64ata/financials.parquet','/data/_tentative-text/204/aa-0.ndjson','/data/_tentative-text/204/aa-0.ndjson.gz','/data/tentatives-204.parquet','/data/tentatives-204.parquet.gz','/data/judgments/shards/aa.json','/%64ata/_tentative-text/204/aa-0.ndjson','/%2564ata/_tentative-text/204/aa-0.ndjson','/%2fdata/_tentative-text/204/aa-0.ndjson','/data/%5ftentative-text/204/aa-0.ndjson','//data/_tentative-text/204/aa-0.ndjson','/data//_tentative-text/204/aa-0.ndjson']) {
    const res=await handleSite(new Request('https://sfsc.amyc.us'+path,{headers:{Referer:'https://sfsc.amyc.us/'}}),{ALLOWED_ORIGINS:'https://sfsc.amyc.us',ASSETS:{fetch:()=>{throw Error('bulk source reached assets')}}},{log:()=>{}});
    assert.equal(res.status,404,path);
  }
}
console.log('Protected record range and bulk-denial checks passed');
