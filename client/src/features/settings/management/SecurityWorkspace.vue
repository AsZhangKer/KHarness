<script setup>
import { computed, ref } from 'vue';
import KDropdown from '../../../ui/KDropdown.vue';
const props=defineProps({mode:String, choices:Array, labels:Object, help:Object, setMode:Function, secrets:Array, removeSecret:Function, perms:Array, removePerm:Function, permForm:Object, permTestForm:Object, permTestResult:Object, kinds:Array, lists:Array, matches:Array, summary:Function, addPerm:Function, runTest:Function, addSecret:Function});
const secret=defineModel('secret');
const addRule=ref(false), addRedact=ref(false), q=ref('');
const approvalItems=computed(()=>props.choices.map(value=>({value,label:props.labels[value],danger:value==='fullsend'})));
const rules=computed(()=>props.perms.filter(p=>[props.summary(p),p.note].join(' ').toLowerCase().includes(q.value.trim().toLowerCase())));
</script>
<template>
  <div class="manage-workspace">
    <header class="manage-line"><div class="stretch"><h3>安全</h3><p>审批模式、权限规则和脱敏规则分别配置，可同时生效。</p></div></header>
    <section class="security-group" aria-labelledby="security-policy">
      <div class="manage-line">
        <div class="stretch"><h4 id="security-policy" data-manage-index>审批模式</h4><p>{{help[mode]}}</p></div>
        <KDropdown :items="approvalItems" :model-value="mode" width="150px" @update:model-value="setMode" />
      </div>
      <slot name="approval-review" />
    </section>
    <section class="security-group" aria-labelledby="security-perms">
      <div class="manage-line"><div class="stretch"><h4 id="security-perms" data-manage-index>权限规则</h4><p>为工具、命令、路径或关键词设置允许或拒绝规则。</p></div><button class="k-btn" :aria-expanded="addRule" @click="addRule=!addRule">{{addRule?'收起表单':'添加规则'}}</button></div>
      <div v-if="perms.length" class="manage-line filters"><input class="k-input" v-model="q" type="search" aria-label="搜索权限规则" placeholder="搜索匹配内容或备注"></div>
      <form v-if="addRule" class="manage-form manage-detail" @submit.prevent="addPerm">
        <div class="manage-line"><label>规则对象<KDropdown :items="kinds" v-model="permForm.kind" /></label><label>允许或拒绝<KDropdown :items="lists" v-model="permForm.list" /></label><label>匹配方式<KDropdown :items="matches" v-model="permForm.match" /></label></div>
        <label>匹配内容<input class="k-input" v-model="permForm.pattern" required></label><label>备注<input class="k-input" v-model="permForm.note"></label><button class="k-btn primary">保存规则</button>
      </form>
      <p v-if="!rules.length" class="security-empty">{{perms.length?'没有匹配的权限规则':'还没有权限规则'}}</p>
      <div v-else><article class="manage-line manage-record" v-for="p in rules" :key="p.id"><div class="stretch"><b>{{summary(p)}}</b><p v-if="p.note">{{p.note}}</p></div><button class="k-btn sm bad" @click="removePerm(p)">删除</button></article></div>
    </section>
    <section class="security-group" aria-labelledby="security-redact">
      <div class="manage-line"><div class="stretch"><h4 id="security-redact" data-manage-index>敏感数据脱敏</h4><p>遮盖工具输出中的敏感内容。规则原文默认隐藏。</p></div><button class="k-btn" :aria-expanded="addRedact" @click="addRedact=!addRedact">{{addRedact?'收起表单':'添加脱敏规则'}}</button></div>
      <form v-if="addRedact" class="manage-form manage-detail" @submit.prevent="addSecret"><label>脱敏规则<input class="k-input" type="password" autocomplete="off" v-model="secret" required></label><button class="k-btn primary">保存规则</button></form>
      <p v-if="!secrets.length" class="security-empty">还没有脱敏规则</p>
      <div v-else><article class="manage-record" v-for="(s,i) in secrets" :key="s.id"><div class="manage-line"><details class="stretch"><summary>规则 {{i+1}} · 查看原文</summary><code>{{s.pattern || s.value}}</code></details><button class="k-btn sm bad" @click="removeSecret(s)">删除</button></div></article></div>
    </section>
    <details class="security-group security-test">
      <summary data-manage-index>权限规则测试 <small>仅检查匹配结果</small></summary>
      <form class="manage-form" @submit.prevent="runTest">
      <p>只检查样例会命中哪些规则，不执行命令或工具。</p>
      <label>工具名<input class="k-input" v-model="permTestForm.tool"></label><label>命令行<input class="k-input" v-model="permTestForm.command"></label><label>路径（每行一项）<textarea class="k-input" v-model="permTestForm.paths" rows="2" /></label><label>关键词文本<input class="k-input" v-model="permTestForm.text"></label><button class="k-btn primary">运行规则测试</button>
      <pre v-if="permTestResult">{{JSON.stringify(permTestResult,null,2)}}</pre>
      </form>
    </details>
  </div>
</template>

<style scoped>
.security-group { display:grid; gap:12px; padding:16px; border-radius:var(--radius); background:var(--manage-surface); }
.security-group h4 { margin:0 0 4px; font-size:14px; }
.security-group p { color:var(--text-2); }
.security-group .security-empty { font-size:12px; }
.security-group .manage-record { padding-block:8px; }
.security-test > summary { font-weight:600; }
.security-test[open] > form { margin-top:12px; }
</style>
