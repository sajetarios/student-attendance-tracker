'use strict';

// Register before the pool's first connection. pg-pool can resolve pool.end()
// after removing clients from its list but before their sockets emit 'end'.
// A test database must not be dropped until those sessions finish disconnecting.
function trackPoolShutdown(pool) {
  const disconnecting = new Set();
  pool.on('connect', client => {
    const ended = new Promise(resolve => client.once('end', resolve));
    disconnecting.add(ended);
    ended.then(() => disconnecting.delete(ended));
  });
  let closing;
  return function closePool() {
    if (!closing) closing = (async () => {
      await pool.end();
      await Promise.all([...disconnecting]);
    })();
    return closing;
  };
}

module.exports = { trackPoolShutdown };
