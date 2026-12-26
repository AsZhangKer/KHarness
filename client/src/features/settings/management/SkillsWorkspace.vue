<script setup>
import KDropdown from '../../../ui/KDropdown.vue';
import {computed, onMounted, ref} from 'vue';
import {confirmDialog} from '../../../stores/confirm';
import {errFull} from '../../../utils/errText';
import {aiApi} from '../../../api';
import {toast} from '../../../stores/toast';
const props=defineProps({skills:Array, refresh:Function, remove:Function});
const q=ref(''), src=ref(''), edit=ref(false), error=ref(''), busy=ref(false);
const recycle = ref([]);
const histories = ref({});
const skillMenu = ref(null);
function openSkillMenu(s, e) {
  const w = 228, h = 94;
  skillMenu.value = {
    s,
    x: Math.max(6, Math.min(e.clientX, window.innerWidth - w - 6)),
    y: Math.max(6, Math.min(e.clientY, window.innerHeight - h - 6)),
  };
}
function closeSkillMenu() { skillMenu.value = null; }
async function revealSkillFromMenu() {
  const s = skillMenu.value?.s;
  closeSkillMenu();
  if (!s) return;
  const path = s.entry_path || s.source_dir;
  if (!path) return toast('这个技能没有可打开的本机路径', 'warn');
  try {
    const r = await aiApi.revealPath(path);
    toast(r?.note || '已在文件资源管理器中打开', 'success');
  } catch (e) { toast(errFull(e, '打开技能目录失败'), 'error'); }
}
async function deleteSkillFromMenu() {
  const s = skillMenu.value?.s;
  closeSkillMenu();
  if (!s) return;
  if (s.source !== '自定义') return toast('此来源的技能为只读，不能在这里删除', 'warn');
  await removeSkill(s);
}
async function loadRecycle() {
  try { recycle.value = await aiApi.getSkillRecycle(); }
  catch (e) { error.value = errFull(e, '读取技能回收站失败'); }
}
async function loadHistory(s) {
  const key = s.key || s.name;
  try { histories.value = { ...histories.value, [key]: await aiApi.getSkillHistory(key) }; }
  catch (e) { error.value = errFull(e, '读取技能历史失败'); }
}
async function rollback(key, id, skill) {
  try {
    await aiApi.rollbackSkill(key, id);
    await Promise.all([props.refresh(), loadRecycle(), skill ? loadHistory(skill) : null]);
    toast('技能已恢复', 'success');
  } catch (e) { error.value = errFull(e, '恢复技能失败'); }
}
async function removeSkill(s) { await props.remove(s); await loadRecycle(); }
onMounted(loadRecycle);
const draft=ref({name:'',description:'',content:'',filename:''});
const rows=computed(()=>props.skills.filter(s=>(!src.value || (s.source||'内置')===src.value) && [s.name,s.description,s.parent,s.source_dir].join(' ').toLowerCase().includes(q.value.trim().toLowerCase())));
function open(){draft.value={name:'',description:'',content:'',filename:''};error.value='';edit.value=true;}
async function file(ev){
  const f=ev.target.files[0];ev.target.value='';if(!f)return;
  if(f.size>200*1024){error.value='文件不能超过 200 KB';return;}
  if(draft.value.content.trim() && !await confirmDialog('读取文件会替换当前未保存的草稿。',{okText:'读取文件'})) return;
  try {const content=await f.text();if(!content.trim())throw Error('文件内容为空');draft.value={name:'',description:'',content,filename:f.name};error.value='';}
  catch(e){error.value=errFull(e);}
}
async function save(){
  busy.value=true;error.value='';
  try {
    const body={...draft.value,name:draft.value.name.trim(),description:draft.value.description.trim()};
    try{await aiApi.importSkill(body);}catch(e){
      if(e?.response?.status!==409 || !e.response.data?.data?.exists)throw e;
      if(!await confirmDialog('同名技能已存在。替换 SKILL.md 不会删除附带资源。',{okText:'替换'}))return;
      await aiApi.importSkill({...body,overwrite:true});
    }
    edit.value=false;await props.refresh();toast('技能已保存','success');
  } catch(e){error.value=errFull(e,'保存技能失败');}
  finally{busy.value=false;}
}
</script>
<template>
  <div class="manage-workspace">
    <header class="manage-line"><div class="stretch"><h3>{{edit?'新建或导入技能':'技能库'}}</h3><p>{{edit?'可以从 SKILL.md 读取名称与说明。':'查看已发现的技能，管理本地自定义指令。'}}</p></div><button class="k-btn" v-if="edit" :disabled="busy" @click="edit=false">返回技能库</button><button v-else class="k-btn primary" @click="open">新建或导入</button></header>
    <form v-if="edit" class="manage-form" @submit.prevent="save">
      <label>载入 Markdown（可选）<input type="file" accept=".md,.markdown,text/markdown,text/plain" @change="file" :disabled="busy"></label>
      <label>技能标识<input class="k-input" v-model="draft.name" placeholder="例如 code-review，可留空"></label>
      <label>用途与适用场景<input class="k-input" v-model="draft.description" placeholder="留空时使用 YAML 说明"></label>
      <label>SKILL.md 正文<textarea class="k-input" rows="10" spellcheck="false" v-model="draft.content" /></label>
      <p v-if="error" class="bad" role="alert">{{error}}</p><button class="k-btn primary" :disabled="busy || !draft.content.trim()">{{busy?'保存中…':'保存为 SKILL.md'}}</button>
    </form>
    <template v-else>
      <div class="manage-line filters"><input class="k-input" type="search" aria-label="搜索技能" placeholder="搜索名称、说明或目录" v-model="q"><KDropdown v-model="src" :items="[{value:'',label:'全部来源'},...Array.from(new Set(skills.map(s=>s.source||'内置')),value=>({value,label:value}))]" aria-label="技能来源" width="160px" allow-empty /><small>{{rows.length}} / {{skills.length}} 项</small></div>
      <p v-if="error" class="bad" role="alert">{{error}}</p>
      <details class="manage-record">
        <summary @click="loadRecycle">技能回收站 <small>{{recycle.length}} 项</small></summary>
        <div v-if="!recycle.length" class="manage-detail"><small>暂无已删除的技能</small></div>
        <div v-for="r in recycle" :key="r.revision_id" class="manage-line"><span>{{r.key}}</span><small>{{r.created_at}}</small><button class="k-btn sm" @click="rollback(r.key, r.revision_id)">恢复</button></div>
      </details>
      <p v-if="!rows.length" class="manage-empty">{{skills.length?'没有匹配的技能':'暂无技能，可在此创建，或放进 ~/.agents/skills。'}}</p>
      <div v-else><details class="manage-record skill-record" v-for="s in rows" :key="s.key||s.name" @contextmenu.prevent.stop="openSkillMenu(s, $event)">
        <summary><b>{{s.name}}</b><small>{{s.source||'内置'}} · {{s.standard?'标准格式':'兼容格式'}}<template v-if="s.parent"> · {{s.parent}} 的子技能</template><template v-else-if="s.children?.length"> · {{s.children.length}} 个子技能</template></small></summary>
        <div class="manage-detail"><p>{{s.description||'未提供用途说明'}}</p><code v-if="s.source_dir && s.source!=='内置'">{{s.source_dir}}</code><small v-for="note in s.diagnostics" :key="note">{{note}}</small><template v-if="s.source==='自定义'"><div class="manage-line"><button class="k-btn sm" @click="loadHistory(s)">查看修订</button><button class="k-btn sm bad" @click="removeSkill(s)">移入回收站</button></div><template v-if="histories[s.key||s.name]"><small v-if="!histories[s.key||s.name].some(r=>r.action==='update'&&!r.restored)">暂无可回滚的修改</small><div v-for="r in histories[s.key||s.name].filter(r=>r.action==='update'&&!r.restored)" :key="r.id" class="manage-line"><small>{{r.created_at}}</small><button class="k-btn sm" @click="rollback(s.key||s.name,r.id,s)">回滚此修改</button></div></template></template><small v-else>此来源只读</small></div>
      </details></div>
    </template>

    <Teleport to="body">
      <div v-if="skillMenu" class="ctx-mask" @mousedown="closeSkillMenu" @contextmenu.prevent="closeSkillMenu"></div>
      <div
        v-if="skillMenu"
        class="ctx-menu skill-ctx-menu"
        :style="{ left: skillMenu.x + 'px', top: skillMenu.y + 'px' }"
        role="menu"
        @contextmenu.prevent="closeSkillMenu"
      >
        <button
          type="button"
          role="menuitem"
          class="danger"
          :disabled="skillMenu.s.source !== '自定义'"
          :title="skillMenu.s.source === '自定义' ? '移入技能回收站' : '内置或外部技能只读，不能在这里删除'"
          @click="deleteSkillFromMenu"
        ><i class="fas fa-trash" aria-hidden="true"></i><span>删除</span></button>
        <button type="button" role="menuitem" @click="revealSkillFromMenu">
          <i class="fas fa-folder-open" aria-hidden="true"></i><span>在文件资源管理器中打开</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>
