import {browserSettings} from '../settings.js?v=1.9.14-beta.1';
import {loadTechnicSTL, presets} from './technic-assets.js';
import {boardSize, buildAssembly, cellKey, filletFile, insideCorners} from './assembly-solid.js?v=5';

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
let copying = false, view;
let refreshView = () => {};

try {
  const record = JSON.parse(storage.getItem(key));
  const legacy = Array.isArray(record);
  const saved = legacy ? record : record?.pieces;
  if (Array.isArray(saved) && saved.length <= boardSize ** 2 && saved.every(piece => inBoard(piece?.x)
    && inBoard(piece.y) && presets.has(piece.shape) && [0,1,2,3].includes(piece.turn))) {
    cells = fromPieces(saved);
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
  view.showGhost(footprint(index%boardSize,Math.floor(index/boardSize)));
}
grid.addEventListener('pointerover',gridPreview);
grid.addEventListener('focusin',gridPreview);
grid.addEventListener('pointerleave',()=>view?.clearGhost());
grid.addEventListener('focusout',()=>view?.clearGhost());

function render() {
  refreshView();
  for (const button of palette) button.setAttribute('aria-pressed',String(activeShape===button.value));
  get('copy').setAttribute('aria-pressed',String(copying));
  get('mode').textContent = copying ? '複製モード' : activeShape ? '追加モード' : '移動モード';
  showBeamOptions();
  for (const button of buttons) {
    const index = Number(button.dataset.cell), piece = cells.get(index);
    const x = index % boardSize, y = Math.floor(index / boardSize);
    const marker = button.firstElementChild;
    button.tabIndex = index === focusCell ? 0 : -1;
    const selectedBeam = cells.get(selected)?.beam;
    button.setAttribute('aria-pressed', String(index === selected || Boolean(selectedBeam && piece?.beam === selectedBeam)));
    const label = `列 ${x+1} · 行 ${y+1}`;
    button.setAttribute('aria-label', piece ? label + ' · ' + shapeNames[piece.shape] : label);
    marker.hidden = !piece;
    marker.dataset.shape = piece?.shape ?? '';
    marker.style.transform = `rotate(${(piece?.turn ?? 0)*90}deg)`;
  }
  for (const id of ['change','rotate','move','copy','delete']) get(id).disabled = !cells.has(selected);
  get('change').disabled = !activeShape || !cells.has(selected) || activeShape==='beam' || Boolean(cells.get(selected)?.beam);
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
    if (piece.beam || piece.shape === 'square') continue;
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

function edit(next, nextSelection = selected) {
  redoHistory.length = 0;
  history.push({cells,selected});
  if (history.length > 50) history.shift();
  const copiedPart = copying && next.get(nextSelection);
  orientConnections(next,cells);
  if (copiedPart) next.set(nextSelection,copiedPart);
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
const steps = [[1,0],[0,1],[-1,0],[0,-1]];

function groupOf(piece) {
  return piece?.beam ? [...cells.values()].filter(item=>item.beam===piece.beam).sort((a,b)=>a.offset-b.offset) : [];
}

function dimensionTab(length) {
  for (const [id,active] of [['length',length],['direction',!length]]) {
    document.getElementById(id+'-panel').hidden = !active;
    document.getElementById(id+'-tab').setAttribute('aria-selected',String(active));
  }
}
document.querySelector('#length-tab').onclick = () => dimensionTab(true);
document.querySelector('#direction-tab').onclick = () => dimensionTab(false);

function showBeamOptions() {
  const enabled = activeShape==='beam' || (!activeShape && Boolean(cells.get(selected)?.beam));
  beamInput('options').hidden = !enabled;
  beamInput('apply').hidden = !enabled || !cells.get(selected)?.beam;
  const count = beamInput('holes');
  beamInput('length').textContent = count.validity.valid ? ((count.valueAsNumber-1)*8+7.8)+' mm' : '';
}
beamInput('holes').oninput = showBeamOptions;
palette.forEach(button=>button.onclick=()=>{
  activeShape = activeShape===button.value ? null : button.value;
  if (!activeShape || activeShape === 'beam') selected = null;
  copying = false;
  moving = false;
  dimensionTab(true);
  status.textContent = '';
  render();
});
function readBeam(report = true) {
  const inputs = ['holes','diameter','thickness'].map(beamInput);
  const invalid = inputs.find(input => !input.validity.valid);
  if (invalid) {
    if (!report) return null;
    dimensionTab(true);
    if (invalid.closest('details')) beamInput('advanced').open = true;
    invalid.focus();
    invalid.reportValidity();
    return null;
  }
  const [length,diameter,thickness] = inputs.map(input=>input.valueAsNumber);
  return {length,diameter,thickness,direction:Number(beamInput('direction').value)};
}
function loadBeam(parts) {
  beamInput('holes').value = parts.length;
  for (const name of ['diameter','thickness','direction']) beamInput(name).value = parts[0][name];
  dimensionTab(true);
}
function beamParts(x,y,design,beam) {
  const {length,direction,diameter,thickness} = design;
  const [dx,dy] = steps[direction];
  return Array.from({length},(_,offset) => {
    const first=offset===0, last=offset===length-1;
    return {x:x+dx*offset,y:y+dy*offset,shape:first||last?'two-rounded':'square',
      turn:first?(direction+3)%4:last?(direction+1)%4:0,beam,offset,direction,diameter,thickness};
  });
}

function footprint(x,y,source) {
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
  } else if (activeShape) pieces = [{x,y,shape:activeShape,turn:0}];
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
    edit(new Map(cells).set(index,{x,y,shape:activeShape,turn:0}),index);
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
  activeShape = null;
  moving = false;
  copying = !copying;
  status.textContent = copying ? 'コピー先の空きマスを選んでください。' : '';
  render();
};
get('move').onclick = () => {
  copying = false;
  activeShape = null;
  moving = !moving;
  status.textContent = moving ? '移動先の空きマスを選んでください。' : '';
  render();
};
get('delete').onclick = () => {
  const next = new Map(cells);
  for (const part of groupOf(cells.get(selected))) next.delete(cellKey(part.x,part.y));
  next.delete(selected);
  edit(next,null);
};
get('l').onclick = () => edit(fromPieces(example),null);
get('line').onclick = () => edit(fromPieces(line),null);
get('clear').onclick = () => edit(new Map(),null);
function restoreEdit(from,to) {
  if (!from.length) return;
  to.push({cells,selected});
  ({cells,selected} = from.pop());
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
  const filenames = new Set([...layout.values()].map(piece => presets.get(piece.shape)));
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
import('./assembly-view.js?v=8').then(({createView}) => {
  view = createView(document.querySelector('#maker-view'),selectCell,movePart,()=>!activeShape && !copying,footprint,()=>Boolean(activeShape || copying));
  refreshView = () => view.update(cells,selected);
  refreshView();
}).catch(() => {
  document.querySelector('#maker-view-status').textContent = '3Dビューを開始できませんでした。';
});
