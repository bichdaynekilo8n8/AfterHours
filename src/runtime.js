const {setTimeout: delay} = require('node:timers/promises');

function transient(error) {
  const codes = ['EAI_AGAIN','ENOTFOUND','ECONNRESET','ECONNREFUSED','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT','UND_ERR_SOCKET','GATEWAY_TIMEOUT',1001,1006,1011,4000,4009];
  return codes.includes(error?.code) || codes.includes(error?.cause?.code) || error?.status === 429 || error?.status >= 500;
}

async function retry(work, {signal, attempts = 3, baseDelay = 1000, onRetry = () => {}} = {}) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try { return await work(); }
    catch (error) {
      if (signal?.aborted || attempt >= attempts || !transient(error)) throw error;
      onRetry(attempt);
      await delay(Math.min(10000,baseDelay * 2 ** (attempt - 1)),undefined,{signal});
    }
  }
}

function healthState(db, client) {
  const modules = {};
  let recovering = true;
  let stopping = false;
  function database() {
    try { db.prepare('PRAGMA schema_version').get(); return true; } catch { return false; }
  }
  function gateway() { return client()?.isReady?.() === true; }
  return {
    modules,
    online() { recovering = false; },
    shutdown() { stopping = true; },
    ready() { return !stopping && !recovering && gateway() && modules.discordCommands === 'ok' && database(); },
    snapshot() {
      const usage = process.cpuUsage();
      const mem = process.memoryUsage();
      const ping = client()?.ws?.ping;
      return {ready:this.ready(), uptimeSeconds:Math.floor(process.uptime()), database:database()?'ok':'unavailable',
        discord:{connected:gateway(),latencyMs:Number.isFinite(ping)&&ping>=0?Math.round(ping):null},
        memory:{rssBytes:mem.rss,heapUsedBytes:mem.heapUsed}, cpu:{userMicros:usage.user,systemMicros:usage.system}, modules:{...modules}};
    }
  };
}

module.exports = {retry, healthState};
