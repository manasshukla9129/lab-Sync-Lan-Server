const dgram = require('dgram');
const os = require('os');
const { getPrimaryLanIP, getLocalIPv4Addresses } = require('./utils');

const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT || 41234);

function checkExistingLanServer(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const localIps = new Set(getLocalIPv4Addresses().map((a) => a.address));
    localIps.add('127.0.0.1');

    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let finished = false;

    function done(result) {
      if (finished) return;
      finished = true;
      try {
        sock.close();
      } catch {
        // Ignore
      }
      resolve(result);
    }

    const timer = setTimeout(() => done(null), timeoutMs);

    sock.on('error', () => {
      clearTimeout(timer);
      done(null);
    });

    sock.on('message', (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString('utf8'));
        if (parsed && parsed.service === 'labsync-lan' && parsed.port) {
          const host = parsed.host || rinfo.address;
          if (!localIps.has(host) && !localIps.has(rinfo.address)) {
            clearTimeout(timer);
            done({
              host,
              hostname: parsed.hostname || host,
              port: Number(parsed.port || 3000),
              httpsPort: parsed.httpsPort || null,
            });
          }
        }
      } catch {
        // Ignore unrelated packets
      }
    });

    sock.bind(0, '0.0.0.0', () => {
      try {
        sock.setBroadcast(true);
        const probe = Buffer.from(JSON.stringify({ service: 'labsync-lan-probe' }));
        sock.send(probe, 0, probe.length, DISCOVERY_PORT, '255.255.255.255', () => {});
        setTimeout(() => {
          if (!finished) {
            try {
              sock.send(probe, 0, probe.length, DISCOVERY_PORT, '255.255.255.255', () => {});
            } catch {
              // Ignore
            }
          }
        }, 500);
      } catch {
        clearTimeout(timer);
        done(null);
      }
    });
  });
}

function startDiscoveryBeacon({ httpPort, httpsPort }) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  let intervalId = null;

  function buildPayload() {
    return Buffer.from(
      JSON.stringify({
        service: 'labsync-lan',
        version: '1.0',
        host: getPrimaryLanIP(),
        hostname: os.hostname(),
        port: httpPort,
        httpsPort: httpsPort || null,
      })
    );
  }

  function broadcastBeacon() {
    try {
      const msg = buildPayload();
      socket.send(msg, 0, msg.length, DISCOVERY_PORT, '255.255.255.255', () => {});
    } catch {
      // Ignore transient network errors when switching Wi-Fi
    }
  }

  socket.on('error', (err) => {
    console.warn('[DISCOVERY] UDP beacon warning:', err.message);
  });

  socket.on('message', (msg, rinfo) => {
    try {
      const parsed = JSON.parse(msg.toString('utf8'));
      if (parsed && parsed.service === 'labsync-lan-probe') {
        const reply = buildPayload();
        socket.send(reply, 0, reply.length, rinfo.port, rinfo.address, () => {});
      }
    } catch {
      // Ignore unrelated UDP packets
    }
  });

  socket.bind(DISCOVERY_PORT, '0.0.0.0', () => {
    try {
      socket.setBroadcast(true);
    } catch {
      // Ignore
    }
    broadcastBeacon();
    intervalId = setInterval(broadcastBeacon, 3000);
    console.log(`  Auto-Discover: Active on UDP port ${DISCOVERY_PORT} (Lab PCs connect automatically!)`);
  });

  return {
    stop() {
      if (intervalId) clearInterval(intervalId);
      try {
        socket.close();
      } catch {
        // Ignore
      }
    },
  };
}

module.exports = {
  DISCOVERY_PORT,
  checkExistingLanServer,
  startDiscoveryBeacon,
};
