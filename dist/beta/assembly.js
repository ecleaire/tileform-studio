import {browserSettings} from '../settings.js?v=1.9.14-beta.1';
import {partWidth, loadTechnicSTL, presets, modelFile, boreDiameter, holeAxis, withHoleAxis, rollPart, hasHole} from './technic-assets.js?v=5';
import {boardSize, holeCenterHeight, workspaceSize, buildAssembly, cellKey, voxelKey, splitLayers, levelHeights, filletFile, insideCorners} from './assembly-solid.js?v=9';

import {directions as steps,parseProject,parseNotes,serializeProject} from './project.js?v=6';
import {createShareLink,readShareLink} from './share-link.js?v=1';
import {liveDesign,invitationLink,readInvitationLink} from './live-design.js?v=3';
import {assemblyTemplates,straightTemplate} from './assembly-templates.js?v=1';
import {PITCH} from '../core.js?v=1.9.14';
const storage = browserSettings(true);
const key = 'tileform.assembly.v1';
const get = id => document.querySelector('#maker-' + id);
const inspector=document.querySelector('.maker-inspector');
const partTools=inspector.querySelector('.part-tools');
const grid = get('grid'), status = get('status'), download = get('export');
const example = [
  {x:9,y:9,shape:'two-rounded',turn:0},
  {x:9,y:10,shape:'one-rounded',turn:3},
  {x:10,y:10,shape:'square',turn:0},
  {x:11,y:10,shape:'two-rounded',turn:1}
];
const line = [
  {x:8,y:10,shape:'two-rounded',turn:3},
  {x:9,y:10,shape:'square',turn:0},
  {x:10,y:10,shape:'square',turn:0},
  {x:11,y:10,shape:'two-rounded',turn:1}
];
const fromPieces = pieces => new Map(pieces.map(piece => [cellKey(piece.x, piece.y),piece]));
const shapeNames = {square:'1L 角型','solid-square':'1L 穴なしブロック','one-rounded':'1L 片端丸型','two-rounded':'1L 両端丸型'};
const inBoard = value => Number.isInteger(value) && value >= 0 && value < boardSize;
let cells = fromPieces(example), selected = null, moving = false, exporting = false, focusCell = cellKey(4,4);
let level=0, assembly=new Map(cells), clipboard, notes=[];
const hiddenParts=new Set();
const isPartHidden=(index,z)=>index!=null && hiddenParts.has(index+z*boardSize**2);
function keepHiddenParts(previous,next) {
  for(const key of hiddenParts) if(previous.get(key)!==next.get(key)) hiddenParts.delete(key);
}
const levelInput=get('level');
for(let z=0;z<boardSize;z++) levelInput.add(new Option(z*PITCH+' mm',String(z)));
levelInput.onchange=()=>{
  editRevision++; checkingSupport=false; pendingRotations.length=0;
  level=Number(levelInput.value);
  cells=splitLayers(assembly).get(level) ?? new Map();
  selected=null; batch=new Set(); copying=moving=false;
  resetTool(); status.textContent=''; save();
};
const history = [], redoHistory = [];
let copying = false, view, placementBore = 'vertical';
let tool = '', start = null, batch = new Set(), pasteSource, placingTemplate=false, templateAngle=0;
const prompts = {
  range:['範囲の始点を選んでください。','範囲の対角を選んでください。'],
  endpoints:['ビームの始点を選んでください。','ビームの終点を選んでください。'],
  distance:['1つ目の穴を選んでください。','2つ目の穴を選んでください。']
};
function resetTool() {
  tool = '';
  start = null;
  pasteSource=undefined; placingTemplate=false; templateAngle=0;
  get('distance-result').textContent = '';
}
function toggleTool(name) {
  const enable = tool!==name;
  resetTool();
  moving = copying = false;
  if (enable) {
    tool = name;
    if (name!=='endpoints') activeShape = null;
    if (name==='endpoints') activeShape='beam';
    if (name!=='mirror') { selected=null; batch=new Set(); }
  }
  status.textContent = enable ? prompts[name]?.[0] || 'コピー先の空きマスを選んでください。' : '';
  render();
}
let refreshView = () => {};

try {
  const record = JSON.parse(storage.getItem(key));
  const legacy = Array.isArray(record);
  notes=parseNotes(record?.notes);
  const saved = legacy ? record : record?.pieces;
  if (Array.isArray(saved) && saved.length <= boardSize ** 3 && saved.every(piece => inBoard(piece?.x)
    && inBoard(piece.y) && inBoard(piece.z ?? 0) && presets.has(piece.shape) && [0,1,2,3].includes(piece.turn))) {
    assembly=new Map(saved.map(p=>[voxelKey(p.x,p.y,p.z),p.beam ? {...p,diameter:boreDiameter(p)} : p]));
    level=inBoard(record?.level)?record.level:0;
    cells=splitLayers(assembly).get(level) ?? new Map();
    if (legacy) {
      orientConnections(cells,new Map());
      assembly=new Map(cells);
      persist();
    }
  }
} catch {}

const buttons = Array.from({length:boardSize ** 2}, (_, index) => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'maker-cell';
  button.dataset.cell = index;
  const piece = document.createElement('span');
  piece.className = 'maker-piece';
  button.append(piece);
  button.onclick = () => selectCell(index);
  return button;
});
grid.append(...buttons);
function gridPreview(event) {
  const button = event.target.closest('[data-cell]');
  if (!button || !view) return;
  const index = Number(button.dataset.cell);
  view.previewCell(index%boardSize,Math.floor(index/boardSize));
}
grid.addEventListener('pointerover',gridPreview);
grid.addEventListener('focusin',gridPreview);
grid.addEventListener('pointerleave',()=>view?.clearPreview());
grid.addEventListener('focusout',()=>view?.clearPreview());

function render() {
  const heights=levelHeights(assembly);
  for (const option of levelInput.options) {
    const h=heights[Number(option.value)], label=Number(h.toFixed(2))+' mm';
    if (option.text!==label) option.text=label;
    option.disabled=h>=workspaceSize;
  }
  levelInput.value=level;
  get('clipboard-copy').disabled=!cells.has(selected);
  get('paste').disabled=!clipboard;
  get('pointer').setAttribute('aria-pressed',String(!tool && !activeShape && !copying && !moving));
  refreshView();
  for (const button of palette) button.setAttribute('aria-pressed',String(activeShape===button.value));
  for (const name of ['mirror','endpoints','range','distance']) get(name).setAttribute('aria-pressed',String(tool===name));
  get('align').setAttribute('aria-pressed',String(tool==='align'));
  get('multi').setAttribute('aria-pressed',String(tool==='multi'));
  get('copy').setAttribute('aria-pressed',String(copying));
  get('show-parts').disabled=!hiddenParts.size;
  get('workplane').setAttribute('aria-pressed',String(tool==='workplane'));
  get('note').setAttribute('aria-pressed',String(tool==='note'));
  get('placement').hidden=!activeShape || Boolean(tool);
  const shapeName=activeShape==='beam'?'直線ビーム':shapeNames[activeShape];
  get('template-rotate').hidden=!(tool==='paste' && placingTemplate);
  get('template-angle').textContent=templateAngle+'°';
  get('mode').classList.toggle('placing',Boolean((activeShape && !tool) || (tool==='paste' && placingTemplate)));
  get('mode').textContent = ({note:'メモを配置',workplane:'作業面を選択',align:'穴中心を整列',multi:'複数選択',range:'範囲選択',endpoints:'始点・終点で配置',distance:'穴中心間距離',mirror:'左右反転して複製',paste:placingTemplate?'テンプレートを配置':'貼り付け'})[tool] || (copying ? '複製モード' : activeShape ? shapeName+'を配置' : '移動モード');
  showBeamOptions();
  const members = boreSelection();
  get('raise').disabled=!members.length || level+1>=boardSize || heights[level+1]>=workspaceSize;
  get('lower').disabled=!members.length || level===0;
  partTools.hidden=!members.length;
  const objects=new Set(members.map(part=>part.beam ?? part));
  get('selection-name').textContent=objects.size>1 ? objects.size+'個を選択' :
    members[0]?.beam ? '直線ビーム' : shapeNames[members[0]?.shape] ?? '';
  get('group').disabled=objects.size<2 || members.every(p=>p.group && p.group===members[0].group);
  get('ungroup').disabled=!members.some(p=>p.group);
  get('tool-align').disabled=get('align').disabled=!hasHole(cells.get(selected));
  get('tool-mirror').disabled=!members.length;
  get('bore').hidden = !activeShape || !hasHole({shape:activeShape});
  get('bore-axis').value = placementBore;
  const bored = members.filter(hasHole);
  get('selected-bore').hidden = !bored.length;
  const axis = bored.length ? holeAxis(bored[0]) : 'vertical';
  get('selected-axis').value = bored.every(p=>holeAxis(p)===axis) ? axis : '';
  for (const button of buttons) {
    const index = Number(button.dataset.cell), piece = cells.get(index);
    const x = index % boardSize, y = Math.floor(index / boardSize);
    const marker = button.firstElementChild;
    button.tabIndex = index === focusCell ? 0 : -1;
    const selectedBeam = cells.get(selected)?.beam;
    button.setAttribute('aria-pressed', String(batch.has(index) || index === start || index === selected || Boolean(selectedBeam && piece?.beam === selectedBeam)));
    const label = `列 ${x+1} · 行 ${y+1}`;
    button.setAttribute('aria-label', piece ? label + ' · ' + shapeNames[piece.shape] : label);
    const hidden=isPartHidden(index,level);
    marker.hidden = !piece;
    button.classList.toggle('part-hidden',hidden);
    if(hidden) button.setAttribute('aria-description','非表示のパーツ'); else button.removeAttribute('aria-description');
    marker.dataset.shape = piece?.shape ?? '';
    marker.dataset.bore = piece?.bore ?? 'vertical';
    marker.style.transform = `rotate(${(piece?.turn ?? 0)*90}deg)`;
  }
  get('rotate-forward').disabled=get('rotate-side').disabled=!members.length;
  for (const id of ['change','rotate','move','copy','mirror','delete']) get(id).disabled = !cells.has(selected);
  get('change').disabled = batch.size>0 || !activeShape || !cells.has(selected) || activeShape==='beam' || Boolean(cells.get(selected)?.beam);
  get('shape-replace').hidden=get('change').disabled;
  get('move').setAttribute('aria-pressed',String(moving));
  get('undo').disabled = Boolean(liveRole) || !history.length;
  get('redo').disabled = Boolean(liveRole) || !redoHistory.length;
  for (const [id,list,verb] of [['undo',history,'取り消す'],['redo',redoHistory,'やり直す']]) {
    const text=list.length?list.at(-1).label+'を'+verb:(id==='undo'?'元に戻す':'やり直す');
    get(id).title=text; get(id).setAttribute('aria-description',text);
  }
  get('recover').hidden=Boolean(liveRole) || (assembly.size!==0 || notes.length!==0) || history.at(-1)?.label!=='全消去';
  get('clear').disabled = !assembly.size && !notes.length;
  download.disabled = exporting || !assembly.size;
}

function persist() {
  try { storage.setItem(key,JSON.stringify({level,pieces:[...assembly.values()],notes})); } catch {}
}

function save() {
  liveSession?.publish({cells:assembly,notes});
  persist();
  render();
}

// Directions in clockwise order match the four quarter turns of the source models.
function neighbors(layout, {x,y}) {
  return [[x,y-1],[x+1,y],[x,y+1],[x-1,y]].flatMap(([col,row],direction) =>
    inBoard(col) && inBoard(row) && layout.has(cellKey(col,row)) ? [direction] : []);
}

function orientConnections(layout, previous) {
  for (const [index,piece] of layout) {
    if (piece.beam || piece.pose || piece.bore==='horizontal' || piece.shape === 'square') continue;
    const sides = neighbors(layout,piece);
    if (previous.get(index)?.shape === piece.shape && sides.join() === neighbors(previous,piece).join()) continue;
    let turn = piece.turn;
    if (piece.shape === 'two-rounded' && sides.length === 1) turn = (sides[0]+2)%4;
    if (piece.shape === 'one-rounded' && sides.length === 2) {
      // Turn zero rounds the northwest corner, opposite the east and south joints.
      for (let q=0;q<4;q++) {
        if (sides.includes((q+1)%4) && sides.includes((q+2)%4)) turn=q;
      }
    }
    if (turn !== piece.turn) layout.set(index,{...piece,turn});
  }
}

function recordHistory(snapshot) {
  redoHistory.length=0;
  history.push(snapshot);
  if(history.length>50) history.shift();
}
function recordEdit(label) {
  if(!liveRole) recordHistory({cells,selected,batch,level,assembly,notes,label});
}

function edit(next, nextSelection = selected, nextBatch = new Set(), preserve = [], replacement=null, action=null, explicitLevel=null, nextNotes=notes) {
  if (checkingSupport) return false;
  if(liveSession.busy) {
    status.textContent='同期が終わってから操作してください。';
    return false;
  }
  const copiedPart = copying && next.get(nextSelection);
  if (!replacement) orientConnections(next,cells);
  if (copiedPart) next.set(nextSelection,copiedPart);
  for (const part of preserve) next.set(cellKey(part.x,part.y),part);
  let updated=replacement;
  const targetLevel=explicitLevel ?? (replacement ? (next.values().next().value?.z ?? 0) : level);
  if (!updated) {
    updated=new Map(assembly);
    for (const p of cells.values()) updated.delete(voxelKey(p.x,p.y,level));
    for (const [key,p] of next) {
      const item=level && p.z!==level ? {...p,z:level} : p;
      next.set(key,item);
      updated.set(voxelKey(p.x,p.y,level),item);
    }
  }
  const revision=++editRevision;
  function commit() {
    const label=action ?? (updated.size>assembly.size ? 'パーツ追加' : updated.size<assembly.size ? 'パーツ削除' : 'パーツ編集');
    recordEdit(label);
    keepHiddenParts(assembly,updated);
    batch=nextBatch; resetTool(); assembly=updated; level=targetLevel;
    cells=next;
    notes=nextNotes;
    selected=nextSelection;
    copying=moving=false;
    status.textContent='';
    if (selected!=null && !batch.size && cells.get(selected)?.beam) loadBeam(groupOf(cells.get(selected)));
    const followFocus=grid.contains(document.activeElement) && ['パーツ移動','ビーム移動'].includes(label);
    if(followFocus) focusCell=selected;
    save();
    if(followFocus) buttons[selected]?.focus({preventScroll:true});
  }
  if (![...updated.values()].some(p=>p.z)) {commit(); return true;}
  const original=assembly, originalLayer=level;
  checkingSupport=true;
  checkingRotation=action==='回転' || action==='ビームを立てる';
  status.textContent='接続を確認中…';
  loadAssemblyFiles(updated).then(files=>buildAssembly(updated,files,'bounds')).then(invalid=>{
    if (revision!==editRevision || original!==assembly || level!==originalLayer) return;
    checkingSupport=false;
    if (!invalid.length) {
      commit();
      while(!checkingSupport && pendingRotations.length) {
        const [axis,quarters]=pendingRotations.shift();
        rotateSelection(axis,quarters,true);
      }
    } else {
      pendingRotations.length=0;
      status.textContent='下のパーツに接続できる位置を選んでください。';
      view?.markBounds(invalid);
    }
  }).catch(()=>{if(revision===editRevision) {
    checkingSupport=false;
    pendingRotations.length=0;
    status.textContent='接続を確認できませんでした。';
  }});
  return false;
}

let editRevision=0, checkingSupport=false, checkingRotation=false;
const pendingRotations=[];
let activeShape = null;
const palette = [...document.querySelectorAll('[name="maker-shape"]')];
const beamInput = name => document.querySelector('#beam-'+name);


function groupOf(piece) {
  return piece?.beam ? [...cells.values()].filter(item=>item.beam===piece.beam).sort((a,b)=>a.offset-b.offset) : [];
}

function linkedParts(piece) {
  if(piece.group) return [...cells.values()].filter(p=>p.group===piece.group);
  return piece.beam ? groupOf(piece) : [piece];
}
function cloneLinks(piece,ids) {
  for(const field of ['beam','group']) {
    const id=piece[field];
    if(!id) continue;
    if(!ids.has(id)) ids.set(id,crypto.randomUUID());
    piece[field]=ids.get(id);
  }
}
function setGrouping(enabled) {
  const parts=boreSelection();
  const next=new Map(cells), id=enabled?crypto.randomUUID():null;
  for(const p of parts) {
    const changed={...p};
    if(id) changed.group=id; else delete changed.group;
    next.set(cellKey(p.x,p.y),changed);
  }
  edit(next,selected,enabled?new Set(parts.map(p=>cellKey(p.x,p.y))):new Set(),parts.map(p=>next.get(cellKey(p.x,p.y))),null,enabled?'グループ化':'グループ解除');
}
get('group').onclick=()=>setGrouping(true);
get('ungroup').onclick=()=>setGrouping(false);
get('tool-align').onclick=()=>{
  if(inspector.hidden) get('panel').click();
  inspector.querySelector('.precision-tools').open=true;
  get('align').click();
};
get('tool-mirror').onclick=()=>get('mirror').click();

function boreSelection() {
  if (batch.size) return [...batch].map(key=>cells.get(key));
  const part=cells.get(selected);
  return part ? linkedParts(part) : [];
}
get('bore-axis').onchange=event=>{
  placementBore=event.target.value;
  render();
};
get('selected-axis').onchange=event=>{
  const bore=event.target.value;
  const next=new Map(cells);
  const changed=boreSelection().map(p=>withHoleAxis(p,bore));
  for (const p of changed) next.set(cellKey(p.x,p.y),p);
  edit(next,selected,batch,changed,null,'穴の向き変更');
};
function dimensionTab(length) {
  for (const [id,active] of [['length',length],['direction',!length]]) {
    document.getElementById(id+'-panel').hidden = !active;
    document.getElementById(id+'-tab').setAttribute('aria-selected',String(active));
  }
}
document.querySelector('#length-tab').onclick = () => dimensionTab(true);
document.querySelector('#direction-tab').onclick = () => dimensionTab(false);

function showBeamOptions() {
  const enabled = !batch.size && (activeShape==='beam' || (!activeShape && Boolean(cells.get(selected)?.beam)));
  beamInput('options').hidden = !enabled;
  beamInput('apply').hidden = !enabled || !cells.get(selected)?.beam;
  get('stand').hidden=beamInput('apply').hidden;
  const count = beamInput('holes');
  beamInput('length').textContent = count.validity.valid ? ((count.valueAsNumber-1)*8+7.8)+' mm' : '';
}
beamInput('holes').oninput = showBeamOptions;
palette.forEach(button=>button.onclick=()=>{
  resetTool();
  batch = new Set();
  activeShape = activeShape===button.value ? null : button.value;
  if (!activeShape || activeShape === 'beam') selected = null;
  copying = false;
  moving = false;
  dimensionTab(true);
  status.textContent = '';
  render();
});
function usePointer() {
  resetTool();
  activeShape=null;
  copying=moving=false;
  status.textContent='';
  render();
}
get('pointer').onclick=get('finish-placement').onclick=usePointer;
document.addEventListener('keydown',event=>{
  if (event.key==='Escape' && !event.defaultPrevented && !event.isComposing &&
      !document.querySelector('dialog[open]') && !event.target.closest('input,select,textarea,[contenteditable]')) usePointer();
});
function readBeam(report = true, endpoints = false) {
  const inputs = ['holes','thickness'].map(beamInput);
  const invalid = (endpoints ? inputs.slice(1) : inputs).find(input => !input.validity.valid);
  if (invalid) {
    if (!report) return null;
    dimensionTab(true);
    if (invalid.closest('details')) beamInput('advanced').open = true;
    invalid.focus();
    invalid.reportValidity();
    return null;
  }
  const [length,thickness] = inputs.map(input=>input.valueAsNumber);
  const axis = activeShape ? placementBore : holeAxis(cells.get(selected));
  return {length,axis,thickness,direction:Number(beamInput('direction').value)};
}
function loadBeam(parts) {
  beamInput('holes').value = parts.length;
  for (const name of ['thickness','direction']) beamInput(name).value = parts[0][name];
  dimensionTab(true);
}
function beamParts(x,y,design,beam) {
  const {length,direction,bore='vertical',thickness,group} = design;
  const [dx,dy] = steps[direction];
  return Array.from({length},(_,offset) => {
    const first=offset===0, last=offset===length-1;
    return withHoleAxis({x:x+dx*offset,y:y+dy*offset,shape:first||last?'two-rounded':'square',
      turn:first?(direction+3)%4:last?(direction+1)%4:0,beam,offset,direction,bore,thickness,...(group?{group}:{})},design.axis ?? holeAxis({...design,beam:true}));
  });
}

function endpointDesign(anchor,x,y,report) {
  const design = readBeam(report,true);
  if (!design || anchor==null) return null;
  const dx=x-anchor%boardSize, dy=y-Math.floor(anchor/boardSize);
  const horizontal=Math.abs(dx)>=Math.abs(dy);
  const delta=horizontal?dx:dy;
  if (!delta) return null;
  return {...design,length:Math.min(boardSize,Math.abs(delta)+1),direction:horizontal?(delta>0?0:2):(delta>0?1:3)};
}

function clockwisePart(piece,x,y) {
  const rotated={...piece,x,y,turn:(piece.turn+1)%4};
  if (piece.pose) rotated.pose=rollPart(piece,'z',-1).pose;
  if (piece.beam) {
    rotated.direction=(piece.direction+1)%4;
    if (piece.axis) rotated.axis=piece.axis==='x'?'y':'x';
  }
  return rotated;
}

function transformed(x,y,source,operation) {
  const pivot = cells.get(source), members = batch.has(source) ? [...batch].map(k=>cells.get(k)) :
    linkedParts(pivot);
  return members.map(piece=>{
    const dx=piece.x-pivot.x, dy=piece.y-pivot.y;
    if (operation==='rotate') return clockwisePart(piece,x-dy,y+dx);
    const p={...piece,x:x+dx,y:y+dy};
    if (operation==='mirror') {
      p.x=x-dx;
      if (piece.pose) p.pose=piece.pose.map((n,i)=>(Math.abs(n)===1?-n:n)*(i===2?-1:1));
      // The one-rounded corner lies in XY when upright and in XZ when side-facing.
      let mirrorTurn=0;
      if (piece.shape==='one-rounded') mirrorTurn=piece.bore==='horizontal'?2:1;
      p.turn=(mirrorTurn-piece.turn+4)%4;
      if (piece.beam) p.direction=(6-piece.direction)%4;
    }
    return p;
  });
}
function batchEdit(x,y,source,operation) {
  const pieces=transformed(x,y,source,operation), next=new Map(cells);
  const duplicate = operation==='mirror' || operation==='copy';
  if (!duplicate) for (const key of batch) next.delete(key);
  if (pieces.some(p=>!inBoard(p.x)||!inBoard(p.y)||next.has(cellKey(p.x,p.y)))) {
    status.textContent='配置できる空きマスが足りません。';view?.markCells(pieces.filter(p=>!inBoard(p.x)||!inBoard(p.y)||next.has(cellKey(p.x,p.y))),level);
    return;
  }
  const ids=new Map(), keys=new Set();
  for (const p of pieces) {
    if(duplicate) cloneLinks(p,ids);
    const key=cellKey(p.x,p.y);
    keys.add(key); next.set(key,p);
  }
  edit(next,cellKey(x,y),batch.size?keys:new Set(),pieces,null,({move:'パーツ移動',rotate:'回転',mirror:'反転複製',copy:'複製'})[operation]);
  const group=groupOf(cells.get(selected));
  if (group.length && !batch.size) { loadBeam(group); showBeamOptions(); }
}
function rectangle(a,b) {
  const ax=a%boardSize, ay=Math.floor(a/boardSize), bx=b%boardSize, by=Math.floor(b/boardSize);
  const keys=new Set();
  for (const [key,p] of cells) {
    if (isPartHidden(key,level)) continue;
    if (p.x<Math.min(ax,bx)||p.x>Math.max(ax,bx)||p.y<Math.min(ay,by)||p.y>Math.max(ay,by)) continue;
    for (const member of linkedParts(p)) keys.add(cellKey(member.x,member.y));
  }
  return keys;
}
function usePoint(index) {
  if (tool==='distance' && !hasHole(cells.get(index))) return;
  if (start===null) {
    if (tool==='endpoints' && cells.has(index)) { status.textContent='配置できる空きマスが足りません。'; return; }
    start=index;
    status.textContent=prompts[tool][1];
    get('distance-result').textContent='';
  } else if (tool==='range') {
    batch=rectangle(start,index);
    selected=batch.values().next().value ?? null;
    resetTool(); status.textContent='';
  } else if (tool==='distance') {
    const dx=index%boardSize-start%boardSize, dy=Math.floor(index/boardSize)-Math.floor(start/boardSize);
    get('distance-result').textContent=Number((Math.hypot(dx,dy)*PITCH).toFixed(2))+' mm';
    start=null; status.textContent=prompts.distance[0];
  } else {
    const design=endpointDesign(start,index%boardSize,Math.floor(index/boardSize),true);
    if (!design) return;
    if (placeBeam(start%boardSize,Math.floor(start/boardSize),design)) {
      loadBeam(groupOf(cells.get(selected))); showBeamOptions();
    }
    return;
  }
  render();
}
function pastePlan(x,y) {
  return pasteSource.map(p=>({...p,x:x+p.x,y:y+p.y,blocked:!inBoard(x+p.x)||!inBoard(y+p.y)||cells.has(cellKey(x+p.x,y+p.y))}));
}
function footprint(x,y,source,gestureStart) {
  const plan=planAt(x,y,source,gestureStart);
  if (!level || !plan.length || tool==='range') return plan;
  // A connected footprint may cantilever from one supported cell. The exact
  // solid union is checked before committing, including cuts and rounded ends.
  const supported=plan.some(p=>inBoard(p.x)&&inBoard(p.y) &&
    (assembly.has(voxelKey(p.x,p.y,level-1)) || neighbors(cells,p).length));
  return supported ? plan : plan.map(p=>({...p,blocked:true}));
}
function planAt(x,y,source,gestureStart) {
  if (tool==='paste') return pastePlan(x,y);
  if (tool==='distance') return [];
  if (tool==='range') {
    const anchor=start ?? gestureStart;
    if (anchor==null || !inBoard(x) || !inBoard(y)) return [];
    return [...rectangle(anchor,cellKey(x,y))].map(key=>({...cells.get(key),blocked:false}));
  }
  if (tool==='endpoints') {
    const anchor=start ?? gestureStart;
    const design=endpointDesign(anchor,x,y,false);
    if (!design) return [];
    return beamParts(anchor%boardSize,Math.floor(anchor/boardSize),design,true).map(p=>({...p,blocked:
      !inBoard(p.x)||!inBoard(p.y)||cells.has(cellKey(p.x,p.y))}));
  }
  if (tool==='mirror' || batch.has(source ?? selected)) {
    const duplicate=tool==='mirror'||copying;
    return transformed(x,y,source ?? selected,tool).map(p=>({...p,blocked:!inBoard(p.x)||!inBoard(p.y)||
      (cells.has(cellKey(p.x,p.y)) && (duplicate||!batch.has(cellKey(p.x,p.y))))}));
  }
  const part = cells.get(source ?? selected);
  let pieces, old = [];
  if (part && (source != null || copying || !activeShape)) {
    const group = linkedParts(part);
    const anchor = copying ? group[0] : part;
    pieces = group.map(p=>({...p,x:x+p.x-anchor.x,y:y+p.y-anchor.y}));
    if (!copying) old = group;
  } else if (activeShape==='beam') {
    const design = readBeam(false);
    if (!design) return [];
    pieces = beamParts(x,y,design,true);
  } else if (activeShape) pieces = [withHoleAxis({x,y,shape:activeShape,turn:0},placementBore)];
  else return [];
  if (!copying && pieces.length===1 && !pieces[0].beam && inBoard(x) && inBoard(y)) {
    const next = new Map(cells);
    for (const item of old) next.delete(cellKey(item.x,item.y));
    next.set(cellKey(x,y),pieces[0]);
    orientConnections(next,cells);
    pieces = [next.get(cellKey(x,y))];
  }
  const ignored = new Set(old);
  return pieces.map(p=>({...p,blocked:!inBoard(p.x)||!inBoard(p.y)||
    (cells.has(cellKey(p.x,p.y)) && !ignored.has(cells.get(cellKey(p.x,p.y))))}));
}

function placeBeam(x,y,design,old=[],action=old.length?'ビーム編集':'ビーム追加') {
  if (!design) return;
  const next = new Map(cells);
  for (const part of old) next.delete(cellKey(part.x,part.y));
  for (const part of beamParts(x,y,design,old[0]?.beam || crypto.randomUUID())) {
    const index = cellKey(part.x,part.y);
    if (!inBoard(part.x) || !inBoard(part.y) || next.has(index)) {
      status.textContent = 'ビームを置ける空きマスが足りません。長さか配置方向を変更してください。';view?.markCells([part],level);
      return;
    }
    next.set(index,part);
  }
  return edit(next,cellKey(x,y),new Set(),[],null,action);
}
beamInput('apply').onclick = ()=>{
  const group = groupOf(cells.get(selected));
  if (!group.length) return;
  const design=readBeam();
  if (design) placeBeam(group[0].x,group[0].y,{...design,axis:holeAxis(group[0])},group);
};

function applyLayout(updated,target,index,keys=new Set(),action='配置変更') {
  const layer=splitLayers(updated).get(target) ?? new Map();
  return edit(layer,index,keys,[],updated,action,target);
}
function facePlan(index,z,dx,dy,dz,commit=false) {
  if(!activeShape || tool || copying) return [];
  const target=z+dz, x=index%boardSize+dx, y=Math.floor(index/boardSize)+dy;
  const design=activeShape==='beam' && readBeam(commit);
  if(activeShape==='beam' && !design) return [];
  const pieces=design ? beamParts(x,y,design,commit?crypto.randomUUID():'preview') :
    [withHoleAxis({x,y,shape:activeShape,turn:0},placementBore)];
  return pieces.map(p=>({...p,z:target,blocked:![p.x,p.y,target].every(inBoard) ||
    assembly.has(voxelKey(p.x,p.y,target))}));
}
function stackOn(index,z,dx,dy,dz) {
  const plan=facePlan(index,z,dx,dy,dz,true);
  if(!plan.length) return;
  const target=z+dz,blocked=plan.filter(p=>p.blocked);
  if(blocked.length) {
    status.textContent='配置できる空きマスが足りません。';
    view?.markCells(blocked,target); return;
  }
  const updated=new Map(assembly);
  for(const {blocked,...part} of plan) {
    if(!target) delete part.z;
    updated.set(voxelKey(part.x,part.y,target),part);
  }
  applyLayout(updated,target,cellKey(plan[0].x,plan[0].y),new Set(),dz?'上面に追加':'パーツ追加');
}
function resizeBeam(end,length,commit) {
  const group=groupOf(cells.get(selected));
  if(!group.length) return [];
  const first=group[0],[dx,dy]=steps[first.direction],shift=end?0:group.length-length;
  const x=first.x+dx*shift,y=first.y+dy*shift,design={...first,axis:holeAxis(first),length};
  if(commit) { placeBeam(x,y,design,group); return []; }
  return beamParts(x,y,design,first.beam).map(p=>({...p,blocked:!inBoard(p.x)||!inBoard(p.y)||
    (cells.has(cellKey(p.x,p.y)) && cells.get(cellKey(p.x,p.y)).beam!==first.beam)}));
}
function moveToAdjacentLevel(step) {
  const target=level+step;
  const parts=boreSelection();
  if (!parts.length || checkingSupport || !inBoard(target)) return;
  if (parts.some(p=>assembly.has(voxelKey(p.x,p.y,target)))) {
    status.textContent='移動先の段にパーツがあります。'; view?.markCells(parts.map(p=>({...p,z:target})),target);
    return;
  }
  const updated=new Map(assembly);
  for (const part of parts) {
    updated.delete(voxelKey(part.x,part.y,level));
    const moved={...part,z:target};
    if (!target) delete moved.z;
    updated.set(voxelKey(part.x,part.y,target),moved);
  }
  const targetLayer=splitLayers(updated).get(target);
  edit(targetLayer,selected,batch,[],updated,'段移動');
}
get('raise').onclick=()=>moveToAdjacentLevel(1);
get('lower').onclick=()=>moveToAdjacentLevel(-1);

// Lift a complete beam about its grounded end. The opposite quarter-turn
// anchors the other end, keeping the rotated mesh above the active workplane.
function standBeam(axis,quarters,commit) {
  const group=groupOf(cells.get(selected)), first=group[0];
  if(!first || batch.size || quarters%2===0) return null;
  const [dx,dy]=steps[first.direction];
  if(axis!==(dx?'y':'x')) return null;
  const positive=(quarters%4+4)%4===1;
  const fromFirst=positive===(-(dx||dy)>0);
  const anchor=fromFirst?first:group.at(-1), updated=new Map(assembly),plan=[];
  for(const p of group) updated.delete(voxelKey(p.x,p.y,level));
  for(const p of group) {
    const z=level+(fromFirst?p.offset:group.length-1-p.offset),key=voxelKey(anchor.x,anchor.y,z);
    const horizontal=p.bore==='horizontal';
    const longitudinal=horizontal && (holeAxis(p)==='x')===(p.direction%2===0);
    const turn=horizontal?(p.direction+(longitudinal?1:0))%4:p.turn;
    const basis=rollPart({x:anchor.x,y:anchor.y,shape:p.shape,turn,bore:p.bore},axis,0);
    if(horizontal && !longitudinal) {
      for(let q=0;q<(p.turn-p.direction+4)%4;q++) {
        const [a,b,c]=basis.pose; basis.pose=[-b,a,c];
      }
    }
    const upright=rollPart(basis,axis,quarters);
    upright.profileDepth=p.thickness;
    if(longitudinal) {
      // The two outer faces retain their thickness allowance. Interior faces
      // stay on pitch just as they do when the longitudinal beam lies flat.
      const halfBelow=z===level?p.thickness/2:partWidth/2;
      const halfAbove=z===level+group.length-1?p.thickness/2:partWidth/2;
      upright.profileEnds=upright.pose[2]>0?[halfBelow,halfAbove]:[halfAbove,halfBelow];
    }
    if(z) upright.z=z;
    plan.push({...upright,blocked:!inBoard(z)||updated.has(key)});
    updated.set(key,upright);
  }
  if(commit) {
    if(plan.some(p=>p.blocked)) {
      status.textContent='ビームを立てる空間が足りません。';view?.markCells(plan.filter(p=>p.blocked),level);
    } else applyLayout(updated,level,cellKey(anchor.x,anchor.y),new Set(),'ビームを立てる');
  }
  return plan;
}
get('stand').onclick=()=>{
  const first=groupOf(cells.get(selected))[0];
  if(!first) return;
  const [dx,dy]=steps[first.direction];
  standBeam(dx?'y':'x',-(dx||dy),true);
};
function movePart(source,index) {
  const piece = cells.get(source);
  if (!piece || source === index) return;
  const x = index % boardSize, y = Math.floor(index / boardSize);
  if(piece.group && !batch.has(source)) {
    batch=new Set(linkedParts(piece).map(p=>cellKey(p.x,p.y))); selected=source;
  }
  if (batch.has(source)) return batchEdit(x,y,source,'move');
  const group = groupOf(piece);
  if (group.length) {
    const dx = x-piece.x, dy = y-piece.y;
    if (placeBeam(group[0].x+dx,group[0].y+dy,{...group[0],length:group.length},group,'ビーム移動')) {
      loadBeam(group);
      showBeamOptions();
    }
    return;
  }
  if (cells.has(index)) {
    status.textContent = '移動先の空きマスを選んでください。'; view?.markCells([{x,y}],level);
    return;
  }
  const next = new Map(cells);
  next.delete(source);
  next.set(index,{...piece,x,y});
  edit(next,index,new Set(),[],null,'パーツ移動');
}

get('align').onclick=()=>{
  activeShape=null; copying=moving=false; tool=tool==='align'?'':'align'; start=null;
  status.textContent=tool?'基準にする穴を選んでください。':''; render();
};
function alignTo(index,z) {
  const pivot=cells.get(selected), parts=boreSelection();
  if(!hasHole(pivot) || !hasHole(assembly.get(voxelKey(index%boardSize,Math.floor(index/boardSize),z)))) return;
  const axis=get('align-axis').value;
  const dx=axis==='X'?index%boardSize-pivot.x:0,dy=axis==='Y'?Math.floor(index/boardSize)-pivot.y:0;
  const target=axis==='Z'?z:level, updated=new Map(assembly), keys=new Set();
  for(const p of parts) updated.delete(voxelKey(p.x,p.y,level));
  for(const p of parts) {
    const moved={...p,x:p.x+dx,y:p.y+dy}, key=voxelKey(moved.x,moved.y,target);
    if(!inBoard(moved.x)||!inBoard(moved.y)||updated.has(key)) {status.textContent='配置できる空きマスが足りません。';return;}
    if(target) moved.z=target; else delete moved.z;
    updated.set(key,moved);keys.add(cellKey(moved.x,moved.y));
  }
  if(axis==='Z') {
    const ref=updated.get(voxelKey(index%boardSize,Math.floor(index/boardSize),z));
    if(!ref || Math.abs(holeCenterHeight(ref)-holeCenterHeight(pivot))>.001) {
      status.textContent='この段では穴の中心高さが一致しません。';return;
    }
  }
  if(!dx && !dy && target===level) {usePointer();return;}
  applyLayout(updated,target,cellKey(pivot.x+dx,pivot.y+dy),batch.size?keys:new Set(),'穴中心を整列');
}
function selectCell(index) {
  pendingRotations.length=0;
  if(tool==='note') return placeNote(index);
  if(tool==='workplane') {selectWorkplane(level);return;}
  if(isPartHidden(index,level)) {
    status.textContent='この位置に非表示のパーツがあります。'; return;
  }
  if(tool==='align') return alignTo(index,level);
  focusCell = index;
  const x = index % boardSize, y = Math.floor(index / boardSize);
  if (tool==='multi') {
    const piece=cells.get(index);
    if(!piece) return;
    const keys=linkedParts(piece).map(p=>cellKey(p.x,p.y));
    const remove=keys.every(k=>batch.has(k));
    batch=new Set(batch);
    for(const k of keys) { if(remove) batch.delete(k); else batch.add(k); }
    selected=batch.values().next().value ?? null; render(); return;
  }
  if (tool==='paste') {
    const plan=pastePlan(x,y);
    if (plan.some(p=>p.blocked)) {status.textContent='配置できる空きマスが足りません。';view?.markCells(plan.filter(p=>p.blocked),level);return;}
    const next=new Map(cells), ids=new Map(), keys=new Set(), added=[];
    for (const {blocked,...p} of plan) {
      cloneLinks(p,ids);
      const k=cellKey(p.x,p.y); keys.add(k); next.set(k,p); added.push(p);
    }
    const selection=placingTemplate && !keys.has(index) ? keys.values().next().value : index;
    edit(next,selection,!placingTemplate && keys.size>1?keys:new Set(),added,null,placingTemplate?'テンプレートを配置':'貼り付け'); return;
  }
  if (prompts[tool]) return usePoint(index);
  if (tool==='mirror' || (copying && batch.size)) return batchEdit(x,y,selected,tool || 'copy');
  if (copying) {
    const part = cells.get(selected);
    if (cells.has(index)) {
      status.textContent = 'コピー先の空きマスを選んでください。';
      return;
    }
    if (part.beam) {
      const group = groupOf(part);
      placeBeam(x,y,{...group[0],length:group.length});
    } else edit(new Map(cells).set(index,{...part,x,y}),index,new Set(),[],null,'複製');
  } else if (moving) {
    movePart(selected,index);
  } else if (cells.has(index)) {
    if (!batch.has(index)) batch=cells.get(index).group ? new Set(linkedParts(cells.get(index)).map(p=>cellKey(p.x,p.y))) : new Set();
    selected = index;
    const group = groupOf(cells.get(index));
    if (group.length) loadBeam(group);
    status.textContent = '';
    render();
  } else if (activeShape==='beam') {
    placeBeam(x,y,readBeam());
  } else if (!activeShape) {
    if (cells.has(selected)) movePart(selected,index);
  } else {
    edit(new Map(cells).set(index,withHoleAxis({x,y,shape:activeShape,turn:0},placementBore)),index);
  }
}

grid.addEventListener('keydown', event => {
  const index = Number(event.target.dataset.cell);
  const x = index % boardSize, y = Math.floor(index / boardSize);
  const delta = {ArrowLeft:x>0?-1:0,ArrowRight:x<boardSize-1?1:0,ArrowUp:y>0?-boardSize:0,ArrowDown:y<boardSize-1?boardSize:0};
  if(index===selected && cells.has(index) && !tool && !activeShape && !moving && !copying) return;
  if (Object.hasOwn(delta,event.key)) {
    event.preventDefault();
    focusCell = index + delta[event.key];
    render();
    buttons[focusCell].focus();
  }
});
get('change').onclick = () => edit(new Map(cells).set(selected,{...cells.get(selected),shape:activeShape}),selected,new Set(),[],null,'形状変更');
function rotateOnWorkplane() {
  if (batch.size) return batchEdit(selected%boardSize,Math.floor(selected/boardSize),selected,'rotate');
  const piece = cells.get(selected);
  const group = groupOf(piece);
  if (group.length) {
    const direction = (piece.direction+1)%4;
    placeBeam(group[0].x,group[0].y,{...piece,length:group.length,direction,axis:piece.bore==='horizontal'?(holeAxis(piece)==='x'?'y':'x'):'vertical'},group,'回転');
    if (cells.get(selected)?.direction === direction) beamInput('direction').value = direction;
    return;
  }
  edit(new Map(cells).set(selected,{...(piece.pose?rollPart(piece,'z',-1):piece),turn:(piece.turn+1)%4}),selected,new Set(),[],null,'回転');
}
get('rotate').onclick=()=>rotateSelection('z',-1,true);
get('copy').onclick = () => {
  resetTool();
  activeShape = null;
  moving = false;
  copying = !copying;
  status.textContent = copying ? 'コピー先の空きマスを選んでください。' : '';
  render();
};
get('move').onclick = () => {
  resetTool();
  copying = false;
  activeShape = null;
  moving = !moving;
  status.textContent = moving ? '移動先の空きマスを選んでください。' : '';
  render();
};
get('delete').onclick = () => {
  const next = new Map(cells);
  for (const index of batch) next.delete(index);
  for (const part of groupOf(cells.get(selected))) next.delete(cellKey(part.x,part.y));
  next.delete(selected);
  edit(next,null);
};
get('l').onclick = () => edit(fromPieces(example),null);
get('line').onclick = () => edit(fromPieces(line),null);
get('clear').onclick = () => edit(new Map(),null,new Set(),[],new Map(),'全消去',0,[]);
const resetDialog=document.querySelector('#reset-beta');
get('reset').onclick=()=>resetDialog.showModal();
document.querySelector('#reset-beta-confirm').onclick=()=>{
  try {
    // GitHub Pages projects share an origin. Only this beta owns these keys.
    const names=Object.keys(localStorage).filter(name=>name.startsWith('tileform.beta.'));
    for(const name of names) localStorage.removeItem(name);
  } catch {
    resetDialog.close();
    status.textContent='保存データを削除できませんでした。';
    return;
  }
  editRevision++;
  location.reload();
};
function restoreEdit(from,to) {
  if (liveRole || !from.length) return;
  editRevision++; checkingSupport=false; pendingRotations.length=0;
  to.push({cells,selected,batch,level,assembly,notes,label:from.at(-1).label});
  const previous=assembly;
  ({cells,selected,batch,level,assembly,notes} = from.pop());
  keepHiddenParts(previous,assembly);
  if(hiddenParts.size) {
    batch=new Set([...batch].filter(index=>!isPartHidden(index,level)));
    if(isPartHidden(selected,level)) selected=batch.values().next().value ?? null;
  }
  if (batch.size) activeShape=null;
  resetTool();
  const group = groupOf(cells.get(selected));
  if (group.length) loadBeam(group);
  copying = false;
  moving = false;
  status.textContent = '';
  save();
}
get('undo').onclick = () => restoreEdit(history,redoHistory);
get('redo').onclick = () => restoreEdit(redoHistory,history);
get('recover').onclick=()=>restoreEdit(history,redoHistory);

function copySelection() {
  const pivot=cells.get(selected);
  if (!pivot) return;
  clipboard=boreSelection().map(p=>{
    const copy={...p,x:p.x-pivot.x,y:p.y-pivot.y}; delete copy.z; return copy;
  });
  get('paste').disabled=false;
  status.textContent='コピーしました。';
}
function armPaste(parts=clipboard,template=false) {
  if (!parts) return;
  resetTool(); tool='paste'; activeShape=null; copying=moving=false;
  pasteSource=parts;
  placingTemplate=template;
  status.textContent=template?'テンプレートの配置先を選んでください。':'貼り付け先を選んでください。';
  render();
  if (template) previewTemplate();
}
function previewTemplate() {
  const width=Math.max(...pasteSource.map(p=>p.x))+1;
  const depth=Math.max(...pasteSource.map(p=>p.y))+1;
  view?.previewCell(Math.floor((boardSize-width)/2),Math.floor((boardSize-depth)/2));
}
get('template-rotate').onclick=()=>{
  if (tool!=='paste' || !placingTemplate || checkingSupport) return;
  const bottom=Math.max(...pasteSource.map(p=>p.y));
  pasteSource=pasteSource.map(p=>clockwisePart(p,bottom-p.y,p.x));
  templateAngle=(templateAngle+90)%360;
  render();
  view?.repeatPreview();
};
const templatePicker=get('builtin-template'), templateLength=get('template-length');
templateLength.max=boardSize;
function updateTemplateLength() {
  get('template-length-field').hidden=templatePicker.value!=='straight';
}
templatePicker.onchange=updateTemplateLength;
updateTemplateLength();
get('builtin-template-place').onclick=()=>{
  if(templatePicker.value==='straight') {
    if(templateLength.reportValidity()) armPaste(straightTemplate(templateLength.valueAsNumber),true);
  } else armPaste(assemblyTemplates.get(templatePicker.value),true);
};
get('repeat').onclick=()=>{
  const count=get('repeat-count'),gap=get('repeat-gap'),axis=get('repeat-axis').value;
  if(!count.reportValidity()||!gap.reportValidity()) return;
  const updated=new Map(assembly),parts=boreSelection();
  for(let i=1;i<=count.valueAsNumber;i++) {
    const ids=new Map(),d=i*gap.valueAsNumber;
    for(const p of parts) {
      const x=p.x+(axis==='X'?d:0),y=p.y+(axis==='Y'?d:0),z=level+(axis==='Z'?d:0);
      if(![x,y,z].every(inBoard)||updated.has(voxelKey(x,y,z))) {
        status.textContent='配置できる空きマスが足りません。';view?.markCells([{x,y,z}],z);return;
      }
      const copy={...p,x,y};
      if(z) copy.z=z;
      cloneLinks(copy,ids);
      updated.set(voxelKey(x,y,z),copy);
    }
  }
  applyLayout(updated,level,selected,batch,'連続複製');
};
get('multi').onclick=()=>{
  const enable=tool!=='multi', keys=boreSelection().map(p=>cellKey(p.x,p.y));
  usePointer(); batch=new Set(keys); tool=enable?'multi':'';
  render();
};
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      document.querySelector('dialog[open]') || event.target.closest('input,select,textarea,[contenteditable]')) return;
  const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
  const p=cells.get(selected);
  if(!delta || !p || tool || activeShape || copying || moving) return;
  event.preventDefault();
  const x=p.x+delta[0],y=p.y+delta[1];
  if(inBoard(x)&&inBoard(y)) movePart(selected,cellKey(x,y));
});
get('hide-parts').onclick=()=>{
  const parts=boreSelection();
  if(checkingSupport || !parts.length) return;
  for(const p of parts) hiddenParts.add(voxelKey(p.x,p.y,p.z));
  selected=null; batch=new Set(); usePointer();
  status.textContent='選択したパーツを隠しました。';
};
get('show-parts').onclick=()=>{
  if(!hiddenParts.size) return;
  hiddenParts.clear(); render();
  status.textContent='隠したパーツをすべて表示しました。';
};
get('clipboard-copy').onclick=copySelection;
get('paste').onclick=()=>armPaste();
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
  if (document.querySelector('dialog[open]') || event.target.closest('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if(key==='h') {
    if(event.shiftKey ? !hiddenParts.size : !boreSelection().length) return;
    event.preventDefault();
    if(!event.repeat) get(event.shiftKey?'show-parts':'hide-parts').click();
    return;
  }
  if (!event.shiftKey && ['c','v','d'].includes(key)) {
    if (window.getSelection()?.toString() || (key==='v' ? !clipboard : !cells.has(selected))) return;
    event.preventDefault();
    if (!event.repeat) {
      if (key==='c') copySelection();
      if (key==='v') armPaste();
      if (key==='d') get('copy').click();
    }
    return;
  }
  if (key !== 'z' && !(key === 'y' && event.ctrlKey && !event.shiftKey)) return;
  event.preventDefault();
  if (!event.repeat) get(key === 'y' || event.shiftKey ? 'redo' : 'undo').click();
});

for (const name of ['endpoints','range','distance','mirror']) get(name).onclick=()=>toggleTool(name);
function setupLibrary(kind, snapshot, open) {
  const list=get(kind+'-list'), name=get(kind+'-name');
  const storageKey='tileform.library.'+kind;
  function records() {
    const rows=JSON.parse(storage.getItem(storageKey) ?? '[]');
    if(!Array.isArray(rows)) throw Error('Invalid library');
    return rows;
  }
  function refresh(preferred=list.value) {
    try {
      const rows=records();
      list.replaceChildren(...rows.map(row=>new Option(row.name,row.id)));
      if(rows.some(row=>row.id===preferred)) list.value=preferred;
      get(kind+'-open').disabled=!rows.length;
    } catch { status.textContent='端末内の保存データを開けませんでした。'; }
  }
  get(kind+'-save').onclick=async()=>{
    const title=name.value.trim(); if(!title) {name.focus();return;}
    const data=snapshot(); if(!data) return;
    try {
      const id=crypto.randomUUID();
      const append=()=>{
        const rows=records();
        rows.push({id,name:title,data});
        storage.setItem(storageKey,JSON.stringify(rows));
      };
      if(navigator.locks) await navigator.locks.request(storageKey,append);
      else append();
      refresh(id);status.textContent='端末に保存しました。';
    } catch {status.textContent='端末に保存できませんでした。';}
  };
  get(kind+'-open').onclick=()=>{
    try { const row=records().find(r=>r.id===list.value); if(row) open(row.data); }
    catch {status.textContent='端末内の保存データを開けませんでした。';}
  };
  window.addEventListener('storage',e=>{if(e.key?.includes('library.'+kind)) refresh();});
  refresh();
}
setupLibrary('template',()=>{
  if(!cells.has(selected)) {status.textContent='パーツを選んでください。';return;}
  const parts=boreSelection();
  return serializeProject(new Map(parts.map(p=>[cellKey(p.x,p.y),p])));
},data=>{
  const parts=[...parseProject(data).cells.values()], anchor=parts[0];
  clipboard=parts.map(p=>{const copy={...p,x:p.x-anchor.x,y:p.y-anchor.y};delete copy.z;return copy;});
  armPaste();
});
const noteDialog=document.querySelector('#note-dialog'), noteText=get('note-text');
const toolMenu=document.querySelector('.more-tools');
const exportMenu=document.querySelector('.export-options');
function closeExportMenu() {
  if(!exportMenu.open) return;
  const hadFocus=exportMenu.contains(document.activeElement);
  exportMenu.open=false;
  if(hadFocus) get('export-menu').focus();
}
exportMenu.addEventListener('keydown',event=>{
  if(event.key!=='Escape' || !exportMenu.open) return;
  event.preventDefault();
  event.stopPropagation();
  closeExportMenu();
});
toolMenu.addEventListener('click',event=>{
  if(event.target.closest('button:not(:disabled)')) toolMenu.open=false;
});
document.addEventListener('pointerdown',event=>{
  if(toolMenu.open && !toolMenu.contains(event.target)) toolMenu.open=false;
  if(exportMenu.open && !exportMenu.contains(event.target)) exportMenu.open=false;
});
let draftNote;
function editNote(note) {
  if(checkingSupport) return;
  draftNote=note;
  noteText.value=note.text;
  get('note-delete').hidden=!notes.some(item=>item.id===note.id);
  noteDialog.showModal();
}
function placeNote(index) {
  if(notes.length>=50) {status.textContent='メモは50件まで置けます。';return;}
  editNote({id:crypto.randomUUID(),x:index%boardSize,y:Math.floor(index/boardSize),z:level,text:''});
}
function saveNotes(next,label) {
  if(checkingSupport || liveSession?.busy) return;
  recordEdit(label);
  notes=next;
  liveSession?.publish({cells:assembly,notes});
  usePointer();
  persist();
  noteDialog.close();
}
noteDialog.querySelector('form').onsubmit=event=>{
  event.preventDefault();
  const text=noteText.value.trim();
  if(!text) {noteText.focus();return;}
  const next=notes.filter(item=>item.id!==draftNote.id);
  next.push({...draftNote,text});
  saveNotes(next,'メモの保存');
};
get('note-cancel').onclick=()=>noteDialog.close();
get('note-delete').onclick=()=>saveNotes(notes.filter(item=>item.id!==draftNote.id),'メモの削除');
get('note').onclick=()=>{
  const active=tool==='note';
  usePointer();
  if(active) return;
  tool='note';status.textContent='メモを置く位置を選んでください。';render();
};
function selectWorkplane(z) {
  if(!inBoard(z) || levelInput.options[z].disabled) {status.textContent='作業範囲外です。';return;}
  levelInput.value=z;
  levelInput.onchange();
}
get('workplane').onclick=()=>{
  const active=tool==='workplane';
  usePointer();
  if(active) return;
  tool='workplane';status.textContent='作業面にするパーツの面を選んでください。';render();
};
get('panel').onclick=get('panel-edge').onclick=()=>{
  inspector.hidden=!inspector.hidden;
  inspector.parentElement.classList.toggle('view-only',inspector.hidden);
  for(const id of ['panel','panel-edge']) get(id).setAttribute('aria-expanded',String(!inspector.hidden));
};
setupLibrary('design',()=>serializeProject(assembly,notes),data=>{
  const {cells:updated,notes:loadedNotes}=parseProject(data);
  const target=Math.min(...[...updated.values()].map(p=>p.z??0));
  const layer=Number.isFinite(target)?target:0;
  activeShape=null;
  edit(splitLayers(updated).get(layer) ?? new Map(),null,new Set(),[],updated,'設計を開く',layer,loadedNotes);
});
get('save-project').onclick=()=>{
  closeExportMenu();
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([serializeProject(assembly,notes)],{type:'application/json'}));
  link.download='Technic-Studio-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
};
get('open-project').onclick=()=>get('project-file').click();
const liveDialog=document.querySelector('#live-design');
const liveInput=get('live-input'), liveCode=get('live-code'), liveStatus=get('live-status');
let liveRole=null, invitation=null, openingConnection=false, checkpoint=null, forwardedReply=false;
const liveLinks=typeof BroadcastChannel==='function'?new BroadcastChannel('technic-studio-live-links'):null;
let connectionState={role:null,connected:0,pending:false};
function updateLiveControls() {
  const {role,connected}=connectionState;
  const awaitingReply=Boolean(invitation);
  const canJoin=!role && !forwardedReply;
  const canInvite=role!=='guest' && !awaitingReply && !forwardedReply;
  const hasInput=Boolean(liveInput.value.trim());
  const showOutput=Boolean(liveCode.value) && (awaitingReply || !connected && role==='guest' || forwardedReply);
  const roleBadge=get('live-role');
  roleBadge.hidden=!role;
  roleBadge.textContent=role==='host'?'主催者':'参加者';
  get('live-intro').hidden=Boolean(role || forwardedReply);
  get('live-invite').hidden=!canInvite;
  get('live-invite').disabled=openingConnection;
  get('live-invite').textContent=role==='host'?'参加者を追加':'招待リンクを作成';
  get('live-input-step').hidden=!canJoin && !awaitingReply;
  get('live-input-label').textContent=awaitingReply?'受け取った応答リンクまたはコード':'招待リンクまたはコード';
  get('live-join').hidden=!canJoin;
  get('live-join').disabled=openingConnection || !hasInput;
  get('live-connect').hidden=!awaitingReply;
  get('live-connect').disabled=openingConnection || !awaitingReply || !hasInput;
  get('live-output-step').hidden=!showOutput;
  get('live-output-label').textContent=awaitingReply?'相手に渡す招待リンク':'主催者に渡す応答リンクまたはコード';
  get('live-copy').disabled=!showOutput;
  get('live-stop').hidden=!role;
  get('live-stop').disabled=openingConnection || !role;
  get('live-indicator').hidden=connected===0;
}
function showLiveStatus() {
  const {role,connected,pending}=connectionState;
  liveStatus.textContent=invitation ? '招待リンクを送り、返ってきた応答リンクを開いてください。' :
    connected ? (pending?'変更を同期中…':`接続中 · ${connected}台`) :
    role==='guest' && liveCode.value ? '応答リンクまたはコードを主催者に送ってください。' :
    role ? '相手との接続を待っています。' : '';
  updateLiveControls();
}
liveInput.addEventListener('input',updateLiveControls);
liveCode.addEventListener('focus',()=>liveCode.select());
liveDialog.addEventListener('close',()=>{
  if(!forwardedReply) return;
  forwardedReply=false;
  liveInput.value='';liveCode.value='';
});
function applyLiveDesign(next) {
  editRevision++;
  checkingSupport=false;
  pendingRotations.length=0;
  keepHiddenParts(assembly,next.cells);
  assembly=next.cells;notes=next.notes;
  cells=splitLayers(assembly).get(level) ?? new Map();
  if(!cells.has(selected)) selected=null;
  batch=new Set([...batch].filter(key=>cells.has(key)));
  if(selected===null) copying=moving=false;
  resetTool();
  persist();
  render();
}
const liveSession=liveDesign({
  read:()=>({cells:assembly,notes}),
  apply:applyLiveDesign,
  validate:async({cells})=>{
    while(checkingSupport && liveRole==='host') await new Promise(resolve=>setTimeout(resolve,50));
    return ![...cells.values()].some(p=>p.z) || await buildAssembly(cells,await loadAssemblyFiles(cells),true);
  },
  onState:state=>{
    if(state.role && !liveRole) checkpoint={cells,selected,batch,level,assembly,notes,label:'同時編集'};
    if(!state.role && liveRole) {
      if(checkpoint && (checkpoint.assembly!==assembly || checkpoint.notes!==notes)) {
        recordHistory(checkpoint);
      }
      checkpoint=null;invitation=null;
      liveCode.value='';
    }
    liveRole=state.role;
    connectionState=state;
    showLiveStatus();
    render();
  },
  onNotice:message=>{status.textContent=liveStatus.textContent=message;}
});
async function connectLive(action) {
  if(openingConnection || checkingSupport) return;
  openingConnection=true;
  showLiveStatus();
  liveStatus.textContent='接続コードを処理中…';
  try {
    await action();
    openingConnection=false;
    showLiveStatus();
    if(liveDialog.open && !get('live-copy').disabled) get('live-copy').focus();
  } catch(error) {
    openingConnection=false;
    showLiveStatus();
    liveStatus.textContent=error.name==='NetworkError'?'このブラウザまたはネットワークでは直接接続できません。':'接続できませんでした。コードを確認してください。';
  }
}
get('live').onclick=get('live-indicator').onclick=()=>{showLiveStatus();liveDialog.showModal();};
get('live-invite').onclick=()=>connectLive(async()=>{
  invitation=await liveSession.invite();
  liveCode.value=invitationLink(location.href,'invite',invitation);
  liveInput.value='';
});
get('live-join').onclick=async()=>{
  if(!liveInput.value.trim()) {liveInput.focus();return;}
  const input=liveInput.value.trim(), link=readInvitationLink(input,location.href);
  if(link && link.kind!=='invite') {liveStatus.textContent='招待リンクを入力してください。';return;}
  await connectLive(async()=>{
    const answer=await liveSession.join(link?.code ?? input);
    liveCode.value=link ? invitationLink(location.href,'reply',{id:link.id,code:answer}) : answer;
  });
};
get('live-connect').onclick=async()=>{
  if(!invitation || !liveInput.value.trim()) {liveInput.focus();return;}
  const input=liveInput.value.trim(), link=readInvitationLink(input,location.href);
  if(link && (link.kind!=='reply' || link.id!==invitation.id)) {
    liveStatus.textContent='この招待への応答リンクを入力してください。';return;
  }
  await connectLive(async()=>{
    await liveSession.connect(invitation.id,link?.code ?? input);
    invitation=null;liveInput.value='';liveCode.value='';
  });
};
get('live-copy').onclick=async()=>{
  try {await navigator.clipboard.writeText(liveCode.value);liveStatus.textContent='相手に渡す情報をコピーしました。';}
  catch {liveCode.focus();liveCode.select();}
};
get('live-stop').onclick=()=>{
  liveInput.value='';liveCode.value='';
  liveSession.stop();
};

function openLiveLink(link) {
  liveInput.value=invitationLink(location.href,link.kind,link);
  showLiveStatus();
  if(!liveDialog.open) liveDialog.showModal();
}
function acceptLiveReply(link) {
  if(link?.kind!=='reply' || invitation?.id!==link.id) return false;
  openLiveLink(link);
  liveStatus.textContent='応答を受け取りました。「応答で接続」を押してください。';
  get('live-connect').focus();
  return true;
}
function readLiveLocation() {
  if(!location.hash.startsWith('#live-')) return;
  const link=readInvitationLink(location.href,location.href);
  const url=new URL(location.href);
  url.hash='';
  window.history.replaceState(window.history.state,'',url);
  if(!link) {status.textContent='同時編集のリンクが無効です。';return;}
  if(link.kind==='invite') {
    if(liveRole || openingConnection) {
      if(!liveDialog.open) liveDialog.showModal();
      liveStatus.textContent='参加するには、現在の同時編集を切断してください。';
      return;
    }
    openLiveLink(link);
    get('live-join').focus();
    return;
  }
  if(acceptLiveReply(link)) return;
  if(liveRole || openingConnection) {
    // The matching host, if open in another tab, can still receive this reply.
    liveLinks?.postMessage({type:'reply',link});
    if(!liveDialog.open) liveDialog.showModal();
    liveStatus.textContent='このタブで作成した招待への応答ではありません。';
    return;
  }
  forwardedReply=true;
  liveCode.value=invitationLink(location.href,link.kind,link);
  openLiveLink(link);
  liveLinks?.postMessage({type:'reply',link});
  liveStatus.textContent='招待を作成したタブで応答を確認してください。届かない場合は下の応答をコピーして貼り付けてください。';
}
liveLinks?.addEventListener('message',event=>{
  if(event.data?.type!=='reply') return;
  // Revalidate the incoming fields before forwarding them to the connection UI.
  const link=event.data.link;
  if(!link || typeof link.id!=='string' || typeof link.code!=='string') return;
  acceptLiveReply(readInvitationLink(invitationLink(location.href,'reply',link),location.href));
});
window.addEventListener('hashchange',readLiveLocation);
readLiveLocation();

const shareDialog=document.querySelector('#share-design');
const shareStatus=get('share-status'), shareField=get('share-url'), copyLink=get('share-copy');
let shareRequest=0;
get('share-project').onclick=async()=>{
  const request=++shareRequest;
  shareField.value='';
  copyLink.disabled=true;
  shareStatus.textContent='共有リンクを準備中…';
  shareDialog.showModal();
  try {
    const link=await createShareLink(serializeProject(assembly,notes),location.href);
    if(request!==shareRequest || !shareDialog.open) return;
    shareField.value=link;
    copyLink.disabled=false;
    shareStatus.textContent='';
  } catch(error) {
    if(request!==shareRequest || !shareDialog.open) return;
    shareStatus.textContent=error instanceof RangeError?'設計が大きいため、JSONで共有してください。':'リンクを作成できませんでした。JSONで共有できます。';
  }
};
copyLink.onclick=async()=>{
  if(!shareField.value) return;
  try {
    await navigator.clipboard.writeText(shareField.value);
    shareStatus.textContent='共有リンクをコピーしました。';
  } catch {
    shareField.focus();shareField.select();
    shareStatus.textContent='選択されたリンクをコピーしてください。';
  }
};
get('share-file').onclick=async()=>{
  const file=new File([serializeProject(assembly,notes)],'Technic-Studio.json',{type:'application/json'});
  if(navigator.canShare?.({files:[file]})) {
    try { await navigator.share({files:[file]}); }
    catch(error) { if(error.name!=='AbortError') status.textContent='設計を共有できませんでした。'; }
  } else get('save-project').click();
};
get('project-file').onchange=async event=>{
  const input=event.target, file=input.files[0], original=assembly, originalNotes=notes;
  input.value='';
  if (!file) return;
  try {
    if (file.size>4*1024*1024) throw Error('Project too large');
    const {cells:next,notes:loadedNotes}=parseProject(await file.text());
    if (original!==assembly || originalNotes!==notes) { status.textContent='編集中のため、もう一度読み込んでください。'; return; }
    activeShape=null;
    const layer=splitLayers(next).values().next().value ?? new Map();
    edit(layer,null,new Set(),[...layer.values()],next,null,null,loadedNotes);
  } catch { status.textContent='編集用ファイルを読み込めませんでした。'; }
};

const sharedDialog=document.querySelector('#open-shared-design');
let incomingDesign;
function dismissShareHash() {
  const url=new URL(location.href);
  if(!url.hash.startsWith('#design=')) return;
  url.hash='';
  window.history.replaceState(window.history.state,'',url);
}
async function prepareSharedDesign() {
  const hash=location.hash;
  try {
    const project=await readShareLink(hash);
    if(project===null || hash!==location.hash) return;
    incomingDesign=parseProject(project);
    if(!sharedDialog.open) sharedDialog.showModal();
  } catch {
    if(hash!==location.hash) return;
    dismissShareHash();
    status.textContent='共有リンクを開けませんでした。';
  }
}
sharedDialog.addEventListener('close',()=>{
  incomingDesign=null;
  dismissShareHash();
});
get('open-shared').onclick=()=>{
  if(!incomingDesign || checkingSupport || liveSession.busy) return;
  const {cells:next,notes:loadedNotes}=incomingDesign;
  const levels=splitLayers(next);
  const firstLevel=Math.min(...levels.keys(),...loadedNotes.map(note=>note.z));
  const target=Number.isFinite(firstLevel)?firstLevel:0;
  const layer=levels.get(target) ?? new Map();
  activeShape=null;
  edit(layer,null,new Set(),[],next,'共有設計を開く',target,loadedNotes);
  sharedDialog.close();
};
window.addEventListener('hashchange',prepareSharedDesign);
prepareSharedDesign();

function confirmSeparateParts(count,components) {
  const dialog = document.querySelector('#export-review');
  const first = document.querySelector('#review-first');
  const last = document.querySelector('#review-last');
  const save = document.querySelector('#review-save');
  first.hidden = false;
  last.hidden = true;
  dialog.returnValue = '';
  document.querySelector('#export-component-count').textContent = count;
  document.querySelector('#review-next').onclick = () => {
    first.hidden = true;
    last.hidden = false;
    dialog.querySelector('form button').focus();
  };
  document.querySelector('#review-inspect').hidden = !view;
  document.querySelector('#review-inspect').onclick = () => { dialog.close('inspect'); view.inspect(components); };
  save.onclick = () => dialog.close('export');
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => {
    resolve(dialog.returnValue === 'export');
  }, {once:true}));
}

async function loadAssemblyFiles(layout) {
  const filenames = new Set([...layout.values()].map(modelFile).filter(Boolean));
  if ([...splitLayers(layout).values()].some(layer=>insideCorners(layer).length)) filenames.add(filletFile);
  return new Map(await Promise.all([...filenames].map(async file=>[file,await loadTechnicSTL(file)])));
}

function downloadSTL(buffer,name) {
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([buffer],{type:'model/stl'}));
  link.download=name+'_v'+document.documentElement.dataset.serviceVersion+'.stl';
  document.body.append(link); link.click(); link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}
get('calibration').onclick=async()=>{
  const button=get('calibration'); button.disabled=true;
  try {
    const layout=fromPieces([{x:0,y:0,shape:'square',turn:0,bore:'vertical'},
      {x:1,y:0,shape:'square',turn:0,bore:'horizontal'}]);
    const {buffer,componentCount}=await buildAssembly(layout,await loadAssemblyFiles(layout));
    if(componentCount!==1) throw Error('Disconnected coupon');
    downloadSTL(buffer,'Technic_Fit_5.0mm_4.9mm');
    status.textContent='テストピースのダウンロードを開始しました。';
  } catch {status.textContent='テストピースを出力できませんでした。';}
  finally {button.disabled=false;}
};
download.onclick = async () => {
  closeExportMenu();
  const layout=assembly;
  exporting = download.disabled = true;
  status.textContent = '組み立てた形状を計算中…';
  try {
    const files=await loadAssemblyFiles(layout);
    const {buffer,componentCount,components} = await buildAssembly(layout,files);
    if (layout !== assembly || (componentCount > 1 && !await confirmSeparateParts(componentCount,components))) {
      status.textContent = '';
      return;
    }
    downloadSTL(buffer,'Tileform_Technic_Assembly');
    status.textContent = '組み立てたパーツのダウンロードを開始しました。';
  } catch (error) {
    console.error(error);
    status.textContent = '組み立てたパーツを出力できませんでした。再試行してください。';
  } finally {
    exporting = false;
    download.disabled = !assembly.size;
  }
};
render();

function rotateSelection(axis,quarters,commit) {
  if(commit && checkingSupport) {
    if(checkingRotation && quarters%4 && pendingRotations.length<12) pendingRotations.push([axis,quarters]);
    return [];
  }
  if(axis==='z') {
    if(commit && boreSelection().length) rotateOnWorkplane();
    return [];
  }
  const upright=standBeam(axis,quarters,commit);
  if(upright) return upright;
  const directions=['x','y','vertical'];
  const changed=boreSelection().map(p=>{
    if (!p.beam) return rollPart(p,axis,quarters);
    const current=holeAxis(p);
    const nextAxis=current===axis || quarters%2===0 ? current : directions.find(a=>a!==axis && a!==current);
    return withHoleAxis(p,nextAxis);
  });
  if (commit && changed.length && quarters%4!==0) {
    const next=new Map(cells);
    for (const p of changed) next.set(cellKey(p.x,p.y),p);
    edit(next,selected,batch,changed,null,'回転');
  }
  return changed;
}

get('rotate-forward').onclick=()=>rotateSelection('x',1,true);
get('rotate-side').onclick=()=>rotateSelection('y',1,true);

// Keep grid editing available while the 3D renderer starts.
import('./assembly-view.js?v=18').then(({createView}) => {
  const selectFromView=index=>{
    const selecting=!tool && !copying && !activeShape && cells.has(index);
    selectCell(index);
    if(selecting && !inspector.hidden && inspector.scrollHeight>inspector.clientHeight) {
      const panel=inspector.getBoundingClientRect(), actions=partTools.getBoundingClientRect();
      if(actions.top<panel.top || actions.top+100>panel.bottom) inspector.scrollTop+=actions.top-panel.top;
    }
  };
  view = createView(document.querySelector('#maker-view'),selectFromView,movePart,()=>!tool && !activeShape && !copying,footprint,()=>Boolean(activeShape || copying || tool==='mirror' || tool==='paste'),()=>prompts[tool] || tool==='note' || tool==='workplane' ? tool : '',()=>start,rotateSelection,{editNote,selectWorkplane,isPartHidden,stackOn,facePlan,alignTo,aligning:()=>tool==='align',resizeBeam,beam:()=>groupOf(cells.get(selected)),adding:()=>Boolean(activeShape && !tool && !copying)});
  refreshView = () => view.update(cells,selected,batch,start,level,assembly,notes);
  refreshView();
  if (tool==='paste' && placingTemplate) previewTemplate();
}).catch(() => {
  document.querySelector('#maker-view-status').textContent = '3Dビューを開始できませんでした。';
});
