import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-db-approval-'));
process.env.KH_DATA_DIR = dir;
const {db,initDatabase} = require('../database');
initDatabase();
const router = require('../routes/ai');
const { readDatabase } = require('../utils/kh-db-read');
const {decideApproval2,execTool,skillMentionsIn,cwdEntryExists} = router._internal;
let server, origin;
beforeAll(async () => {
  const app=express();app.use(express.json());app.use(router);
  await new Promise(resolve=>{server=app.listen(0,'127.0.0.1',resolve);});
  origin=`http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  server?.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  db.close();fs.rmSync(dir,{recursive:true,force:true});
});
const setMode = mode => db.prepare("UPDATE settings SET value=? WHERE key='approval_mode'").run(mode);
async function json(url,body,method='POST') {
  const res=await fetch(origin+url,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return {status:res.status, ...await res.json()};
}

describe('项目、点名与 KH 数据访问', () => {
  it('同目录可以创建多个项目，也可编辑到已有目录', async () => {
    const workspace=fs.mkdtempSync(path.join(dir,'work-'));
    const a=await json('/projects',{name:'甲',root_path:workspace});
    const b=await json('/projects',{name:'乙',root_path:workspace});
    expect(a.status).toBe(200);expect(b.status).toBe(200);expect(b.data.id).not.toBe(a.data.id);
    const elsewhere=fs.mkdtempSync(path.join(dir,'other-'));
    const c=await json('/projects',{name:'丙',root_path:elsewhere});
    const edited=await json(`/projects/${c.data.id}`,{root_path:workspace},'PUT');
    expect(edited.data.root_path).toBe(workspace);
  });
  it('取消项目技能常驻只影响该项目下的会话；自由会话只影响自己', async () => {
    const create = db.prepare('INSERT INTO ai_chats(user_id, project_id, loaded_skills) VALUES(1, ?, ?)');
    const names = JSON.stringify(['stop-slop', 'other']);
    const workspace = fs.mkdtempSync(path.join(dir, 'skills-'));
    const p = await json('/projects', {name:'技能项目', root_path:workspace});
    const q = await json('/projects', {name:'其他项目', root_path:workspace});
    const main = Number(create.run(p.data.id, names).lastInsertRowid);
    const sibling = Number(create.run(p.data.id, names).lastInsertRowid);
    const other = Number(create.run(q.data.id, names).lastInsertRowid);
    const free = Number(create.run(null, names).lastInsertRowid);
    const load = id => JSON.parse(db.prepare('SELECT loaded_skills FROM ai_chats WHERE id=?').get(id).loaded_skills);
    expect((await json(`/chats/${main}/skills/unload`, {name:'stop-slop'})).data).toEqual({removed:2, loaded:['other'], scope:'project'});
    expect(load(sibling)).toEqual(['other']);
    expect(load(other)).toEqual(['stop-slop', 'other']);
    expect(load(free)).toEqual(['stop-slop', 'other']);
    expect((await json(`/chats/${free}/skills/unload`, {name:'stop-slop'})).data).toEqual({removed:1, loaded:['other'], scope:'chat'});
    expect(load(other)).toEqual(['stop-slop', 'other']);
  });
  it('文件和技能重名时文件优先；显式技能不看文件', async () => {
    fs.writeFileSync(path.join(dir,'demo'),'fixture');
    const skills=[{name:'demo'},{name:'solo'},{name:'tool'}];
    const match=text=>skillMentionsIn(text,skills,name=>cwdEntryExists(name,dir));
    expect((await match('@demo @$demo @solo，@"nested @tool" @tool:foo @demo\\file')).map(s=>s.name)).toEqual(['demo','solo']);
    expect(await match('@demo')).toEqual([]);
    expect(await match('@$demo')).toEqual([skills[0]]);
    expect(await match('@demo/path @demo\\path @tool:foo @"nested @tool"')).toEqual([]);
  });
  it.each(['default','strict','auto','exempt','fullsend'])('%s 及自动放行都需要每次批准', async mode => {
    setMode(mode);
    expect(decideApproval2(null,'kh_db_read',{table:'settings'},dir,null,true)).toMatchObject({need:true,isHigh:true,onceOnly:true,level:'red'});
    expect(await execTool('kh_db_read',{table:'settings'},dir,{},null,false,mode,null,{approveSoftSelfKill:true})).toMatchObject({denied:true});
    expect(await execTool('read_file',{path:'kh.db'},dir,{},null,false,mode)).toHaveProperty('error');
    expect(await execTool('run_command',{command:'echo kh.db'},dir,{},null,false,mode)).toMatchObject({denied:true});
    expect(await execTool('run_background',{command:'echo ./kh.db'},dir,{},null,false,mode)).toMatchObject({denied:true});
  });
  it('免除模式的真实对话：先审批才返回，两次查询各有一张审批卡', async () => {
    let upstreamCalls = 0;
    const upstream = express();
    upstream.use(express.json());
    upstream.post('/v1/chat/completions', (_,res) => {
      upstreamCalls++;
      const delta = upstreamCalls <= 2 ? {tool_calls:[{index:0,id:`fixture${upstreamCalls}`,function:{name:'kh_db_read',arguments:JSON.stringify({table:'settings',columns:'key',match_column:'key',match_value:'approval_mode'})}}]} : {content:'查询测试结束'};
      res.type('text/event-stream').end(`data: ${JSON.stringify({choices:[{delta}]})}\n\ndata: [DONE]\n\n`);
    });
    let fake;
    await new Promise(resolve=>{fake=upstream.listen(0,'127.0.0.1',resolve);});
    const approvals = [], outputs = [];
    try {
      const p = db.prepare('INSERT INTO ai_providers(name,base_url,api_key) VALUES(?,?,?)').run('fixture',`http://127.0.0.1:${fake.address().port}/v1`,'fake');
      const model = db.prepare('INSERT INTO ai_models(provider_id,model_id,display_name,tool_style) VALUES(?,?,?,?)').run(p.lastInsertRowid,'fixture','fixture','native');
      const resp = await fetch(origin+'/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({content:'只读查询测试',model_row_id:Number(model.lastInsertRowid),agent:true,bypass:true,approval_mode:'fullsend'}),signal:AbortSignal.timeout(10000)});
      expect(resp.status).toBe(200);
      let buffer = '';
      for await (const chunk of resp.body.pipeThrough(new TextDecoderStream())) {
        buffer += chunk;
        const lines = buffer.split('\n');buffer=lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data: ') || line.includes('[DONE]')) continue;
          const e = JSON.parse(line.slice(6));
          if (e.t === 'approval') {
            approvals.push(e);
            const result = await json('/chat/approve',{id:e.id,allow:approvals.length===1,always:true,target:{kind:'path',value:dir},chat_id:e.chat_id});
            expect(result.status).toBe(200);
            expect(result.message).not.toContain('后续');
          }
          if (e.t==='tool_result' && e.name==='kh_db_read') outputs.push(e);
        }
      }
      expect(approvals).toHaveLength(2);
      expect(approvals.every(e=>!e.target && e.level==='red')).toBe(true);
      expect(outputs[0]?.output).toContain('approval_mode');
      expect(outputs[1]?.error).toContain('用户拒绝');
    } finally { fake.closeAllConnections();await new Promise(resolve=>fake.close(resolve)); }
  },15000);
  it('只读查询按元数据限定列名并使用参数匹配；不执行 SQL', () => {
    expect(readDatabase().tables).toContain('settings');
    expect(readDatabase({table:'settings'}).fields.map(x=>x.name)).toContain('key');
    const selected=readDatabase({table:'settings',columns:'key,value',match_column:'key',match_value:'approval_mode',limit:1});
    expect(selected.rows[0].key).toBe('approval_mode');
    expect(readDatabase({table:'settings',columns:'key',match_column:'key',match_value:"' OR '1'='1"}).rows).toEqual([]);
    expect(()=>readDatabase({table:'settings',columns:'*'})).toThrow();
    expect(()=>readDatabase({table:'settings;DELETE FROM settings',columns:'key'})).toThrow();
  });
});
