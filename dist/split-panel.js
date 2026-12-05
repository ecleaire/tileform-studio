import {maxTileSize, tileSpan} from './core.js?v=1.9.12';
import {wholeTile, splitTile, groupPieces, getPlateFit, suggestPlateSplit} from './split.js?v=1.9.12';
import {tr} from './language.js?v=1.9.12';
import {readSplitLayout, writeSplitLayout} from './settings.js?v=1.9.12';

export function setupSplitPanel({getSize, download, onPreview}) {
  const panel = document.querySelector('#split-panel');
  const get = id => panel.querySelector('#split-' + id);
  const map = get('map'), select = get('piece'), across = get('across'), down = get('down');
  const confirm = get('confirm'), undo = get('undo'), modes = get('mode');
  const clearDraft = get('clear'), message = get('message'), axisSelect = get('axis');
  const restart = get('restart');
  const goToPrint = get('go-to-print');
  const output = document.querySelector('#split-output');
  const printHeading = output.querySelector('#split-output-heading');
  const fitPlate = get('fit-plate');
  const steppers = [...get('counts').querySelectorAll('[data-count]')];
  const candidates = [...get('suggestions').querySelectorAll('[data-split-counts]')];
  let size, capacity, pieces, selected = 0, boundary, locked = true;
  let method = 'suggestions';
  const history = [];

  const dimensions = ({cols, rows}) => cols + ' × ' + rows;
  const physicalSize = (piece) =>
    tileSpan(piece.cols, size.modelVersion) + ' × ' + tileSpan(piece.rows, size.modelVersion) + ' mm';
  const describe = (piece) => dimensions(piece) + ' · ' + physicalSize(piece);
  const fitText = {fits:'造形範囲内', rotated:'90°回転で範囲内', outside:'造形範囲外'};
  function resultRow(group) {
    const row = document.createElement('li');
    const details = document.createElement('div');
    details.className = 'split-measurements';
    const size = document.createElement('strong');
    size.className = 'split-result-size';
    size.textContent = dimensions(group);
    const millimeters = document.createElement('span');
    millimeters.className = 'split-result-mm';
    millimeters.textContent = physicalSize(group);
    const quantity = document.createElement('span');
    quantity.className = 'split-result-quantity';
    quantity.textContent = tr('印刷数') + ' ' + group.count;
    details.append(size, ' ', millimeters);
    const meta = document.createElement('div');
    meta.className = 'split-result-meta';
    meta.append(details, ' ', quantity);
    const status = document.createElement('span');
    status.className = 'split-fit-status';
    status.dataset.fit = getPlateFit(group, capacity);
    status.textContent = tr(fitText[status.dataset.fit]);
    row.append(meta, ' ', status);
    return row;
  }
  const button = (label, onClick) => {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.onclick = onClick;
    return element;
  };
  function proposal() {
    if (method !== 'boundary') return splitTile(pieces, select.value, across.valueAsNumber, down.valueAsNumber);
    if (!boundary) return null;
    return splitTile(pieces, select.value, get('axis').value === 'x' ? [boundary] : 1,
      get('axis').value === 'y' ? [boundary] : 1);
  }
  function render(fromSync = false) {
    const piece = pieces[selected];
    const byBoundary = method === 'boundary';
    const canSplit = piece.cols >= 4 || piece.rows >= 4;
    const needsDirection = axisSelect.value === 'x' ? piece.cols < 4 : piece.rows < 4;
    if (canSplit && needsDirection) axisSelect.value = axisSelect.value === 'x' ? 'y' : 'x';
    axisSelect.options[0].disabled = piece.cols < 4;
    axisSelect.options[1].disabled = piece.rows < 4;
    get('method').hidden = !canSplit;
    get('too-small').hidden = canSplit;
    const selection = pieces.length === 1 ? tr('タイル全体') : tr('選択中のピース') + ' ' + (selected + 1);
    get('selected-size').textContent = selection + ' · ' + describe(piece);
    get('picker').hidden = pieces.length === 1;
    get('summary-count').hidden = pieces.length < 2;
    get('summary-count').textContent = pieces.length + ' ピース';
    get('count-editor').hidden = method !== 'counts';
    get('manual').hidden = !byBoundary;
    const mapSlot = get(byBoundary && canSplit ? 'cut-map' : 'overview');
    if (map.parentElement !== mapSlot) mapSlot.append(map);
    get('fieldset').disabled = locked;
    across.max = Math.floor(piece.cols / 2);
    down.max = Math.floor(piece.rows / 2);
    get('count-limits').textContent = tr('分割数の上限') + ' ' + across.max + ' × ' + down.max;
    const recommendation = suggestPlateSplit(piece, capacity);
    fitPlate.hidden = !recommendation;
    fitPlate.dataset.splitCounts = recommendation ? recommendation.across + ',' + recommendation.down : '';
    get('plate-message').hidden = method !== 'suggestions' || Boolean(recommendation) || getPlateFit(piece, capacity) !== 'outside';
    for (const candidate of [fitPlate, ...candidates]) {
      const [width, height] = candidate.dataset.splitCounts.split(',').map(Number);
      const planned = splitTile([piece], 0, width, height);
      candidate.disabled = !planned;
      candidate.hidden = candidate.disabled;
      candidate.querySelector('.split-candidate-size').textContent = planned
        ? groupPieces(planned).map(item => dimensions(item) + ' ' + tr('マス') + ' · ' + item.count + ' ' + tr('個')).join(' / ')
        : '';
    }
    get('suggestions').hidden = method !== 'suggestions';
    for (const button of modes.children) button.setAttribute('aria-pressed', String(button.dataset.method === method));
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
        map.querySelectorAll('.split-piece')[index].focus({preventScroll:true});
      });
      tile.className = 'split-piece';
      tile.setAttribute('aria-label', tr('ピース') + ' ' + (index + 1) + ' · ' + describe(item));
      tile.setAttribute('aria-pressed', String(selected === index));
      tile.style.gridArea = (item.y + 1) + ' / ' + (item.x + 1) + ' / span ' + item.rows + ' / span ' + item.cols;
      map.append(tile);
    });
    if (byBoundary) {
      const axis = axisSelect.value;
      const length = axis === 'x' ? piece.cols : piece.rows;
      get('boundary-hint').textContent = tr(axis === 'x' ? '左から数えた境界を図か番号で選びます。' : '上から数えた境界を図か番号で選びます。');
      const controls = get('boundaries');
      controls.replaceChildren();
      for (let offset = 2; offset <= length - 2; offset++) {
        const choose = () => {
          boundary = offset;
          message.textContent = '';
          for (const target of controls.children) target.setAttribute('aria-pressed', String(Number(target.dataset.offset) === offset));
          for (const target of map.querySelectorAll('.split-boundary')) target.classList.toggle('selected', Number(target.dataset.offset) === offset);
          updateProposal();
        };
        const cut = button(String(offset), choose);
        cut.dataset.offset = offset;
        cut.setAttribute('aria-label', tr('マス境界') + ' ' + offset);
        cut.setAttribute('aria-pressed', String(offset === boundary));
        controls.append(cut);
        const line = button('', choose);
        line.dataset.offset = offset;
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
    restart.hidden = pieces.length === 1;
    get('history-actions').hidden = !history.length && pieces.length === 1;
    output.hidden = goToPrint.hidden = pieces.length === 1;
    output.querySelector('#split-total').textContent = pieces.reduce((sum, item) => sum + item.cols * item.rows, 0) + ' ' + tr('マス');
    output.querySelector('#split-print-plate').textContent = tr('設定中の造形範囲') + ' ' + size.plateWidth + ' × ' + size.plateDepth + ' mm';
    output.querySelector('#split-files').replaceChildren(...groupPieces(pieces).map(group => {
      const row = resultRow(group);
      row.dataset.size = group.cols + ',' + group.rows;
      row.dataset.count = group.count;
      const exportButton = button(tr('STLをダウンロード'), () => download(group));
      exportButton.disabled = locked;
      row.append(exportButton);
      return row;
    }));
  }
  function updateProposal(fromSync = false) {
    const pending = proposal();
    const byBoundary = method === 'boundary';
    const hasDraft = byBoundary ? boundary !== undefined : across.value !== '1' || down.value !== '1';
    const invalid = !byBoundary && (!across.validity.valid || !down.validity.valid || across.value === '' || down.value === '');
    for (const input of [across, down]) input.setAttribute('aria-invalid', String(!byBoundary && (!input.value || !input.validity.valid)));
    for (const stepper of steppers) {
      const input = get(stepper.dataset.count);
      const limit = Number(stepper.dataset.step) < 0 ? Number(input.min) : Number(input.max);
      stepper.disabled = input.valueAsNumber === limit;
    }
    for (const candidate of [fitPlate, ...candidates]) candidate.setAttribute('aria-pressed', String(!byBoundary && candidate.dataset.splitCounts === across.value + ',' + down.value));
    get('result').hidden = !hasDraft;
    const results = get('preview');
    results.replaceChildren();
    if (pending) {
      for (const group of groupPieces(pending)) {
        results.append(resultRow(group));
      }
    } else if (hasDraft) {
      const row = document.createElement('li');
      row.textContent = tr(invalid ? '分割数は上限内の整数を入力してください。' : '有効な分割を指定してください。');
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
    message.textContent = '';
    selected = index;
    across.value = down.value = 1;
    boundary = undefined;
    render();
  }
  select.onchange = () => {
    const index = Number(select.value);
    if (Number.isInteger(index) && index >= 0 && index < pieces.length) selectPiece(index);
  };
  modes.onclick = event => {
    const button = event.target.closest('[data-method]');
    if (!button || button.dataset.method === method || locked) return;
    method = button.dataset.method;
    across.value = down.value = 1;
    boundary = undefined;
    message.textContent = '';
    render();
  };
  axisSelect.onchange = () => { boundary = undefined; message.textContent = ''; render(); };
  across.oninput = down.oninput = () => { message.textContent = ''; updateProposal(); };
  goToPrint.onclick = () => {
    if (output.hidden) return;
    printHeading.focus({preventScroll:true});
    printHeading.scrollIntoView({block:'start'});
  };
  for (const stepper of steppers) {
    stepper.onclick = () => {
      if (locked) return;
      const input = get(stepper.dataset.count);
      const delta = Number(stepper.dataset.step);
      const current = Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 1;
      const next = delta > 0 ? Math.floor(current) + 1 : Math.ceil(current) - 1;
      input.value = Math.max(Number(input.min), Math.min(Number(input.max), next));
      message.textContent = '';
      updateProposal();
      if (stepper.disabled && document.activeElement === stepper) input.focus({preventScroll:true});
    };
  }
  get('suggestions').onclick = (event) => {
    const candidate = event.target.closest('[data-split-counts]');
    if (!candidate) return;
    message.textContent = '';
    [across.value, down.value] = candidate.dataset.splitCounts.split(',');
    render();
  };
  clearDraft.onclick = () => {
    across.value = down.value = 1;
    boundary = undefined;
    render();
    modes.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    message.textContent = '分割案を消しました。';
  };
  confirm.onclick = () => {
    const result = proposal();
    if (!result || locked) return;
    history.push({pieces, selected, method});
    pieces = result;
    saveLayout();
    selectPiece(selected);
    undo.focus({preventScroll:true});
    message.textContent = '分割を確定しました。';
  };
  restart.onclick = () => {
    if (pieces.length < 2 || locked) return;
    history.push({pieces, selected, method});
    pieces = [wholeTile(size.cols, size.rows)];
    saveLayout();
    method = 'suggestions';
    selectPiece(0);
    undo.focus({preventScroll:true});
    message.textContent = 'タイル全体に戻しました。「1つ戻す」で分割を復元できます。';
  };
  undo.onclick = () => {
    if (!history.length || locked) return;
    const previous = history.pop();
    pieces = previous.pieces;
    saveLayout();
    method = previous.method;
    selectPiece(previous.selected);
    (undo.disabled ? modes.querySelector('[aria-pressed="true"]') : undo).focus({preventScroll:true});
    message.textContent = '直前の操作を取り消しました。';
  };
  function saveLayout(){
    try{writeSplitLayout(localStorage,size,pieces);}catch{}
  }
  function sync(disabled, reset = false) {
    const next = getSize();
    if (reset || !size || size.cols !== next.cols || size.rows !== next.rows) {
      let restored = null;
      if (!size && !reset) {
        try{restored = readSplitLayout(localStorage,next);}catch{}
      }
      size = next;
      pieces = restored || [wholeTile(size.cols, size.rows)];
      if (reset || !restored) saveLayout();
      history.length = 0;
      selected = 0;
      method = 'suggestions';
      across.value = down.value = 1;
      boundary = undefined;
      message.textContent = restored ? '保存した分割を復元しました。' : '';
    }
    size = next;
    capacity = maxTileSize(size.plateWidth, size.plateDepth, size.modelVersion);
    locked = disabled;
    render(true);
  }
  return sync;
}
