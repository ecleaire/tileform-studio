export const wholeTile = (cols, rows) => ({x:0, y:0, cols, rows});

export function getPlateFit({cols, rows}, capacity) {
  if (cols <= capacity.cols && rows <= capacity.rows) return 'fits';
  if (cols <= capacity.rows && rows <= capacity.cols) return 'rotated';
  return 'outside';
}

export function suggestPlateSplit(piece, capacity) {
  if (getPlateFit(piece, capacity) !== 'outside') return null;
  let best = null;
  for (const [maxCols, maxRows] of [[capacity.cols, capacity.rows], [capacity.rows, capacity.cols]]) {
    if (maxCols < 2 || maxRows < 2) continue;
    const across = Math.ceil(piece.cols / maxCols), down = Math.ceil(piece.rows / maxRows);
    if (across > Math.floor(piece.cols / 2) || down > Math.floor(piece.rows / 2)) continue;
    if (!best || across * down < best.across * best.down) best = {across, down};
  }
  return best;
}

function axisSegments(length, division) {
  if (Array.isArray(division)) {
    const [boundary] = division;
    if (division.length !== 1 || !Number.isInteger(boundary) || boundary < 2 || boundary > length - 2) return null;
    return [boundary, length - boundary];
  }
  if (!Number.isInteger(division) || division < 1 || division > Math.floor(length / 2)) return null;
  const base = Math.floor(length / division);
  return Array.from({length:division}, (_, index) => base + Number(index < length % division));
}

export function splitTile(pieces, selection, across, down) {
  if (typeof selection === 'string' && /^\d+$/.test(selection)) selection = Number(selection);
  if (!Number.isInteger(selection) || selection < 0 || selection >= pieces.length) return null;
  const piece = pieces[selection];
  const widths = axisSegments(piece.cols, across);
  const heights = axisSegments(piece.rows, down);
  if (!widths || !heights || widths.length * heights.length === 1) return null;
  const replacement = [];
  let y = piece.y;
  for (const rows of heights) {
    let x = piece.x;
    for (const cols of widths) {
      replacement.push({x, y, cols, rows});
      x += cols;
    }
    y += rows;
  }
  return [...pieces.slice(0, selection), ...replacement, ...pieces.slice(selection + 1)];
}

export function groupPieces(pieces) {
  const groups = new Map();
  for (const {cols, rows} of pieces) {
    const key = cols + '×' + rows;
    if (!groups.has(key)) groups.set(key, {cols, rows, count:0});
    groups.get(key).count++;
  }
  return [...groups.values()];
}
