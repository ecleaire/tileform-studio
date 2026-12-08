import {browserSettings} from '../settings.js?v=1.9.14-beta.1';
import {loadTechnicSTL, presets, modelFile, boreDiameter} from './technic-assets.js?v=2';
import {boardSize, buildAssembly, cellKey, filletFile, insideCorners} from './assembly-solid.js?v=6';

import {directions as steps,parseProject,serializeProject} from './project.js?v=2';
import {PITCH} from '../core.js?v=1.9.14';
const storage = browserSettings(true);
const key = 'tileform.assembly.v1';
const get = id => document.querySelector('#maker-' + id);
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
const shapeNames = {square:'1L 角型','one-rounded':'1L 片端丸型','two-rounded':'1L 両端丸型'};
const inBoard = value => Number.isInteger(value) && value >= 0 && value < boardSize;
let cells = fromPieces(example), selected = null, moving = false, exporting = false, focusCell = cellKey(4,4);
const history = [], redoHistory = [];
let copying = false, view, placementBore = 'vertical';
let tool = '', start = null, batch = new Set();
const prompts = {
  range:['範囲の始点を選んでください。','範囲の対角を選んでください。'],
  endpoints:['ビームの始点を選んでください。','ビームの終点を選んでください。'],
  distance:['1つ目の穴を選んでください。','2つ目の穴を選んでください。']
};
function resetTool() {
  tool = '';
  start = null;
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
  const saved = legacy ? record : record?.pieces;
  if (Array.isArray(saved) && saved.length <= boardSize ** 2 && saved.every(piece => inBoard(piece?.x)
    && inBoard(piece.y) && presets.has(piece.shape) && [0,1,2,3].includes(piece.turn))) {
    cells = fromPieces(saved.map(p=>p.beam ? {...p,diameter:boreDiameter(p)} : p));
    if (legacy) {
      orientConnections(cells,new Map());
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
  refreshView();
  for (const button of palette) button.setAttribute('aria-pressed',String(activeShape===button.value));
  for (const name of ['mirror','endpoints','range','distance']) get(name).setAttribute('aria-pressed',String(tool===name));
  get('copy').setAttribute('aria-pressed',String(copying));
  get('mode').textContent = ({range:'範囲選択',endpoints:'始点・終点で配置',distance:'穴中心間距離',mirror:'左右反転して複製'})[tool] || (copying ? '複製モード' : activeShape ? '追加モード' : '移動モード');
  showBeamOptions();
  const members = boreSelection();
  get('bore-label').textContent = activeShape ? '追加する穴の向き' : '選択中の穴の向き';
  get('bore').hidden = !activeShape && !members.length;
  const axis = members[0]?.bore ?? 'vertical';
  get('bore-axis').value = activeShape ? placementBore : members.every(p=>(p.bore ?? 'vertical')===axis) ? axis : '';
  for (const button of buttons) {
    const index = Number(button.dataset.cell), piece = cells.get(index);
    const x = index % boardSize, y = Math.floor(index / boardSize);
    const marker = button.firstElementChild;
    button.tabIndex = index === focusCell ? 0 : -1;
    const selectedBeam = cells.get(selected)?.beam;
    button.setAttribute('aria-pressed', String(batch.has(index) || index === start || index === selected || Boolean(selectedBeam && piece?.beam === selectedBeam)));
    const label = `列 ${x+1} · 行 ${y+1}`;
    button.setAttribute('aria-label', piece ? label + ' · ' + shapeNames[piece.shape] : label);
    marker.hidden = !piece;
    marker.dataset.shape = piece?.shape ?? '';
    marker.dataset.bore = piece?.bore ?? 'vertical';
    marker.style.transform = `rotate(${(piece?.turn ?? 0)*90}deg)`;
  }
  for (const id of ['change','rotate','move','copy','mirror','delete']) get(id).disabled = !cells.has(selected);
  get('change').disabled = batch.size>0 || !activeShape || !cells.has(selected) || activeShape==='beam' || Boolean(cells.get(selected)?.beam);
  get('move').setAttribute('aria-pressed',String(moving));
  get('undo').disabled = !history.length;
  get('redo').disabled = !redoHistory.length;
  get('clear').disabled = !cells.size;
  download.disabled = exporting || !cells.size;
}

function persist() {
  try { storage.setItem(key,JSON.stringify({pieces:[...cells.values()]})); } catch {}
}

function save() {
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
    if (piece.beam || piece.bore==='horizontal' || piece.shape === 'square') continue;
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

function edit(next, nextSelection = selected, nextBatch = new Set(), preserve = []) {
  redoHistory.length = 0;
  history.push({cells,selected,batch});
  if (history.length > 50) history.shift();
  const copiedPart = copying && next.get(nextSelection);
  orientConnections(next,cells);
  if (copiedPart) next.set(nextSelection,copiedPart);
  for (const part of preserve) next.set(cellKey(part.x,part.y),part);
  batch = nextBatch;
  resetTool();
  cells = next;
  selected = nextSelection;
  copying = false;
  moving = false;
  status.textContent = '';
  save();
}

let activeShape = null;
const palette = [...document.querySelectorAll('[name="maker-shape"]')];
const beamInput = name => document.querySelector('#beam-'+name);


function groupOf(piece) {
  return piece?.beam ? [...cells.values()].filter(item=>item.beam===piece.beam).sort((a,b)=>a.offset-b.offset) : [];
}

function boreSelection() {
  if (batch.size) return [...batch].map(key=>cells.get(key));
  const part=cells.get(selected);
  return part?.beam ? groupOf(part) : part ? [part] : [];
}
get('bore-axis').onchange=event=>{
  const bore=event.target.value;
  if (activeShape) { placementBore=bore; render(); return; }
  const next=new Map(cells);
  const changed=boreSelection().map(p=>({...p,bore,...(p.beam ? {diameter:boreDiameter({bore})} : {})}));
  for (const p of changed) next.set(cellKey(p.x,p.y),p);
  edit(next,selected,batch,changed);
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
  const bore = activeShape ? placementBore : cells.get(selected)?.bore ?? 'vertical';
  return {length,bore,diameter:boreDiameter({bore}),thickness,direction:Number(beamInput('direction').value)};
}
function loadBeam(parts) {
  beamInput('holes').value = parts.length;
  for (const name of ['thickness','direction']) beamInput(name).value = parts[0][name];
  dimensionTab(true);
}
function beamParts(x,y,design,beam) {
  const {length,direction,bore='vertical',thickness} = design;
  const [dx,dy] = steps[direction];
  return Array.from({length},(_,offset) => {
    const first=offset===0, last=offset===length-1;
    return {x:x+dx*offset,y:y+dy*offset,shape:first||last?'two-rounded':'square',
      turn:first?(direction+3)%4:last?(direction+1)%4:0,beam,offset,direction,bore,diameter:boreDiameter({bore}),thickness};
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

function transformed(x,y,source,operation) {
  const pivot = cells.get(source), members = batch.has(source) ? [...batch].map(k=>cells.get(k)) :
    pivot.beam ? groupOf(pivot) : [pivot];
  return members.map(piece=>{
    const dx=piece.x-pivot.x, dy=piece.y-pivot.y;
    const p={...piece,x:x+dx,y:y+dy};
    if (operation==='rotate') {
      p.x=x-dy; p.y=y+dx; p.turn=(piece.turn+1)%4;
      if (piece.beam) p.direction=(piece.direction+1)%4;
    } else if (operation==='mirror') {
      p.x=x-dx;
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
    status.textContent='配置できる空きマスが足りません。';
    return;
  }
  const ids=new Map(), keys=new Set();
  for (const p of pieces) {
    if (duplicate && p.beam) {
      if (!ids.has(p.beam)) ids.set(p.beam,crypto.randomUUID());
      p.beam=ids.get(p.beam);
    }
    const key=cellKey(p.x,p.y);
    keys.add(key); next.set(key,p);
  }
  edit(next,cellKey(x,y),batch.size?keys:new Set(),pieces);
  const group=groupOf(cells.get(selected));
  if (group.length && !batch.size) { loadBeam(group); showBeamOptions(); }
}
function rectangle(a,b) {
  const ax=a%boardSize, ay=Math.floor(a/boardSize), bx=b%boardSize, by=Math.floor(b/boardSize);
  const keys=new Set();
  for (const [key,p] of cells) {
    if (p.x<Math.min(ax,bx)||p.x>Math.max(ax,bx)||p.y<Math.min(ay,by)||p.y>Math.max(ay,by)) continue;
    if (p.beam) for (const member of groupOf(p)) keys.add(cellKey(member.x,member.y));
    else keys.add(key);
  }
  return keys;
}
function usePoint(index) {
  if (tool==='distance' && !cells.has(index)) return;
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
function footprint(x,y,source,gestureStart) {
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
    const group = part.beam ? groupOf(part) : [part];
    const anchor = copying ? group[0] : part;
    pieces = group.map(p=>({...p,x:x+p.x-anchor.x,y:y+p.y-anchor.y}));
    if (!copying) old = group;
  } else if (activeShape==='beam') {
    const design = readBeam(false);
    if (!design) return [];
    pieces = beamParts(x,y,design,true);
  } else if (activeShape) pieces = [{x,y,shape:activeShape,bore:placementBore,turn:0}];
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

function placeBeam(x,y,design,old=[]) {
  if (!design) return;
  const next = new Map(cells);
  for (const part of old) next.delete(cellKey(part.x,part.y));
  for (const part of beamParts(x,y,design,old[0]?.beam || crypto.randomUUID())) {
    const index = cellKey(part.x,part.y);
    if (!inBoard(part.x) || !inBoard(part.y) || next.has(index)) {
      status.textContent = 'ビームを置ける空きマスが足りません。長さか配置方向を変更してください。';
      return;
    }
    next.set(index,part);
  }
  edit(next,cellKey(x,y));
  return true;
}
beamInput('apply').onclick = ()=>{
  const group = groupOf(cells.get(selected));
  if (group.length) placeBeam(group[0].x,group[0].y,readBeam(),group);
};

function movePart(source,index) {
  const piece = cells.get(source);
  if (!piece || source === index) return;
  const x = index % boardSize, y = Math.floor(index / boardSize);
  if (batch.has(source)) return batchEdit(x,y,source,'move');
  const group = groupOf(piece);
  if (group.length) {
    const dx = x-piece.x, dy = y-piece.y;
    if (placeBeam(group[0].x+dx,group[0].y+dy,{...group[0],length:group.length},group)) {
      loadBeam(group);
      showBeamOptions();
    }
    return;
  }
  if (cells.has(index)) {
    status.textContent = '移動先の空きマスを選んでください。';
    return;
  }
  const next = new Map(cells);
  next.delete(source);
  next.set(index,{...piece,x,y});
  edit(next,index);
}

function selectCell(index) {
  focusCell = index;
  const x = index % boardSize, y = Math.floor(index / boardSize);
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
    } else edit(new Map(cells).set(index,{...part,x,y}),index);
  } else if (moving) {
    movePart(selected,index);
  } else if (cells.has(index)) {
    if (!batch.has(index)) batch=new Set();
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
    edit(new Map(cells).set(index,{x,y,shape:activeShape,bore:placementBore,turn:0}),index);
  }
}

grid.addEventListener('keydown', event => {
  const index = Number(event.target.dataset.cell);
  const x = index % boardSize, y = Math.floor(index / boardSize);
  const delta = {ArrowLeft:x>0?-1:0,ArrowRight:x<boardSize-1?1:0,ArrowUp:y>0?-boardSize:0,ArrowDown:y<boardSize-1?boardSize:0};
  if (Object.hasOwn(delta,event.key)) {
    event.preventDefault();
    focusCell = index + delta[event.key];
    render();
    buttons[focusCell].focus();
  }
});
get('change').onclick = () => edit(new Map(cells).set(selected,{...cells.get(selected),shape:activeShape}));
get('rotate').onclick = () => {
  if (batch.size) return batchEdit(selected%boardSize,Math.floor(selected/boardSize),selected,'rotate');
  const piece = cells.get(selected);
  const group = groupOf(piece);
  if (group.length) {
    const direction = (piece.direction+1)%4;
    placeBeam(group[0].x,group[0].y,{...piece,length:group.length,direction},group);
    if (cells.get(selected)?.direction === direction) beamInput('direction').value = direction;
    return;
  }
  edit(new Map(cells).set(selected,{...piece,turn:(piece.turn+1)%4}));
};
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
get('clear').onclick = () => edit(new Map(),null);
function restoreEdit(from,to) {
  if (!from.length) return;
  to.push({cells,selected,batch});
  ({cells,selected,batch} = from.pop());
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

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
  if (document.querySelector('dialog[open]') || event.target.closest('input, textarea, select, [contenteditable]')) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && !(key === 'y' && event.ctrlKey && !event.shiftKey)) return;
  event.preventDefault();
  if (!event.repeat) get(key === 'y' || event.shiftKey ? 'redo' : 'undo').click();
});

for (const name of ['endpoints','range','distance','mirror']) get(name).onclick=()=>toggleTool(name);
get('save-project').onclick=()=>{
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([serializeProject(cells)],{type:'application/json'}));
  link.download='Technic-Studio-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),10000);
};
get('open-project').onclick=()=>get('project-file').click();
get('project-file').onchange=async event=>{
  const input=event.target, file=input.files[0], original=cells;
  input.value='';
  if (!file) return;
  try {
    if (file.size>1024*1024) throw Error('Project too large');
    const next=parseProject(await file.text());
    if (original!==cells) { status.textContent='編集中のため、もう一度読み込んでください。'; return; }
    activeShape=null;
    edit(next,null,new Set(),[...next.values()]);
  } catch { status.textContent='編集用ファイルを読み込めませんでした。'; }
};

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

download.onclick = async () => {
  const layout = cells;
  const filenames = new Set([...layout.values()].map(modelFile));
  if (insideCorners(layout).length) filenames.add(filletFile);
  exporting = download.disabled = true;
  status.textContent = '組み立てた形状を計算中…';
  try {
    const files = await Promise.all([...filenames].map(async filename => [filename,await loadTechnicSTL(filename)]));
    const {buffer,componentCount,components} = await buildAssembly(layout,new Map(files));
    if (layout !== cells || (componentCount > 1 && !await confirmSeparateParts(componentCount,components))) {
      status.textContent = '';
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer],{type:'model/stl'}));
    link.download = `Tileform_Technic_Assembly_v${document.documentElement.dataset.serviceVersion}.stl`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href),10000);
    status.textContent = '組み立てたパーツのダウンロードを開始しました。';
  } catch (error) {
    console.error(error);
    status.textContent = '組み立てたパーツを出力できませんでした。再試行してください。';
  } finally {
    exporting = false;
    download.disabled = !cells.size;
  }
};
render();

// Keep grid editing available while the 3D renderer starts.
import('./assembly-view.js?v=10').then(({createView}) => {
  view = createView(document.querySelector('#maker-view'),selectCell,movePart,()=>!tool && !activeShape && !copying,footprint,()=>Boolean(activeShape || copying || tool==='mirror'),()=>prompts[tool] ? tool : '',()=>start);
  refreshView = () => view.update(cells,selected,batch,start);
  refreshView();
}).catch(() => {
  document.querySelector('#maker-view-status').textContent = '3Dビューを開始できませんでした。';
});
