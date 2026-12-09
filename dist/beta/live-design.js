import {serializeProject,parseProject} from './project.js?v=5';

const maxDesignLength=4*1024*1024;
const wireChunk=8000;
const iceServers=[{urls:'stun:stun.l.google.com:19302'}];

function recordMap(notes) {
  return new Map(notes.map(note=>[note.id,note]));
}

function equalRecord(a,b) {
  if(a===b) return true;
  if(a==null || b==null) return false;
  return Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(key=>
    Array.isArray(a[key]) ? JSON.stringify(a[key])===JSON.stringify(b[key]) : a[key]===b[key]);
}

function difference(before,after) {
  const changed=[];
  for(const key of new Set([...before.keys(),...after.keys()])) {
    const old=before.get(key) ?? null, value=after.get(key) ?? null;
    if(!equalRecord(old,value)) changed.push([key,old,value]);
  }
  return changed;
}

export function mergeLiveChanges(project,change) {
  const next={cells:new Map(project.cells),notes:recordMap(project.notes)};
  for(const field of ['cells','notes']) {
    if(!Array.isArray(change[field])) throw Error('Invalid edit');
    for(const [key,old,value] of change[field]) {
      if(!equalRecord(next[field].get(key)??null,old)) return null;
      if(value===null) next[field].delete(key); else next[field].set(key,value);
    }
  }
  const verified=parseProject(serializeProject(next.cells,[...next.notes.values()]));
  if(verified.cells.size!==next.cells.size || [...next.cells.keys()].some(key=>!verified.cells.has(key)) ||
      verified.notes.length!==next.notes.size || verified.notes.some(note=>!next.notes.has(note.id))) throw Error('Invalid edit keys');
  return verified;
}

function sendMessage(channel,message) {
  const data=JSON.stringify(message);
  if(data.length>maxDesignLength) throw RangeError('Live design is too large');
  for(let start=0;start<data.length;) {
    let end=Math.min(start+wireChunk,data.length);
    const last=data.charCodeAt(end-1);
    if(end<data.length && last>=0xd800 && last<=0xdbff) end--;
    channel.send((end===data.length?'!':'+')+data.slice(start,end));
    start=end;
  }
}

function descriptionCode(description) {
  return btoa(JSON.stringify(description)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}

function decodeDescription(code,type) {
  if(code.length>16000 || !/^[A-Za-z0-9_-]+$/.test(code)) throw Error('Invalid connection code');
  const description=JSON.parse(atob(code.replace(/-/g,'+').replace(/_/g,'/')));
  if(description?.type!==type || typeof description.sdp!=='string') throw Error('Invalid connection code');
  return description;
}

async function localDescription(peer,description) {
  await peer.setLocalDescription(description);
  if(peer.iceGatheringState!=='complete') {
    await new Promise(resolve=>{
      function finish() {
        clearTimeout(timer);
        peer.removeEventListener('icegatheringstatechange',check);
        resolve();
      }
      function check() { if(peer.iceGatheringState==='complete') finish(); }
      const timer=setTimeout(finish,5000);
      peer.addEventListener('icegatheringstatechange',check);
    });
  }
  if(!/^a=candidate:/m.test(peer.localDescription.sdp)) {
    throw new DOMException('No ICE candidates','NetworkError');
  }
  return descriptionCode(peer.localDescription);
}

export function liveDesign({read,apply,validate,onState,onNotice}) {
  const peers=new Map();
  let role=null, known, pending=false, edits=Promise.resolve();
  const connected=()=>[...peers.values()].filter(entry=>entry.channel?.readyState==='open');
  const signal=()=>onState({role,connected:connected().length,pending});

  function sendState(entry,outcome) {
    try {
      sendMessage(entry.channel,{type:'state',data:serializeProject(known.cells,known.notes),outcome});
    } catch {
      onNotice('同時編集を同期できませんでした。');
      entry.peer.close();
      peers.delete(entry.id);
      signal();
    }
  }

  function broadcast(from,outcome) {
    for(const entry of connected()) sendState(entry,entry===from?outcome:undefined);
  }

  function receive(entry,message) {
    if(role==='host' && message.type==='edit') {
      edits=edits.then(async()=>{
        for(;;) {
          if(role!=='host' || !peers.has(entry.id)) return;
          const base=known, next=mergeLiveChanges(base,message.change);
          if(!next) {sendState(entry,'conflict');return;}
          const valid=await validate(next);
          if(role!=='host' || !peers.has(entry.id)) return;
          if(base!==known) continue;
          if(!valid) {sendState(entry,'invalid');return;}
          known=next;apply(next);broadcast(entry,'ok');return;
        }
      }).catch(()=>{if(role==='host' && peers.has(entry.id)) sendState(entry,'invalid');});
    }
    if(role==='guest' && message.type==='state' && (!pending || message.outcome)) {
      const next=parseProject(message.data), current=read();
      const unchanged=!difference(current.cells,next.cells).length &&
        !difference(recordMap(current.notes),recordMap(next.notes)).length;
      known=next;
      pending=false;
      if(!unchanged) apply(known);
      signal();
      if(message.outcome==='conflict') onNotice('同じ位置が先に更新されました。最新の状態で操作してください。');
      if(message.outcome==='invalid') onNotice('接続や配置に問題があるため、変更は反映されませんでした。');
    }
  }

  function bind(entry,channel) {
    entry.channel=channel;
    let incoming='';
    channel.onopen=()=>{
      if(!peers.has(entry.id)) return;
      signal();
      if(role==='host') sendState(entry);
    };
    channel.onmessage=event=>{
      if(!peers.has(entry.id) || typeof event.data!=='string') return;
      const marker=event.data[0];
      incoming+=event.data.slice(1);
      if(incoming.length>maxDesignLength || (marker!=='+' && marker!=='!')) {remove(entry);return;}
      if(marker==='!') {
        const data=incoming;
        incoming='';
        try {receive(entry,JSON.parse(data));}
        catch {onNotice('同時編集を同期できませんでした。');}
      }
    };
    channel.onclose=()=>remove(entry);
  }

  function remove(entry) {
    if(!peers.delete(entry.id)) return;
    entry.peer.close();
    if(role==='guest') {
      if(pending && known) apply(known);
      role=null;pending=false;
    }
    signal();
  }

  function makePeer() {
    const peer=new RTCPeerConnection({iceServers});
    const entry={id:crypto.randomUUID(),peer,channel:null};
    peers.set(entry.id,entry);
    peer.onconnectionstatechange=()=>{
      if(peer.connectionState==='failed') {
        remove(entry);
        onNotice('接続に失敗しました。ネットワークを変えて再試行してください。');
      } else if(peer.connectionState==='closed') remove(entry);
    };
    return entry;
  }

  function stop() {
    const entries=[...peers.values()];
    peers.clear();
    if(role==='guest' && pending && known) apply(known);
    role=null;known=null;pending=false;
    for(const entry of entries) entry.peer.close();
    signal();
  }

  async function invite() {
    if(role==='guest') throw Error('Already joined');
    const entry=makePeer();
    if(!role) {role='host';known=read();signal();}
    try {
      bind(entry,entry.peer.createDataChannel('technic-design'));
      return {id:entry.id,code:await localDescription(entry.peer,await entry.peer.createOffer())};
    } catch(error) {
      remove(entry);
      if(!peers.size) stop();
      throw error;
    }
  }

  async function join(code) {
    const offer=decodeDescription(code,'offer');
    if(role) throw Error('Already joined');
    const entry=makePeer();
    role='guest';known=null;signal();
    try {
      entry.peer.ondatachannel=event=>bind(entry,event.channel);
      await entry.peer.setRemoteDescription(offer);
      return await localDescription(entry.peer,await entry.peer.createAnswer());
    } catch(error) {remove(entry);throw error;}
  }

  async function connect(id,code) {
    const entry=peers.get(id);
    if(role!=='host' || !entry) throw Error('Missing invitation');
    await entry.peer.setRemoteDescription(decodeDescription(code,'answer'));
  }

  function publish(next) {
    if(role==='host') {
      if(known.cells===next.cells && known.notes===next.notes) return;
      known=next;
      broadcast();
    } else if(role==='guest' && known && !pending) {
      const entry=connected()[0];
      if(!entry) return;
      const change={cells:difference(known.cells,next.cells),notes:difference(recordMap(known.notes),recordMap(next.notes))};
      if(!change.cells.length && !change.notes.length) return;
      try {
        sendMessage(entry.channel,{type:'edit',change});
        pending=true;signal();
      } catch {
        apply(known);
        onNotice('同時編集を同期できませんでした。');
      }
    }
  }

  return {invite,join,connect,stop,publish, get busy(){return role==='guest' && (!known || pending);}};
}

export function invitationLink(location,kind,{id,code}) {
  const url=new URL(location);
  url.search='';
  url.hash=`live-${kind}=${id}.${code}`;
  return url.href;
}

export function readInvitationLink(input,location) {
  let url;
  try { url=new URL(input,location); } catch { return null; }
  const page=new URL(location);
  if(url.origin!==page.origin || url.pathname!==page.pathname) return null;
  const match=/^#live-(invite|reply)=([a-f0-9-]{36})\.([A-Za-z0-9_-]{1,16000})$/.exec(url.hash);
  if(!match) return null;
  const [,kind,id,code]=match;
  return {kind,id,code};
}
