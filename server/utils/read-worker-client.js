const { Worker } = require('node:worker_threads');
const path = require('node:path');

const pools = new Map();
let nextId = 0;

function readInBackground(dbPath, task, input, key = task) {
  // Shell discovery can wait on an unavailable Windows PATH. It must not queue ahead of DB reads.
  const poolKey = `${dbPath}:${task === 'shells' ? 'filesystem' : 'database'}`;
  let pool = pools.get(poolKey);
  if (!pool) {
    const worker = new Worker(path.join(__dirname, 'read-worker.js'), { workerData: { dbPath } });
    pool = { worker, byId: new Map(), byKey: new Map() };
    pools.set(poolKey, pool);
    const close = (error) => {
      if (pools.get(poolKey) === pool) pools.delete(poolKey);
      for (const item of pool.byId.values()) { clearTimeout(item.timer); item.reject(error); }
      pool.byId.clear();
      pool.byKey.clear();
    };
    worker.on('error', close);
    worker.on('exit', () => close(new Error('后台读取已退出')));
    worker.on('message', ({ id, data, error }) => {
      const item = pool.byId.get(id);
      if (!item) return;
      clearTimeout(item.timer);
      pool.byId.delete(id);
      pool.byKey.delete(item.key);
      if (!pool.byId.size) worker.unref();
      if (error) item.reject(new Error(error)); else item.resolve(data);
    });
    worker.unref();
  }
  const pending = pool.byKey.get(key);
  if (pending) return pending;
  if (pool.byId.size >= 4) return Promise.reject(new Error('后台读取繁忙'));
  const id = ++nextId;
  const promise = new Promise((resolve, reject) => {
    pool.worker.ref();
    const timer = setTimeout(() => {
      void pool.worker.terminate().catch(() => {});
      reject(new Error('后台读取超时'));
    }, 8000);
    pool.byId.set(id, { key, resolve, reject, timer });
  });
  pool.byKey.set(key, promise);
  pool.worker.postMessage({ id, task, input });
  return promise;
}

module.exports = { readInBackground };
