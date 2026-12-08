export const partWidth = 7.8;
export const presets = new Map(['two-rounded', 'one-rounded', 'square'].map(shape => [
  shape, `technic-1l-${shape}-v1.0.0.stl`
]));
const buffers = new Map();

export function loadTechnicSTL(filename) {
  if (!buffers.has(filename)) {
    const request = fetch(new URL(`./assets/${filename}`, import.meta.url)).then(async response => {
      if (!response.ok) throw Error(`Could not load ${filename}`);
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength < 84 || buffer.byteLength !== 84 + new DataView(buffer).getUint32(80,true) * 50) {
        throw Error(`Invalid STL: ${filename}`);
      }
      return buffer;
    }).catch(error => {
      buffers.delete(filename);
      throw error;
    });
    buffers.set(filename, request);
  }
  return buffers.get(filename);
}
