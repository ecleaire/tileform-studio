import {browserSettings} from '../settings.js?v=1.9.14-beta.1';
import {loadTechnicSTL, presets} from './technic-assets.js';
import {boardSize, buildAssembly, cellKey, filletFile, insideCorners} from './assembly-solid.js';

const storage = browserSettings(true);
const key = 'tileform.assembly.v1';
const get = id => document.querySelector('#maker-' + id);
const grid = get('grid'), shape = get('shape'), status = get('status'), download = get('export');
const example = [
  {x:3,y:3,shape:'two-rounded',turn:0},
  {x:3,y:4,shape:'one-rounded',turn:3},
  {x:4,y:4,shape:'square',turn:0},
  {x:5,y:4,shape:'two-rounded',turn:1}
];
const line = [
  {x:2,y:4,shape:'two-rounded',turn:3},
  {x:3,y:4,shape:'square',turn:0},
  {x:4,y:4,shape:'square',turn:0},
  {x:5,y:4,shape:'two-rounded',turn:1}
];
const fromPieces = pieces => new Map(pieces.map(piece => [cellKey(piece.x, piece.y),piece]));
const shapeNames = {square:'1L 角型','one-rounded':'1L 片端丸型','two-rounded':'1L 両端丸型'};
const inBoard = value => Number.isInteger(value) && value >= 0 && value < boardSize;
let cells = fromPieces(example), selected = null, moving = false, exporting = false, focusCell = cellKey(4,4);
const history = [];

try {
  const saved = JSON.parse(storage.getItem(key));
  if (Array.isArray(saved) && saved.length <= boardSize ** 2 && saved.every(piece => inBoard(piece?.x)
    && inBoard(piece.y) && presets.has(piece.shape) && [0,1,2,3].includes(piece.turn))) cells = fromPieces(saved);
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

function render() {
  for (const button of buttons) {
    const index = Number(button.dataset.cell), piece = cells.get(index);
    const x = index % boardSize, y = Math.floor(index / boardSize);
    const marker = button.firstElementChild;
    button.tabIndex = index === focusCell ? 0 : -1;
    button.setAttribute('aria-pressed', String(index === selected));
    const label = `列 ${x+1} · 行 ${y+1}`;
    button.setAttribute('aria-label', piece ? label + ' · ' + shapeNames[piece.shape] : label);
    marker.hidden = !piece;
    marker.dataset.shape = piece?.shape ?? '';
    marker.style.transform = `rotate(${(piece?.turn ?? 0)*90}deg)`;
  }
  grid.querySelectorAll('.maker-fillet').forEach(element => element.remove());
  for (const {x,y,turn} of insideCorners(cells)) {
    const marker = document.createElement('span');
    marker.className = 'maker-fillet';
    marker.style.left = x*100/boardSize + '%';
    marker.style.top = y*100/boardSize + '%';
    marker.style.setProperty('--turn',turn*90 + 'deg');
    marker.setAttribute('aria-hidden','true');
    grid.append(marker);
  }
  for (const id of ['change','rotate','move','delete']) get(id).disabled = !cells.has(selected);
  get('move').setAttribute('aria-pressed',String(moving));
  get('undo').disabled = !history.length;
  get('clear').disabled = !cells.size;
  download.disabled = exporting || !cells.size;
}

function save() {
  try { storage.setItem(key,JSON.stringify([...cells.values()])); } catch {}
  render();
}

function edit(next, nextSelection = selected) {
  history.push({cells,selected});
  if (history.length > 50) history.shift();
  cells = next;
  selected = nextSelection;
  moving = false;
  status.textContent = '';
  save();
}

function selectCell(index) {
  focusCell = index;
  const x = index % boardSize, y = Math.floor(index / boardSize);
  if (moving) {
    if (cells.has(index)) {
      status.textContent = '移動先の空きマスを選んでください。';
      render();
      return;
    }
    const next = new Map(cells);
    next.set(index,{...next.get(selected),x,y});
    next.delete(selected);
    edit(next,index);
  } else if (cells.has(index)) {
    selected = index;
    status.textContent = '';
    render();
  } else {
    edit(new Map(cells).set(index,{x,y,shape:shape.value,turn:0}),index);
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
get('change').onclick = () => edit(new Map(cells).set(selected,{...cells.get(selected),shape:shape.value}));
get('rotate').onclick = () => {
  const piece = cells.get(selected);
  edit(new Map(cells).set(selected,{...piece,turn:(piece.turn+1)%4}));
};
get('move').onclick = () => {
  moving = !moving;
  status.textContent = moving ? '移動先の空きマスを選んでください。' : '';
  render();
};
get('delete').onclick = () => {
  const next = new Map(cells);
  next.delete(selected);
  edit(next,null);
};
get('l').onclick = () => edit(fromPieces(example),null);
get('line').onclick = () => edit(fromPieces(line),null);
get('clear').onclick = () => edit(new Map(),null);
get('undo').onclick = () => {
  ({cells,selected} = history.pop());
  moving = false;
  status.textContent = '';
  save();
};

download.onclick = async () => {
  const layout = cells;
  const filenames = new Set([...layout.values()].map(piece => presets.get(piece.shape)));
  if (insideCorners(layout).length) filenames.add(filletFile);
  exporting = download.disabled = true;
  status.textContent = '組み立てた形状を計算中…';
  try {
    const files = await Promise.all([...filenames].map(async filename => [filename,await loadTechnicSTL(filename)]));
    const buffer = await buildAssembly(layout,new Map(files));
    if (!buffer) {
      status.textContent = 'パーツの向きと位置を調整し、ひとつにつながるように配置してください。';
      return;
    }
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([buffer],{type:'model/stl'}));
    link.download = 'Tileform_Technic_Assembly.stl';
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
