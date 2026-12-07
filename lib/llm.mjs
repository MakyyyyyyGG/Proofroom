import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { client, methods, ndJsonStream } from '@agentclientprotocol/sdk';
import Ajv from 'ajv';
import { PNG } from 'pngjs';
import { command } from './command.mjs';

const tools = {
  codex: {name:'Codex', binary:'codex', login:'codex login', setup:'https://developers.openai.com/codex/cli/'},
  claude: {name:'Claude Code', binary:'claude', login:'claude auth login', setup:'https://code.claude.com/docs/en/setup'},
  antigravity: {name:'Antigravity CLI', binary:'agy', login:'agy acp --login', setup:'https://antigravity.google/docs/cli/'},
};
const ajv = new Ajv();

function providerFor(id) {
  if (typeof id!=='string' || !Object.hasOwn(tools,id)) throw Error('Choose one of the listed LLM providers.');
  return tools[id];
}

async function executable(id) {
  const {binary,name}=providerFor(id);
  for (const folder of (process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(folder)) continue;
    const file=path.join(folder,process.platform==='win32'?binary+'.exe':binary);
    try {await access(file,constants.X_OK); return {file,args:[]};} catch {}
    if (process.platform==='win32' && id==='claude') {
      const native=path.join(folder,'node_modules','@anthropic-ai','claude-code','bin','claude.exe');
      try {await access(native,constants.X_OK); return {file:native,args:[]};} catch {}
    } else if (process.platform==='win32' && id==='codex') {
      const script=path.join(folder,'node_modules','@openai','codex','bin','codex.js');
      try {await access(script); return {file:process.execPath,args:[script]};} catch {}
    }
  }
  throw Error(name+' was not found. Install its CLI, add it to PATH, then restart Proofroom.');
}

export async function listProviders() {
  return Promise.all(Object.entries(tools).map(async ([id,{name,login,setup}])=>{
    let installed=false;
    try {await executable(id); installed=true;} catch {}
    return {id,name,login,setup,installed};
  }));
}

async function imageBlocks(images) {
  return Promise.all(images.map(async file=>({type:'image',mimeType:'image/png',data:(await readFile(file)).toString('base64')})));
}

async function codex(tool,{cwd,prompt,schema,images,timeout}) {
  const file=path.join(cwd,'response.schema.json');
  await writeFile(file,JSON.stringify(schema));
  const args=['-a','never','exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','--sandbox','read-only','-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','approval_policy="never"'];
  for (const feature of ['apps','plugins','browser_use','computer_use','shell_tool','multi_agent','hooks']) args.push('--disable',feature);
  args.push('--json','--output-schema',file);
  for (const image of images) args.push('-i',image);
  let answer;
  await command(tool.file,[...tool.args,...args,'-'],{cwd,timeout,input:prompt,onLine:line=>{
    let event; try {event=JSON.parse(line);} catch {return;}
    if (event.type==='item.completed' && event.item?.type==='agent_message') answer=event.item.text;
  }});
  return answer;
}

async function claude(tool,{cwd,prompt,images,timeout}) {
  const content=[{type:'text',text:prompt}];
  for (const image of await imageBlocks(images)) content.push({type:'image',source:{type:'base64',media_type:image.mimeType,data:image.data}});
  const input=JSON.stringify({type:'user',message:{role:'user',content}})+'\n';
  const args=['-p','--safe-mode','--tools','','--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--no-session-persistence','--input-format','stream-json','--output-format','stream-json','--verbose'];
  let answer;
  await command(tool.file,[...tool.args,...args],{cwd,timeout,input,onLine:line=>{
    let event; try {event=JSON.parse(line);} catch {return;}
    if (event.type==='result' && !event.is_error && event.subtype==='success') answer=event.result;
  }});
  return answer;
}

async function antigravity(tool,{cwd,prompt,images,timeout}) {
  const blocks=[{type:'text',text:prompt},...await imageBlocks(images)];
  const deny=['read_file(*)','write_file(*)','command(*)','unsandboxed(*)','read_url(*)','execute_url(*)','download_url(*)','mcp(*)'];
  const args=['--settings',JSON.stringify({permissions:{deny}}),'acp','--stdio','--sandbox','--include-default-customizations=false'];
  const child=spawn(tool.file,[...tool.args,...args],{cwd,windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
  let answer='',sessionId;
  try {
    await new Promise((resolve,reject)=>{child.once('error',reject);child.once('spawn',resolve);});
    const stream=ndJsonStream(Writable.toWeb(child.stdin),Readable.toWeb(child.stdout),{maxMessageBytes:128*1024*1024});
    const app=client({name:'Proofroom'})
      .onRequest(methods.client.session.requestPermission,()=>({outcome:{outcome:'cancelled'}}))
      .onNotification(methods.client.session.update,({params:{sessionId:id,update}})=>{
        if(id===sessionId && update.sessionUpdate==='agent_message_chunk' && update.content?.type==='text') answer+=update.content.text;
      });
    let timer;
    try {
      await Promise.race([app.connectWith(stream,async peer=>{
        const init=await peer.request(methods.agent.initialize,{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'Proofroom',version:'1.0'}});
        if(images.length && !init.agentCapabilities?.promptCapabilities?.image) throw Error('This Antigravity CLI version cannot accept screenshots.');
        ({sessionId}=await peer.request(methods.agent.session.new,{cwd,mcpServers:[]}));
        const result=await peer.request(methods.agent.session.prompt,{sessionId,prompt:blocks});
        if(result.stopReason!=='end_turn') throw Error('Antigravity did not complete the turn.');
      }),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Antigravity timed out.')),timeout);})]);
    } finally {clearTimeout(timer);}
  } finally {child.stdin.end(); child.kill();}
  return answer;
}

const adapters={codex,claude,antigravity};
export async function modelReply(id,{cwd,schema,prompt,images=[],timeout=15*60000}) {
  const info=providerFor(id), tool=await executable(id);
  const instructions=id==='codex'?prompt:prompt+'\n\nReturn only one JSON object matching this schema. Use no tools.\n'+JSON.stringify(schema);
  let raw;
  try {
    raw=await adapters[id](tool,{cwd,schema,prompt:instructions,images,timeout});
  } catch (error) {
    // CLI diagnostics may include a prompt, account identifiers or an authentication URL.
    const message=String(error.message);
    const reason=/auth|log.?in|sign.?in|credential|401|403/i.test(message)?'Sign in on this device.':
      /timed out|timeout/i.test(message)?'The request timed out.':
      /quota|capacity|rate.limit|credit|429/i.test(message)?'Check your account limits.':
      'Check CLI sign-in, version, network access and account limits.';
    const failure=new Error(info.name+' could not complete the model request. '+reason+' Open LLM connection to retry.');
    if(/quota|capacity|rate.limit|credit|429/i.test(message))failure.code='MODEL_RATE_LIMIT';
    throw failure;
  }
  let value;
  try {value=JSON.parse(raw?.trim().replace(/^\x60\x60\x60(?:json)?\s*([\s\S]*?)\s*\x60\x60\x60$/i,'$1'));} catch {}
  const valid=ajv.validate(schema,value);
  ajv.removeSchema(schema);
  if(!valid) throw Error(info.name+' returned an incomplete structured response. Retry the connection or review step.');
  return value;
}

export async function verifyProvider(id,reply=modelReply) {
  providerFor(id);
  const cwd=await mkdtemp(path.join(os.tmpdir(),'proofroom-llm-'));
  try {
    const palette={red:[225,20,25],green:[18,172,40],blue:[25,50,235],yellow:[255,230,0],black:[0,0,0],white:[255,255,255]};
    const choices=Object.keys(palette),sample=[];
    for(let i=0;i<3;i++) sample.push(choices.splice(randomInt(choices.length),1)[0]);
    const png=new PNG({width:240,height:80});
    for(let y=0;y<80;y++) for(let x=0;x<240;x++) png.data.set([...palette[sample[Math.floor(x/80)]],255],(y*240+x)*4);
    const file=path.join(cwd,'sample.png'); await writeFile(file,PNG.sync.write(png));
    const schema={type:'object',additionalProperties:false,required:['colors'],properties:{colors:{type:'array',items:{type:'string',enum:Object.keys(palette)},minItems:3,maxItems:3}}};
    const result=await reply(id,{cwd,schema,images:[file],timeout:90000,prompt:'Inspect the supplied image. Return its three solid colors in left-to-right order in the colors array. Use lowercase English color names.'});
    if(!Array.isArray(result?.colors) || sample.join()!==result.colors.join()) throw Error('The provider could not identify the test image. Check that the selected model supports vision.');
  } finally {await rm(cwd,{recursive:true,force:true,maxRetries:3});}
}
