const tickets = require('./features/tickets');
const voice = require('./features/voice');
const {log} = require('./logger');

function start(client, db) {
  let running;
  function run() {
    if (running) return;
    running = (async () => {
      try { db.prepare('DELETE FROM botchat_requests WHERE expires_at<?').run(Date.now()); }
      catch (error) { log('WARN', 'Chưa dọn được mã yêu cầu Bot Chat hết hạn', error); }
      if (client.isReady?.() === false) return;
      try { await tickets.reconcile(client, db, {includeOpen: false}); }
      catch (error) { log('WARN', 'Chưa dọn được ticket đang xử lý', error); }
      try { await voice.reconcile(client, db); }
      catch (error) { log('WARN', 'Chưa dọn được phòng Voice', error); }
    })().finally(() => { running = null; });
  }
  const timer = setInterval(run, 60000);
  timer.unref?.();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
module.exports = {start};
