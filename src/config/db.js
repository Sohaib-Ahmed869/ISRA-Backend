const dns = require('node:dns');
const mongoose = require('mongoose');
const { FALLBACK_DNS_SERVERS } = require('./constants');

const STATES = ['disconnected', 'connected', 'connecting', 'disconnecting'];

const isLoopback = (server) => server.startsWith('127.') || server === '::1';

/**
 * Atlas connection strings (mongodb+srv://) need a DNS SRV lookup. On some Windows machines
 * Node only finds a loopback DNS server, which refuses that lookup (querySrv ECONNREFUSED).
 * In that one case public resolvers are used instead. Hosts with working DNS are untouched.
 */
function ensureUsableDns(uri) {
  if (!uri.startsWith('mongodb+srv://')) return;
  const servers = dns.getServers();
  if (servers.length > 0 && servers.every(isLoopback)) {
    dns.setServers(FALLBACK_DNS_SERVERS);
    console.log('Local DNS resolver cannot do SRV lookups; using public DNS for the database');
  }
}

async function connectDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is not set');
  }
  ensureUsableDns(uri);
  await mongoose.connect(uri);
}

function dbState() {
  return STATES[mongoose.connection.readyState] || 'unknown';
}

module.exports = { connectDb, dbState, ensureUsableDns };
