import {tileSpan} from './core.js?v=1.9.2';
import {wholeTile, splitTile, groupPieces} from './split.js?v=1.9.2';
import {tr} from './language.js?v=1.9.2';

export function setupSplitPanel({getSize, download, onPreview}) {
  const panel = document.querySelector('#split-panel');
  const get = id => panel.querySelector('#split-' + id);
  const map = get('map'), select = get('piece'), across = get('across'), down = get('down');
  const confirm = get('confirm'), undo = get('undo'), mode = get('mode');
  let size, pieces, selected = 0, boundary, locked = true;
  const history = [];

  const dimensions = ({cols, rows}) => cols + ' × ' + rows;
  const describe = (piece) => dimensions(piece) + ' · ' +
    tileSpan(piece.cols, size.modelVersion) + ' × ' + tileSpan(piece.rows, size.modelVersion) + ' mm';
  const button = (label, onClick) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.onclick = onClick;
    return element;
  };
  function proposal() {
    if (mode.value !== 'boundary') return splitTile(pieces, select.value, across.valueAsNumber, down.valueAsNumber);
    if (!boundary) return null;
    return splitTile(pieces, select.value, get('axis').value === 'x' ? [boundary] : 1,
      get('axis').value === 'y' ? [boundary] : 1);
  }
  function render(fromSync = false) {
    const piece = pieces[selected];
    const byBoundary = mode.value === 'boundary';
    get('counts').hidden = byBoundary;
    get('manual').hidden = !byBoundary;
    get('fieldset').disabled = locked;
    across.max = Math.floor(piece.cols / 2);
    down.max = Math.floor(piece.rows / 2);
    for (const candidate of get('suggestions').querySelectorAll('button')) {
      const [width, height] = candidate.dataset.splitCounts.split(',').map(Number);
      candidate.disabled = width > Number(across.max) || height > Number(down.max);
    }
    select.replaceChildren(...pieces.map((item, index) =>
      new Option((index + 1) + ' · ' + dimensions(item), index, false, selected === index)));
    map.style.gridTemplateColumns = 'repeat(' + size.cols + ', minmax(0, 1fr))';
    map.style.gridTemplateRows = 'repeat(' + size.rows + ', minmax(0, 1fr))';
    map.style.aspectRatio = size.cols + ' / ' + size.rows;
    map.style.backgroundSize = (100 / size.cols) + '% ' + (100 / size.rows) + '%';
    map.replaceChildren();
    pieces.forEach((item, index) => {
      const tile = button(String(index + 1), () => {
        selectPiece(index);
        map.querySelectorAll('.split-piece')[index].focus();
      });
      tile.className = 'split-piece';
      tile.setAttribute('aria-label', tr('ピース') + ' ' + (index + 1) + ' · ' + describe(item));
      tile.setAttribute('aria-pressed', String(selected === index));
      tile.style.gridArea = (item.y + 1) + ' / ' + (item.x + 1) + ' / span ' + item.rows + ' / span ' + item.cols;
      map.append(tile);
    });
    if (byBoundary) {
      const axis = get('axis').value;
      const length = axis === 'x' ? piece.cols : piece.rows;
      const controls = get('boundaries');
      controls.replaceChildren();
      for (let offset = 2; offset <= length - 2; offset++) {
        const choose = () => { boundary = offset; render(); get('boundaries').querySelector('[aria-pressed="true"]').focus(); };
        const cut = button(String(offset), choose);
        cut.setAttribute('aria-label', tr('マス境界') + ' ' + offset);
        cut.setAttribute('aria-pressed', String(offset === boundary));
        controls.append(cut);
        const line = button('', choose);
        line.tabIndex = -1;
        line.setAttribute('aria-label', tr('マス境界') + ' ' + offset);
        line.className = 'split-boundary ' + axis;
        line.classList.toggle('selected', offset === boundary);
        line.style.gridArea = axis === 'x'
          ? (piece.y + 1) + ' / ' + (piece.x + offset) + ' / span ' + piece.rows + ' / span 2'
          : (piece.y + offset) + ' / ' + (piece.x + 1) + ' / span 2 / span ' + piece.cols;
        map.append(line);
      }
      if (!controls.childElementCount) controls.textContent = tr('この方向では分割できません。');
    }
    updateProposal(fromSync);
    undo.disabled = !history.length;
    get('output').hidden = !history.length;
    get('total').textContent = pieces.reduce((sum, item) => sum + item.cols * item.rows, 0) + ' ' + tr('マス');
    get('files').replaceChildren(...groupPieces(pieces).map(group => {
      const row = document.createElement('li');
      row.dataset.size = group.cols + ',' + group.rows;
      row.dataset.count = group.count;
      row.append(describe(group) + ' · ' + tr('印刷数') + ' ' + group.count);
      const exportButton = button(tr('STLをダウンロード'), () => download(group));
      exportButton.disabled = locked;
      row.append(exportButton);
      return row;
    }));
  }
  function updateProposal(fromSync = false) {
    const pending = proposal();
    const results = get('preview');
    results.replaceChildren();
    if (pending) {
      for (const group of groupPieces(pending)) {
        const row = document.createElement('li');
        row.textContent = describe(group) + ' · ' + tr('印刷数') + ' ' + group.count;
        results.append(row);
      }
    } else {
      const row = document.createElement('li');
      row.textContent = tr('有効な分割を指定してください。');
      results.append(row);
    }
    confirm.disabled = !pending;
    updatePreview(pending, fromSync);
  }
  function updatePreview(pending, fromSync = false) {
    onPreview({
      pieces,
      pending: panel.open ? pending : null,
      selected: panel.open && (pieces.length > 1 || pending) ? pieces[selected] : null
    }, fromSync);
  }
  panel.addEventListener('toggle', () => updatePreview(proposal()));
  function selectPiece(index) {
    selected = index;
    across.value = down.value = 1;
    boundary = undefined;
    render();
  }
  select.onchange = () => {
    const index = Number(select.value);
    if (Number.isInteger(index) && index >= 0 && index < pieces.length) selectPiece(index);
  };
  mode.onchange = () => { boundary = undefined; render(); };
  get('axis').onchange = () => { boundary = undefined; render(); };
  across.oninput = down.oninput = () => updateProposal();
  get('suggestions').onclick = (event) => {
    const candidate = event.target.closest('[data-split-counts]');
    if (!candidate) return;
    [across.value, down.value] = candidate.dataset.splitCounts.split(',');
    mode.value = 'counts';
    render();
  };
  confirm.onclick = () => {
    const result = proposal();
    if (!result || locked) return;
    history.push({pieces, selected});
    pieces = result;
    selectPiece(selected);
    (confirm.disabled ? undo : confirm).focus();
  };
  undo.onclick = () => {
    if (!history.length || locked) return;
    const previous = history.pop();
    pieces = previous.pieces;
    selectPiece(previous.selected);
    (undo.disabled ? select : undo).focus();
  };
  function sync(disabled, reset = false) {
    const next = getSize();
    if (reset || !size || size.cols !== next.cols || size.rows !== next.rows) {
      size = next;
      pieces = [wholeTile(size.cols, size.rows)];
      history.length = 0;
      selected = 0;
      across.value = down.value = 1;
      boundary = undefined;
    }
    size = next;
    locked = disabled;
    render(true);
  }
  return sync;
}
