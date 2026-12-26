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
    expect(await match('@tool:read_file，@$demo@$solo @session:tool')).toEqual([skills[0], skills[1]]);
    expect(await match('@demo/path @demo\\path @tool:foo @"nested @tool"')).toEqual([]);
  });
  it.each(['default','strict','auto','exempt','fullsend'])('%s 及自动放行都需要每次批准', async mode => {
    setMode(mode);
    expect(decideApproval2(null,'kh_db_read',{table:'settings'},dir,null,true)).toMatchObject({need:true,isHigh:true,onceOnly:true,level:'red'});
    expect(await execTool('kh_db_read',{table:'settings'},dir,{},null,false,mode,null,{approveSoftSelfKill:true})).toMatchObject({denied:true});
    expect(await execTool('read_file',{path:'kh.db'},dir,{},null,false,mode)).toHaveProperty('error');
    expect(decideApproval2(null,'run_command',{command:'cat kh.db'},dir,null,true)).toMatchObject({denied: expect.any(String)});
    expect(await execTool('run_command',{command:'cat kh.db'},dir,{},null,false,mode)).toMatchObject({denied:true});
    expect(await execTool('run_background',{command:'echo x > ./kh.db'},dir,{},null,false,mode)).toMatchObject({denied:true});
  });
  it('命令里的 kh.db 搜索词与普通文本不误判；真正的文件参数和重定向仍拦截', async () => {
    setMode('default');
    const harmless = [
      'export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 grep',
      'export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897 grep -rn "kh.db" .',
      'export https_proxy=http://127.0.0.1:7897 http_proxy=http://127.0.0.1:7897; grep -rn "kh.db" .',
      'rg kh.db .',
      'grep -e kh.db file.txt',
      'git grep -n kh.db',
      'git -C . --no-pager grep kh.db',
      'findstr /c:"kh.db" *.js',
      'echo kh.db',
      'echo ./kh.db',
      'echo "note > kh.db"',
      "echo 'x >> ./kh.db'",
      'grep "kh.db > x" notes.txt',
      'echo hi && grep "kh.db" notes.txt',
    ];
    for (const command of harmless) {
      const d = decideApproval2(null, 'run_command', { command }, dir, null, false);
      expect(d.denied, command).toBeUndefined();
      expect(d.need, command).toBe(false);
    }
    const run = await execTool('run_command', { command: 'echo kh.db' }, dir, {}, null, false, 'default', null, { approveSoftSelfKill: true });
    expect(run.denied).toBeUndefined();
    expect(run.output).toContain('kh.db');

    const blocked = [
      'cat kh.db', 'cat ./kh.db', 'cat kh.db-wal', 'cp source kh.db',
      'grep foo kh.db', 'git grep foo kh.db', 'grep -f kh.db notes', 'grep --file=kh.db notes',
      'grep -fkh.db notes', 'rg foo kh.db', 'findstr foo kh.db', 'findstr /g:kh.db notes',
      'echo x > kh.db', 'echo x >> ./kh.db', 'echo x >kh.db', 'echo x > "kh.db"', 'cat 2> kh.db', 'cat < kh.db',
      'sqlite3 kh.db select', 'echo kh.db && cat kh.db', 'dd if=kh.db of=copy',
    ];
    for (const command of blocked) {
      expect(decideApproval2(null, 'run_command', { command }, dir, null, true).denied, command).toBeTruthy();
    }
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
  it('session_read：只读被 @ 会话、免审批，未 @ 的其他会话拒绝访问', async () => {
    const targetUuid = '11111111-1111-4111-8111-111111111111';
    const currentUuid = '22222222-2222-4222-8222-222222222222';
    const otherUuid = '33333333-3333-4333-8333-333333333333';
    const addChat = db.prepare('INSERT INTO ai_chats(user_id,title,uuid) VALUES (1,?,?)');
    const targetId = Number(addChat.run('被引用会话', targetUuid).lastInsertRowid);
    const currentId = Number(addChat.run('当前会话', currentUuid).lastInsertRowid);
    addChat.run('未引用会话', otherUuid);
    const addMsg = db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content) VALUES (?,?,?)');
    addMsg.run(targetId, 'user', '目标第一轮问题');
    addMsg.run(targetId, 'assistant', '目标第一轮回答');
    addMsg.run(targetId, 'user', '目标第二轮问题');
    addMsg.run(targetId, 'assistant', '目标第二轮回答');
    addMsg.run(targetId, 'user', '目标第三轮问题');
    addMsg.run(targetId, 'assistant', '目标第三轮回答');
    addMsg.run(Number(db.prepare('SELECT id FROM ai_chats WHERE uuid=?').get(otherUuid).id), 'user', '其他会话机密内容');
    const refs = require('../utils/session-references');
    const snapshot = refs.prepareSessionReferences(db, refs.readSessionMentions(`@[被引用会话](kh-session:${targetUuid})`), { chatId: currentId });
    db.prepare('INSERT INTO ai_chat_messages(chat_id,role,content,session_refs_json) VALUES (?,?,?,?)')
      .run(currentId, 'user', `@[被引用会话](kh-session:${targetUuid})`, JSON.stringify(snapshot));

    setMode('strict');
    for (const mode of ['strict', 'default', 'exempt', 'fullsend']) {
      setMode(mode);
      const dec = decideApproval2(currentId, 'session_read', { session: targetUuid, rounds: 2 }, dir, null, false, null);
      expect(dec.denied).toBeUndefined();
      expect(dec.need, mode).toBe(false);
    }
    const run = await execTool('session_read', { session: targetUuid, rounds: 2 }, dir, {}, null, false, 'strict', currentId, {});
    expect(run.error).toBeUndefined();
    const parsed = JSON.parse(run.output);
    expect(parsed).toMatchObject({ read_only: true, rounds_requested: 2, rounds_returned: 2 });
    expect(parsed.messages.map(m => m.text)).toEqual(['目标第二轮问题', '目标第二轮回答', '目标第三轮问题', '目标第三轮回答']);
    // 只读模式也允许读取被 @ 的会话
    const ro = await execTool('session_read', { uuid: targetUuid, rounds: 1 }, dir, {}, null, true, 'strict', currentId, {});
    expect(JSON.parse(ro.output).messages.map(m => m.text)).toEqual(['目标第三轮问题', '目标第三轮回答']);
    // 未 @ 过的会话无权读取，且不泄露其内容
    const forbidden = await execTool('session_read', { session: otherUuid, rounds: 5 }, dir, {}, null, false, 'strict', currentId, {});
    expect(forbidden.error).toContain('无权读取');
    expect(forbidden.output).toBeUndefined();
    expect(JSON.stringify(forbidden)).not.toContain('其他会话机密内容');
    // 未配置引用的新会话同样无权
    const freshId = Number(addChat.run('空白会话', '44444444-4444-4444-8444-444444444444').lastInsertRowid);
    const none = await execTool('session_read', { session: targetUuid }, dir, {}, null, false, 'strict', freshId, {});
    expect(none.error).toContain('没有用户 @ 引用');
  });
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
