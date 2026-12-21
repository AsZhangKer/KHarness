import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
const { floatingAssistant } = createRequire(import.meta.url)('../../desktop/floating-assistant');

function harness(style = 'ball') {
  let window, cursor = {x:0,y:0}, visible = true;
  const workArea = {x:0,y:0,width:1280,height:840};
  const screen = {getDisplayMatching:() => ({workArea}), getDisplayNearestPoint:() => ({workArea}), getCursorScreenPoint:() => ({...cursor})};
  const owner = {webContents:{mainFrame:{}},isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false,getBounds:()=>workArea};
  class Window extends EventEmitter {
    constructor({x,y,width,height}) { super(); window=this; this.bounds={x,y,width,height}; this.webContents=new EventEmitter();
      Object.assign(this.webContents,{mainFrame:{},setWindowOpenHandler(){},send:(_name,frame) => { this.frame=frame; }}); }
    getBounds() { return {...this.bounds}; } setBounds(b) { this.bounds = b; }
    isAlwaysOnTop(){ return this.top; } setAlwaysOnTop(v){ this.top=v; }
    showInactive(){ this.visible=true; } isVisible(){ return this.visible; } hide(){ this.visible=false; }
    isDestroyed(){ return false; } loadURL(){ return Promise.resolve(); }
  }
  const ctl = floatingAssistant({owner:()=>owner,getURL:()=> 'http://127.0.0.1:1',showMain(){},log(){}},{BrowserWindow:Window,screen});
  let snapshot = {enabled:true,style,ballSize:96};
  const publish = patch => { snapshot={...snapshot,...patch}; ctl.publish({sender:owner.webContents,senderFrame:owner.webContents.mainFrame},snapshot); };
  const send = (type,data={}) => ctl.action({sender:window.webContents,senderFrame:window.webContents.mainFrame},{type,...cursor,...data});
  publish({}); send('ready');
  return {window,send,publish,cursor:(x,y)=>{cursor={x,y};}, visibility:v=>{visible=v;ctl.refresh();}};
}

it('拖球只移动；轻点才展开，并保留球的落点', () => {
  const {window,send,publish,cursor} = harness();
  const before = window.getBounds();
  send('pointer-start',{edge:'move'}); cursor(-70,-40); send('pointer-move'); send('pointer-end');
  expect(window.frame.expanded).toBe(false);
  expect(window.getBounds()).toEqual({...before,x:before.x-70,y:before.y-40});
  publish({phase:'tool'});
  const moved = window.getBounds();
  send('pointer-start',{edge:'move'}); cursor(-68,-40); send('pointer-end');
  expect(window.frame.expanded).toBe(true);
  send('collapse');
  expect(window.getBounds()).toEqual(moved);
});

it('缩放面板后，回复与待办更新不会重设手动尺寸', () => {
  const {window,send,publish,cursor} = harness('window');
  const before = window.getBounds();
  send('pointer-start',{edge:'nw'}); cursor(-120,-80); send('pointer-move');
  cursor(0,0); send('pointer-end'); // coordinate space may change when the native window moves
  const custom=window.getBounds();
  expect(custom).toEqual({x:before.x-120,y:before.y-80,width:before.width+120,height:before.height+80});
  publish({phase:'output',pending:{kind:'question',id:'q9'}});
  expect(window.getBounds()).toEqual(custom);
});
