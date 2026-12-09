const prefix='#design=';
const maxTokenLength=16000;
const maxProjectBytes=4*1024*1024;

export async function createShareLink(project, location) {
  const compressed=new Blob([project]).stream().pipeThrough(new CompressionStream('gzip'));
  const bytes=new Uint8Array(await new Response(compressed).arrayBuffer());
  if(bytes.length>maxTokenLength*3/4) throw new RangeError('The design is too large for a link');
  const token=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const link=new URL(location);
  link.search='';
  link.hash=prefix+token;
  return link.href;
}

export async function readShareLink(hash) {
  if(!hash.startsWith(prefix)) return null;
  const token=hash.slice(prefix.length);
  if(token.length>maxTokenLength || !/^[A-Za-z0-9_-]+$/.test(token)) throw Error('Invalid design link');
  const compressed=Uint8Array.from(atob(token.replace(/-/g,'+').replace(/_/g,'/')),char=>char.charCodeAt(0));
  const reader=new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let size=0, project='';
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) return project+decoder.decode();
      size+=value.length;
      if(size>maxProjectBytes) throw new RangeError('The shared design is too large');
      project+=decoder.decode(value,{stream:true});
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
}
